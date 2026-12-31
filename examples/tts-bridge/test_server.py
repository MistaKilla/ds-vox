#!/usr/bin/env python3
"""Unit tests for the example ds-vox HTTP TTS service.

Run with:  python examples/tts-bridge/test_server.py
These tests do not need torch: HTTP behaviour is exercised with a fake runtime.
"""

from __future__ import annotations

import http.client
import io
import json
import logging
import socket
import threading
import time
import unittest
import wave

import server as tts


PCM_BYTES = bytes(range(256)) * 10  # 2560 bytes = 1280 mono 16-bit samples


class FakeRuntime:
    def __init__(self, loaded=True, error=None, pcm=PCM_BYTES, exc=None, delay=0.0):
        self.loaded = loaded
        self.error = error
        self._pcm = pcm
        self._exc = exc
        self._delay = delay
        self.calls = []
        self.active = 0
        self.max_active = 0
        self._guard = threading.Lock()

    def synthesize(self, text, voice):
        with self._guard:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            self.calls.append((text, voice))
            if self._delay:
                time.sleep(self._delay)
            if self._exc is not None:
                raise self._exc
            return self._pcm
        finally:
            with self._guard:
                self.active -= 1


class ServerTestCase(unittest.TestCase):
    def start_server(self, runtime=None, token=""):
        runtime = runtime if runtime is not None else FakeRuntime()
        srv = tts.TTSServer(("127.0.0.1", 0), runtime, token)
        thread = threading.Thread(
            target=srv.serve_forever,
            kwargs={"poll_interval": 0.02},
            daemon=True,
        )
        thread.start()
        self.addCleanup(self._stop_server, srv, thread)
        return srv, runtime

    @staticmethod
    def _stop_server(srv, thread):
        srv.shutdown()
        srv.server_close()
        thread.join(timeout=5)

    @staticmethod
    def request(srv, method, path, body=None, headers=None, timeout=10):
        conn = http.client.HTTPConnection(
            "127.0.0.1", srv.server_address[1], timeout=timeout
        )
        try:
            conn.request(method, path, body=body, headers=headers or {})
            response = conn.getresponse()
            data = response.read()
            return response.status, {k.lower(): v for k, v in response.getheaders()}, data
        finally:
            conn.close()

    def post_speech(self, srv, payload, token=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        return self.request(srv, "POST", "/v1/audio/speech", body, headers)

    def post_raw(self, srv, body: bytes, headers=None):
        return self.request(
            srv,
            "POST",
            "/v1/audio/speech",
            body,
            {"Content-Type": "application/json", **(headers or {})},
        )

    @staticmethod
    def parse_json(data: bytes):
        return json.loads(data.decode("utf-8"))

    def raw_socket_request(self, srv, request_bytes: bytes, timeout=5):
        with socket.create_connection(("127.0.0.1", srv.server_address[1]), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(request_bytes)
            chunks = []
            while True:
                try:
                    chunk = sock.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)


class HealthTests(ServerTestCase):
    def test_health_ok_exact_contract_json(self):
        srv, runtime = self.start_server()
        status, headers, data = self.request(srv, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(
            data.decode("utf-8"),
            '{"status":"ok","model":"silero-v4_ru","loaded":true,'
            '"voices":["aidar","baya","kseniya","eugene"]}',
        )

    def test_health_not_loaded_returns_503(self):
        srv, _ = self.start_server(FakeRuntime(loaded=False, error="RuntimeError: boom"))
        status, _, data = self.request(srv, "GET", "/health")
        self.assertEqual(status, 503)
        payload = self.parse_json(data)
        self.assertEqual(payload["status"], "error")
        self.assertFalse(payload["loaded"])
        self.assertEqual(payload["model"], "silero-v4_ru")
        self.assertIn("boom", payload["error"])

    def test_health_is_not_blocked_by_slow_inference(self):
        runtime = FakeRuntime(delay=0.6)
        srv, _ = self.start_server(runtime)
        results = {}

        def do_speech():
            results["speech"] = self.post_speech(
                srv, {"model": "silero-v4_ru", "input": "Привет", "response_format": "wav"}
            )

        worker = threading.Thread(target=do_speech)
        worker.start()
        time.sleep(0.15)
        started = time.monotonic()
        status, _, _ = self.request(srv, "GET", "/health")
        elapsed = time.monotonic() - started
        self.assertEqual(status, 200)
        self.assertLess(elapsed, 0.4, "health must not wait for inference lock")
        worker.join(timeout=5)
        self.assertEqual(results["speech"][0], 200)


class SpeechTests(ServerTestCase):
    def test_default_voice_alias_uses_the_default_speaker(self):
        srv, runtime = self.start_server()
        status, _, _ = self.post_speech(
            srv, {"input": "Привет", "voice": "default", "response_format": "wav"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(runtime.calls, [("Привет", "aidar")])

    def test_default_voice_and_wav_format(self):
        srv, runtime = self.start_server()
        status, headers, data = self.post_speech(
            srv,
            {
                "model": "silero-v4_ru",
                "input": "Привет, мир!",
                "response_format": "wav",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "audio/wav")
        self.assertEqual(
            runtime.calls, [("Привет, мир!", "aidar")]
        )
        with wave.open(io.BytesIO(data), "rb") as wav:
            self.assertEqual(wav.getnchannels(), 1)
            self.assertEqual(wav.getsampwidth(), 2)
            self.assertEqual(wav.getframerate(), 48000)
            self.assertEqual(wav.getnframes(), len(PCM_BYTES) // 2)
            self.assertGreater(wav.getnframes(), 0)
            self.assertEqual(wav.readframes(wav.getnframes()), PCM_BYTES)

    def test_explicit_voice_is_forwarded(self):
        srv, runtime = self.start_server()
        status, _, data = self.post_speech(
            srv, {"input": "Добрый день!", "voice": "baya", "response_format": "wav"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(data.startswith(b"RIFF"))
        self.assertEqual(runtime.calls, [("Добрый день!", "baya")])

    def test_all_contract_voices_accepted(self):
        srv, runtime = self.start_server()
        for voice in tts.VOICES:
            with self.subTest(voice=voice):
                status, _, _ = self.post_speech(
                    srv, {"input": "Привет", "voice": voice, "response_format": "wav"}
                )
                self.assertEqual(status, 200)
        self.assertEqual([call[1] for call in runtime.calls], list(tts.VOICES))

    def test_voice_xenia_and_random_are_rejected(self):
        srv, runtime = self.start_server()
        for voice in ("xenia", "random", "AIDAR", "", None, 5):
            with self.subTest(voice=voice):
                status, _, data = self.post_speech(
                    srv, {"input": "Привет", "voice": voice, "response_format": "wav"}
                )
                self.assertEqual(status, 400)
                self.assertEqual(self.parse_json(data)["error"]["type"], "invalid_request_error")
        self.assertEqual(runtime.calls, [])

    def test_response_format_validation(self):
        srv, runtime = self.start_server()
        for fmt in ("mp3", "opus", "WAV", "", None, 1):
            with self.subTest(fmt=fmt):
                status, _, data = self.post_speech(
                    srv, {"input": "Привет", "voice": "aidar", "response_format": fmt}
                )
                self.assertEqual(status, 400)
                self.assertIn("error", self.parse_json(data))
        self.assertEqual(runtime.calls, [])

    def test_response_format_and_voice_are_optional(self):
        srv, runtime = self.start_server()
        status, _, _ = self.post_speech(srv, {"input": "Привет"})
        self.assertEqual(status, 200)
        self.assertEqual(runtime.calls, [("Привет", "aidar")])

    def test_model_field_is_ignored(self):
        srv, runtime = self.start_server()
        for model in ("other-model", 123, None, {}):
            with self.subTest(model=model):
                status, _, _ = self.post_speech(
                    srv, {"model": model, "input": "Привет", "response_format": "wav"}
                )
                self.assertEqual(status, 200)
        self.assertEqual(len(runtime.calls), 4)

    def test_input_validation(self):
        srv, runtime = self.start_server()
        cases = [
            {},
            {"input": ""},
            {"input": "   \n\t"},
            {"input": None},
            {"input": 123},
            {"input": ["Привет"]},
            {"input": "😀😀😀"},
            {"input": "!" * 10},
            {"input": "а" * 4001},
        ]
        for payload in cases:
            with self.subTest(payload=str(payload)[:40]):
                status, _, data = self.post_speech(srv, payload)
                self.assertEqual(status, 400)
                self.assertIn("error", self.parse_json(data))
        self.assertEqual(runtime.calls, [])

    def test_4000_characters_is_accepted(self):
        srv, runtime = self.start_server()
        text = "а" * 4000
        status, headers, data = self.post_speech(srv, {"input": text, "response_format": "wav"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "audio/wav")
        self.assertEqual(runtime.calls, [(text, "aidar")])

    def test_invalid_json(self):
        srv, runtime = self.start_server()
        for body in (b"{not json", b"", b"\xff\xfe", b"[1,2,3]", b'"text"', b"null"):
            with self.subTest(body=body):
                status, _, data = self.post_raw(srv, body)
                self.assertEqual(status, 400)
                self.assertIn("error", self.parse_json(data))
        self.assertEqual(runtime.calls, [])

    def test_json_error_shape(self):
        srv, _ = self.start_server()
        status, headers, data = self.post_speech(srv, {"input": ""})
        self.assertEqual(status, 400)
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        payload = self.parse_json(data)
        self.assertEqual(set(payload), {"error"})
        self.assertEqual(set(payload["error"]), {"message", "type"})
        self.assertTrue(payload["error"]["message"])

    def test_inference_exception_returns_json_500_and_server_survives(self):
        srv, runtime = self.start_server(FakeRuntime(exc=RuntimeError("boom")))
        status, headers, data = self.post_speech(
            srv, {"input": "Привет", "response_format": "wav"}
        )
        self.assertEqual(status, 500)
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        self.assertEqual(self.parse_json(data)["error"]["type"], "server_error")
        status, _, _ = self.request(srv, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(len(runtime.calls), 1)

    def test_empty_audio_returns_500(self):
        srv, _ = self.start_server(FakeRuntime(pcm=b""))
        status, _, data = self.post_speech(srv, {"input": "Привет"})
        self.assertEqual(status, 500)
        self.assertEqual(self.parse_json(data)["error"]["type"], "server_error")

    def test_not_loaded_returns_503(self):
        srv, runtime = self.start_server(FakeRuntime(loaded=False, error="load failed"))
        status, _, data = self.post_speech(srv, {"input": "Привет"})
        self.assertEqual(status, 503)
        self.assertEqual(self.parse_json(data)["error"]["type"], "service_unavailable")
        self.assertEqual(runtime.calls, [])

    def test_body_limit_is_64_kib(self):
        srv, runtime = self.start_server()
        # Pad with whitespace inside the JSON string to get close to 64 KiB
        # while keeping input length <= 4000 characters.  This request must
        # be rejected by the body-size gate, not by input validation.
        body = b'{"input":"' + b"a" * 4000 + b'","voice":"aidar"}' + b" " * 62000
        self.assertGreater(len(body), 65536)
        status, _, data = self.post_raw(srv, body)
        self.assertEqual(status, 413)
        self.assertIn("error", self.parse_json(data))
        self.assertEqual(runtime.calls, [])

    def test_body_over_limit_rejected_before_reading_body(self):
        srv, runtime = self.start_server()
        raw = (
            b"POST /v1/audio/speech HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Content-Length: 65537\r\n"
            b"Connection: close\r\n"
            b"\r\n"
        )
        response = self.raw_socket_request(srv, raw)
        self.assertIn(b" 413 ", response.split(b"\r\n", 1)[0])
        self.assertEqual(runtime.calls, [])

    def test_missing_content_length_is_411(self):
        srv, _ = self.start_server()
        raw = (
            b"POST /v1/audio/speech HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Connection: close\r\n"
            b"\r\n"
        )
        response = self.raw_socket_request(srv, raw)
        self.assertIn(b" 411 ", response.split(b"\r\n", 1)[0])


class AuthTests(ServerTestCase):
    def test_no_token_means_local_mode(self):
        srv, runtime = self.start_server(token="")
        status, _, _ = self.post_speech(srv, {"input": "Привет", "response_format": "wav"})
        self.assertEqual(status, 200)
        self.assertEqual(len(runtime.calls), 1)

    def test_token_mode(self):
        srv, runtime = self.start_server(token="s3cret-token")
        payload = {"input": "Привет", "response_format": "wav"}

        status, headers, data = self.post_speech(srv, payload)
        self.assertEqual(status, 401)
        self.assertIn("www-authenticate", headers)
        self.assertEqual(self.parse_json(data)["error"]["type"], "authentication_error")

        status, _, _ = self.post_speech(srv, payload, token="wrong")
        self.assertEqual(status, 401)

        status, _, _ = self.post_raw(
            srv, json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            {"Authorization": "Basic abc"},
        )
        self.assertEqual(status, 401)

        # Unauthorized requests must not reach the model.
        self.assertEqual(runtime.calls, [])

        status, _, data = self.post_speech(srv, payload, token="s3cret-token")
        self.assertEqual(status, 200)
        self.assertTrue(data.startswith(b"RIFF"))
        self.assertEqual(runtime.calls, [("Привет", "aidar")])

    def test_health_stays_open_with_token(self):
        srv, _ = self.start_server(token="s3cret-token")
        status, _, _ = self.request(srv, "GET", "/health")
        self.assertEqual(status, 200)


class RoutingTests(ServerTestCase):
    def test_unknown_path_and_wrong_methods(self):
        srv, runtime = self.start_server()
        status, _, data = self.request(srv, "GET", "/nope")
        self.assertEqual(status, 404)
        self.assertIn("error", self.parse_json(data))

        status, headers, _ = self.request(srv, "GET", "/v1/audio/speech")
        self.assertEqual(status, 405)
        self.assertEqual(headers.get("allow"), "POST")

        status, headers, _ = self.request(srv, "POST", "/health", b"{}")
        self.assertEqual(status, 405)
        self.assertEqual(headers.get("allow"), "GET")

        status, _, _ = self.request(srv, "PUT", "/v1/audio/speech", b"{}")
        self.assertEqual(status, 405)
        self.assertEqual(runtime.calls, [])


class LoggingTests(ServerTestCase):
    def test_logs_contain_metadata_only(self):
        secret_token = "super-secret-token-value"
        secret_text = "СЕКРЕТНЫЙ ТЕКСТ ЗАПРОСА"
        srv, _ = self.start_server(token=secret_token)

        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
        logger = logging.getLogger("ds-vox-tts")
        old_level = logger.level
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        try:
            payload = {"input": secret_text, "voice": "kseniya", "response_format": "wav"}
            status, _, _ = self.post_speech(srv, payload, token=secret_token)
            self.assertEqual(status, 200)
            status, _, _ = self.post_speech(srv, payload, token="wrong-token")
            self.assertEqual(status, 401)
        finally:
            logger.removeHandler(handler)
            logger.setLevel(old_level)

        logs = stream.getvalue()
        self.assertIn("POST /v1/audio/speech -> 200", logs)
        self.assertIn("voice=kseniya", logs)
        self.assertIn(f"chars={len(secret_text)}", logs)
        self.assertNotIn(secret_text, logs)
        self.assertNotIn(secret_token, logs)
        self.assertNotIn("wrong-token", logs)

    def test_get_query_string_is_not_logged(self):
        srv, _ = self.start_server()
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        logger = logging.getLogger("ds-vox-tts")
        old_level = logger.level
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        try:
            status, _, _ = self.request(srv, "GET", "/nope?text=SECRET_QUERY_VALUE")
            self.assertEqual(status, 404)
        finally:
            logger.removeHandler(handler)
            logger.setLevel(old_level)
        logs = stream.getvalue()
        self.assertIn("GET /nope -> 404", logs)
        self.assertNotIn("SECRET_QUERY_VALUE", logs)


class SplitTextTests(unittest.TestCase):
    def test_short_text_is_unchanged_except_whitespace(self):
        self.assertEqual(tts.split_text("  Привет,   мир!\n"), ["Привет, мир!"])

    def test_empty_and_punctuation_only(self):
        self.assertEqual(tts.split_text(""), [])
        self.assertEqual(tts.split_text("   \n\t"), [])
        self.assertEqual(tts.split_text("!!! ... ???"), [])

    def test_all_chunks_respect_limit(self):
        text = ("Это проверочное предложение для проверки разбиения текста. " * 100).strip()
        chunks = tts.split_text(text, max_chars=600)
        self.assertGreater(len(chunks), 1)
        for chunk in chunks:
            self.assertLessEqual(len(chunk), 600)
            self.assertTrue(chunk.strip())
        joined = " ".join(chunks)
        self.assertIn("разбиения текста", joined)

    def test_4000_character_text_splits(self):
        text = "Привет! Это длинный текст. " * 200
        text = text[:4000]
        chunks = tts.split_text(text)
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(0 < len(chunk) <= tts.MAX_CHUNK_CHARS for chunk in chunks))
        self.assertTrue(all(tts._speakable(chunk) for chunk in chunks))

    def test_hard_split_without_spaces(self):
        text = "а" * 1500
        chunks = tts.split_text(text, max_chars=600)
        self.assertEqual([len(c) for c in chunks], [600, 600, 300])
        self.assertEqual("".join(chunks), text)

    def test_sentence_preference(self):
        text = "Первое предложение. Второе предложение! Третье предложение?"
        chunks = tts.split_text(text, max_chars=25)
        self.assertTrue(any(chunk.endswith(".") for chunk in chunks))
        self.assertTrue(all(len(chunk) <= 25 for chunk in chunks))

    def test_text_with_only_punctuation_piece_keeps_speakable_content(self):
        chunks = tts.split_text("Привет! ... Как дела?")
        self.assertTrue(all(tts._speakable(chunk) for chunk in chunks))
        self.assertTrue("".join(chunks).count("Привет") == 1)
        self.assertTrue("".join(chunks).count("дела") == 1)


class WavTests(unittest.TestCase):
    def test_pcm16_to_wav_layout(self):
        pcm = b"\x01\x00\xff\x7f" * 48
        wav_bytes = tts.pcm16_to_wav(pcm)
        self.assertEqual(wav_bytes[:4], b"RIFF")
        self.assertEqual(wav_bytes[8:12], b"WAVE")
        with wave.open(io.BytesIO(wav_bytes), "rb") as wav:
            self.assertEqual(wav.getnchannels(), 1)
            self.assertEqual(wav.getsampwidth(), 2)
            self.assertEqual(wav.getframerate(), 48000)
            self.assertEqual(wav.getnframes(), 96)
            self.assertEqual(wav.readframes(96), pcm)


if __name__ == "__main__":
    unittest.main(verbosity=2)
