#!/usr/bin/env python3
"""Example ds-vox HTTP TTS service.

The HTTP layer uses only the Python standard library. Torch and the Silero
model are loaded lazily from the interpreter that starts this file; inference
is always pinned to CPU. This service is optional and is not part of the
ds-vox plugin package.
"""

from __future__ import annotations

import argparse
import hmac
import io
import json
import logging
import os
import re
import signal
import sys
import threading
import time
import wave
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

LOG = logging.getLogger("ds-vox-tts")

HOST = "127.0.0.1"
DEFAULT_PORT = 8090
MODEL_NAME = "silero-v4_ru"
SAMPLE_RATE = 48000
VOICES = ("aidar", "baya", "kseniya", "eugene")
DEFAULT_VOICE = "aidar"
DEFAULT_VOICE_ALIAS = "default"

MAX_BODY_BYTES = 64 * 1024
MAX_INPUT_CHARS = 4000
MAX_CHUNK_CHARS = 600
FALLBACK_MIN_CHARS = 80
CHUNK_GAP_SECONDS = 0.15
DEFAULT_THREADS = 4

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_MODEL_PATH = BASE_DIR / "models" / "v4_ru.pt"

_WHITESPACE_RE = re.compile(r"\s+")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+")
_CLAUSE_SPLIT_RE = re.compile(r"(?<=[,;:—–])\s+")


def _speakable(text: str) -> bool:
    return any(ch.isalnum() for ch in text)


def _hard_split(piece: str, max_chars: int) -> list[str]:
    """Split one oversized piece at whitespace, or hard-cut if there is none."""
    result: list[str] = []
    remaining = piece.strip()
    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        cut = window.rfind(" ")
        if cut <= 0:
            cut = max_chars
        head = remaining[:cut].rstrip()
        if head:
            result.append(head)
        remaining = remaining[cut:].lstrip()
    if remaining:
        result.append(remaining)
    return result


def _split_long_piece(piece: str, max_chars: int) -> list[str]:
    parts = [part.strip() for part in _CLAUSE_SPLIT_RE.split(piece) if part.strip()]
    result: list[str] = []
    current = ""
    for part in parts:
        if len(part) > max_chars:
            if current:
                result.append(current)
                current = ""
            result.extend(_hard_split(part, max_chars))
            continue
        candidate = f"{current} {part}" if current else part
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if current:
                result.append(current)
            current = part
    if current:
        result.append(current)
    return result


def split_text(text: str, max_chars: int = MAX_CHUNK_CHARS) -> list[str]:
    """Split text into chunks of at most ``max_chars`` characters.

    Sentence boundaries are preferred, then clause punctuation, then
    whitespace.  Silero v4_ru fails on long inputs, so the service never feeds
    the whole request to the model at once.
    """
    text = _WHITESPACE_RE.sub(" ", text).strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text] if _speakable(text) else []

    pieces: list[str] = []
    for sentence in _SENTENCE_SPLIT_RE.split(text):
        sentence = sentence.strip()
        if not sentence:
            continue
        if len(sentence) <= max_chars:
            pieces.append(sentence)
        else:
            pieces.extend(_split_long_piece(sentence, max_chars))

    chunks: list[str] = []
    current = ""
    for piece in pieces:
        candidate = f"{current} {piece}" if current else piece
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if current:
                chunks.append(current)
            current = piece
    if current:
        chunks.append(current)
    return [chunk for chunk in chunks if _speakable(chunk)]


def pcm16_to_wav(pcm: bytes, sample_rate: int = SAMPLE_RATE) -> bytes:
    """Wrap mono signed 16-bit little-endian PCM in a WAV container."""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return buffer.getvalue()


class TTSRuntime:
    """Owns the Silero model and serializes inference with a lock."""

    def __init__(self, model_path: Path, threads: int = DEFAULT_THREADS):
        self.model_path = Path(model_path)
        self.threads = threads
        self._model = None
        self._loaded = False
        self._error: str | None = None
        self._lock = threading.Lock()

    @property
    def loaded(self) -> bool:
        return self._loaded

    @property
    def error(self) -> str | None:
        return self._error

    def load(self) -> None:
        """Load the model on CPU.  Failures are kept in ``error`` for /health."""
        self._model = None
        self._loaded = False
        self._error = None
        try:
            # Must be set before torch is imported, and must override any
            # inherited value: this service must never initialize CUDA.
            os.environ["CUDA_VISIBLE_DEVICES"] = ""
            os.environ.setdefault("OMP_NUM_THREADS", str(self.threads))
            os.environ.setdefault("MKL_NUM_THREADS", str(self.threads))

            import torch
            from torch import package

            torch.set_grad_enabled(False)
            torch.set_num_threads(self.threads)
            try:
                torch.set_num_interop_threads(1)
            except RuntimeError:
                pass

            if not self.model_path.is_file():
                raise FileNotFoundError(f"model file not found: {self.model_path}")
            importer = package.PackageImporter(str(self.model_path))
            model = importer.load_pickle("tts_models", "model")
            try:
                model.eval()
            except Exception:
                pass

            device = str(getattr(model, "device", "cpu"))
            if device != "cpu":
                raise RuntimeError(f"model is on unexpected device: {device}")
            speakers = list(getattr(model, "speakers", []))
            missing = [voice for voice in VOICES if voice not in speakers]
            if missing:
                raise RuntimeError("model is missing voices: " + ", ".join(missing))

            self._model = model
            self._loaded = True
            self._error = None
            LOG.info(
                "model loaded: model=%s path=%s voices=%s threads=%d device=cpu",
                MODEL_NAME,
                self.model_path,
                ",".join(VOICES),
                self.threads,
            )
        except Exception as exc:
            self._model = None
            self._loaded = False
            self._error = f"{type(exc).__name__}: {exc}"
            LOG.exception("model load failed")

    def synthesize(self, text: str, voice: str) -> bytes:
        """Return mono 16-bit little-endian PCM at 48000 Hz."""
        if voice not in VOICES:
            raise ValueError("unknown voice")
        if not self._loaded or self._model is None:
            raise RuntimeError("model is not loaded")

        import torch

        with self._lock:
            queue = deque(split_text(text))
            if not queue:
                raise ValueError("text has no speakable characters")

            gap = b"\x00\x00" * int(SAMPLE_RATE * CHUNK_GAP_SECONDS)
            pcm_parts: list[bytes] = []

            while queue:
                chunk = queue.popleft()
                try:
                    audio = self._model.apply_tts(
                        text=chunk,
                        speaker=voice,
                        sample_rate=SAMPLE_RATE,
                        put_accent=True,
                        put_yo=True,
                    )
                except Exception as exc:
                    # Silero occasionally rejects a chunk that is still too
                    # long or awkward.  Retry with a smaller split, without
                    # ever logging the text itself.
                    if len(chunk) > FALLBACK_MIN_CHARS:
                        smaller = split_text(
                            chunk, max(FALLBACK_MIN_CHARS, len(chunk) // 2)
                        )
                        if len(smaller) > 1:
                            LOG.warning(
                                "chunk synthesis failed (len=%d, error=%s); "
                                "retrying as %d smaller chunks",
                                len(chunk),
                                type(exc).__name__,
                                len(smaller),
                            )
                            queue.extendleft(reversed(smaller))
                            continue
                    raise

                if not isinstance(audio, torch.Tensor):
                    raise TypeError("model returned non-tensor audio")
                samples = audio.detach().to(device="cpu", dtype=torch.float32).reshape(-1)
                if samples.numel() == 0:
                    continue
                if pcm_parts:
                    pcm_parts.append(gap)
                pcm = (
                    (samples.clamp(-1.0, 1.0) * 32767.0)
                    .round()
                    .to(torch.int16)
                    .cpu()
                    .numpy()
                )
                pcm_parts.append(pcm.astype("<i2", copy=False).tobytes())

            if not pcm_parts:
                raise RuntimeError("model produced no audio")
            return b"".join(pcm_parts)


class TTSServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64

    def __init__(self, server_address, runtime, token: str = ""):
        self.runtime = runtime
        self.token = token or ""
        super().__init__(server_address, TTSRequestHandler)


class TTSRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ds-vox-tts/1.0"
    sys_version = ""
    timeout = 30
    _response_started = False

    # ---- low-level helpers -------------------------------------------------

    def log_message(self, fmt, *args):  # noqa: A003 - stdlib signature
        """Suppress the stdlib access log; we emit metadata-only logs below."""
        return

    def _client(self) -> str:
        try:
            return str(self.client_address[0])
        except Exception:
            return "-"

    def _log_access(self, status: int, extra: dict | None = None) -> None:
        try:
            path = urlsplit(getattr(self, "path", "") or "").path
            method = getattr(self, "command", "-") or "-"
            parts = [f"{self._client()} {method} {path} -> {status}"]
            for key, value in (extra or {}).items():
                parts.append(f"{key}={value}")
            message = " ".join(parts)
            if path == "/health" and status == 200 and not extra:
                LOG.debug(message)
            else:
                LOG.info(message)
        except Exception:
            LOG.debug("access logging failed", exc_info=True)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        extra: dict | None = None,
        headers: dict | None = None,
    ) -> None:
        if self._response_started:
            return
        self._response_started = True
        self.close_connection = True
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            if getattr(self, "command", None) != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except Exception:
            LOG.debug("response write failed", exc_info=True)
        finally:
            self._log_access(status, extra)

    def _send_json(
        self,
        status: int,
        payload: dict,
        extra: dict | None = None,
        headers: dict | None = None,
    ) -> None:
        body = json.dumps(
            payload, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        self._send_bytes(
            status,
            body,
            "application/json; charset=utf-8",
            extra=extra,
            headers=headers,
        )

    def _error(
        self,
        status: int,
        message: str,
        kind: str = "invalid_request_error",
        extra: dict | None = None,
        headers: dict | None = None,
    ) -> None:
        self._send_json(
            status,
            {"error": {"message": message, "type": kind}},
            extra=extra,
            headers=headers,
        )

    def send_error(self, code, message=None, explain=None):
        """Use the same JSON error shape for parser-level failures too."""
        short = message or self.responses.get(code, ("error",))[0]
        try:
            self._error(int(code), str(short))
        except Exception:
            pass

    # ---- request validation helpers ---------------------------------------

    def _authorized(self) -> bool:
        token = getattr(self.server, "token", "")
        if not token:
            return True
        header = self.headers.get("Authorization", "") if self.headers else ""
        scheme, _, given = header.partition(" ")
        if scheme.lower() != "bearer" or not given:
            return False
        return hmac.compare_digest(
            given.strip().encode("utf-8"), token.encode("utf-8")
        )

    def _require_auth(self) -> bool:
        if self._authorized():
            return True
        self._error(
            401,
            "invalid or missing bearer token",
            "authentication_error",
            extra={"auth": "failed"},
            headers={"WWW-Authenticate": 'Bearer realm="ds-vox-tts"'},
        )
        return False

    def _read_json_body(self) -> dict | None:
        header = self.headers.get("Transfer-Encoding", "") if self.headers else ""
        if header and header.lower() != "identity":
            self._error(411, "Content-Length is required; chunked requests are not supported")
            return None
        raw_length = self.headers.get("Content-Length") if self.headers else None
        if raw_length is None:
            self._error(411, "Content-Length is required")
            return None
        try:
            length = int(raw_length)
        except (TypeError, ValueError):
            self._error(400, "invalid Content-Length")
            return None
        if length < 0:
            self._error(400, "invalid Content-Length")
            return None
        if length > MAX_BODY_BYTES:
            self._error(413, f"request body exceeds {MAX_BODY_BYTES} bytes")
            return None
        if length == 0:
            self._error(400, "request body must be a JSON object")
            return None
        try:
            raw = self.rfile.read(length)
        except (OSError, TimeoutError):
            self._error(400, "failed to read request body")
            return None
        if len(raw) != length:
            self._error(400, "incomplete request body")
            return None
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._error(400, "request body must be valid UTF-8 JSON")
            return None
        if not isinstance(payload, dict):
            self._error(400, "request body must be a JSON object")
            return None
        return payload

    # ---- HTTP methods ------------------------------------------------------

    def do_GET(self):  # noqa: N802 - stdlib naming
        try:
            self._handle_get()
        except Exception:
            LOG.exception("unhandled error in GET")
            self._error(500, "internal server error", "server_error")

    def _handle_get(self) -> None:
        path = urlsplit(self.path).path
        if path == "/health":
            runtime = self.server.runtime
            if runtime.loaded:
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "model": MODEL_NAME,
                        "loaded": True,
                        "voices": list(VOICES),
                    },
                )
            else:
                self._send_json(
                    503,
                    {
                        "status": "error",
                        "model": MODEL_NAME,
                        "loaded": False,
                        "voices": list(VOICES),
                        "error": runtime.error or "model not loaded",
                    },
                )
            return
        if path == "/v1/audio/speech":
            self._error(405, "method not allowed; use POST", headers={"Allow": "POST"})
            return
        self._error(404, "not found")

    def do_POST(self):  # noqa: N802 - stdlib naming
        try:
            self._handle_post()
        except Exception:
            LOG.exception("unhandled error in POST")
            self._error(500, "internal server error", "server_error")

    def _handle_post(self) -> None:
        started = time.monotonic()
        path = urlsplit(self.path).path
        if path == "/health":
            self._error(405, "method not allowed; use GET", headers={"Allow": "GET"})
            return
        if path != "/v1/audio/speech":
            self._error(404, "not found")
            return
        if not self._require_auth():
            return

        payload = self._read_json_body()
        if payload is None:
            return

        input_text = payload.get("input")
        if not isinstance(input_text, str) or not input_text.strip():
            self._error(400, "input must be a non-empty string")
            return
        chars = len(input_text)
        if chars > MAX_INPUT_CHARS:
            self._error(400, f"input exceeds {MAX_INPUT_CHARS} characters")
            return
        if not _speakable(input_text):
            self._error(400, "input must contain letters or digits")
            return

        voice = payload.get("voice", DEFAULT_VOICE)
        if not isinstance(voice, str) or (voice not in VOICES and voice != DEFAULT_VOICE_ALIAS):
            self._error(400, "unknown voice; supported: " + ", ".join(VOICES))
            return
        # ds-vox's model-agnostic default voice id maps to this example's
        # default speaker. Other voice ids are passed through unchanged.
        speaker = DEFAULT_VOICE if voice == DEFAULT_VOICE_ALIAS else voice

        response_format = payload.get("response_format", "wav")
        if not isinstance(response_format, str) or response_format != "wav":
            self._error(400, "unsupported response_format; only 'wav' is supported")
            return

        runtime = self.server.runtime
        if not runtime.loaded:
            self._error(
                503,
                "model is not loaded",
                "service_unavailable",
                extra={"voice": voice, "chars": chars},
            )
            return

        try:
            pcm = runtime.synthesize(input_text, speaker)
        except Exception:
            # Never log request text or audio; the traceback contains only
            # code locations, not local values.
            LOG.exception("synthesis failed (voice=%s chars=%d)", voice, chars)
            self._error(
                500,
                "speech synthesis failed",
                "server_error",
                extra={"voice": voice, "chars": chars},
            )
            return
        if not pcm:
            LOG.error("synthesis returned empty audio (voice=%s chars=%d)", voice, chars)
            self._error(
                500,
                "speech synthesis failed",
                "server_error",
                extra={"voice": voice, "chars": chars},
            )
            return

        wav_bytes = pcm16_to_wav(pcm)
        duration_s = len(pcm) / 2 / SAMPLE_RATE
        elapsed_ms = int((time.monotonic() - started) * 1000)
        self._send_bytes(
            200,
            wav_bytes,
            "audio/wav",
            extra={
                "voice": voice,
                "chars": chars,
                "audio_s": f"{duration_s:.2f}",
                "elapsed_ms": elapsed_ms,
            },
        )

    def do_HEAD(self):  # noqa: N802
        self._method_not_allowed()

    def do_PUT(self):  # noqa: N802
        self._method_not_allowed()

    def do_DELETE(self):  # noqa: N802
        self._method_not_allowed()

    def do_PATCH(self):  # noqa: N802
        self._method_not_allowed()

    def do_OPTIONS(self):  # noqa: N802
        self._method_not_allowed()

    def _method_not_allowed(self) -> None:
        self._error(405, "method not allowed", headers={"Allow": "GET, POST"})


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        raise SystemExit(f"{name} must be an integer") from None
    if not lo <= value <= hi:
        raise SystemExit(f"{name} must be between {lo} and {hi}")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Example ds-vox HTTP TTS service (Silero v4_ru, CPU only, 127.0.0.1)"
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="listen port on 127.0.0.1 (default: DS_VOX_TTS_PORT or 8090)",
    )
    parser.add_argument(
        "--model",
        default=None,
        help="path to v4_ru.pt (default: DS_VOX_TTS_MODEL or models/v4_ru.pt)",
    )
    parser.add_argument(
        "--threads",
        type=int,
        default=None,
        help="torch CPU threads (default: DS_VOX_TTS_THREADS or 4)",
    )
    parser.add_argument(
        "--pid-file",
        default=None,
        help="write the server PID here (default: DS_VOX_TTS_PID_FILE or none)",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S%z",
        stream=sys.stderr,
    )

    port = args.port if args.port is not None else _env_int("DS_VOX_TTS_PORT", DEFAULT_PORT, 1, 65535)
    if not 1 <= port <= 65535:
        parser.error("--port must be between 1 and 65535")
    threads = args.threads if args.threads is not None else _env_int("DS_VOX_TTS_THREADS", DEFAULT_THREADS, 1, 64)
    if not 1 <= threads <= 64:
        parser.error("--threads must be between 1 and 64")

    model_arg = args.model if args.model is not None else os.environ.get("DS_VOX_TTS_MODEL", "")
    if model_arg:
        model_path = Path(model_arg).expanduser()
        if not model_path.is_absolute():
            model_path = (BASE_DIR / model_path).resolve()
    else:
        model_path = DEFAULT_MODEL_PATH

    token = os.environ.get("DS_VOX_TTS_TOKEN", "")
    pid_file = args.pid_file if args.pid_file is not None else os.environ.get("DS_VOX_TTS_PID_FILE", "")

    runtime = TTSRuntime(model_path, threads)
    runtime.load()

    try:
        server = TTSServer((HOST, port), runtime, token)
    except OSError as exc:
        LOG.error("cannot bind %s:%d: %s", HOST, port, exc)
        return 1

    pid_path = Path(pid_file).expanduser() if pid_file else None
    wrote_pid = False
    if pid_path is not None:
        try:
            pid_path.parent.mkdir(parents=True, exist_ok=True)
            pid_path.write_text(f"{os.getpid()}\n", encoding="ascii")
            wrote_pid = True
        except OSError as exc:
            LOG.warning("cannot write pid file %s: %s", pid_path, exc)

    stop_event = threading.Event()

    def request_stop(signum, frame):
        stop_event.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)

    thread = threading.Thread(
        target=server.serve_forever,
        kwargs={"poll_interval": 0.2},
        name="ds-vox-tts-http",
        daemon=True,
    )
    thread.start()
    LOG.info(
        "listening on http://%s:%d pid=%d model=%s auth=%s threads=%d",
        HOST,
        port,
        os.getpid(),
        MODEL_NAME,
        "on" if token else "off",
        threads,
    )
    try:
        while not stop_event.wait(0.5):
            pass
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        if wrote_pid and pid_path is not None:
            try:
                if pid_path.read_text(encoding="ascii").strip() == str(os.getpid()):
                    pid_path.unlink()
            except OSError:
                pass
        LOG.info("stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
