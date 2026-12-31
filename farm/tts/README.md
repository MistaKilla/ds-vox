# ds-vox TTS bridge (farm)

Постоянный HTTP-сервис синтеза русской речи для ds-vox на базе Silero `v4_ru`.
Работает **только на CPU**, слушает только `127.0.0.1`, не требует запущенного
ComfyUI и не обращается к сети после установки модели.

## Файлы

| Файл | Назначение |
|---|---|
| `server.py` | HTTP-сервер на `ThreadingHTTPServer`, загрузка Silero через PyTorch `PackageImporter` |
| `start.sh` | Запуск в фоне (`setsid nohup`), PID и лог в `run/`, ожидание health |
| `stop.sh` | Остановка по PID из `run/server.pid` с проверкой cmdline |
| `test_server.py` | `unittest`-тесты HTTP-контракта с моками (torch не нужен) |
| `.env.example` | Пример локальной конфигурации (скопировать в `.env`) |
| `.gitignore` | Игнорирует `.env`, `run/`, `models/`, логи и аудио |
| `ds-vox-tts.service` | Необязательный шаблон systemd (в ходе деплоя не устанавливался) |

Веса модели, токены, логи и аудио в репозиторий не кладутся.

## HTTP-контракт

Сервер слушает `127.0.0.1:8090` по умолчанию. Наружу не биндится; удалённый
доступ — только через SSH-туннель, например
`ssh -N -L 8090:127.0.0.1:8090 farm`.

### `GET /health`

Успех — `200`, `Content-Type: application/json; charset=utf-8`:

```json
{"status":"ok","model":"silero-v4_ru","loaded":true,"voices":["aidar","baya","kseniya","eugene"]}
```

Если модель не загружена или загрузка упала, сервер остаётся доступным и
отвечает `503`:

```json
{"status":"error","model":"silero-v4_ru","loaded":false,"voices":["aidar","baya","kseniya","eugene"],"error":"..."}
```

`/health` не требует токена даже в режиме с `DS_VOX_TTS_TOKEN` (сервис слушает
только loopback). Health не берёт lock инференса и не ждёт синтез.

### `POST /v1/audio/speech`

Заголовок `Content-Type: application/json`, тело — JSON-объект, не больше
65536 байт (`Content-Length` обязателен; chunked не поддерживается).

Поля запроса:

| Поле | Обязательно | Описание |
|---|---|---|
| `input` | да | Непустая строка, не больше 4000 символов, должна содержать буквы или цифры |
| `voice` | нет | `aidar` (по умолчанию), `baya`, `kseniya`, `eugene`; другие значения → `400` |
| `response_format` | нет | Только `wav` (по умолчанию); другие значения → `400` |
| `model` | нет | Игнорируется (для совместимости с клиентами) |

Успех — `200`, `Content-Type: audio/wav`: моно, 16-bit PCM, 48000 Гц.
WAV собирается stdlib-модулем `wave`; аудио не логируется.

Ошибки валидации и прочие ошибки возвращаются JSON-объектом:

```json
{"error":{"message":"input must be a non-empty string","type":"invalid_request_error"}}
```

Коды ответов:

| Код | Когда |
|---|---|
| `200` | WAV или health ok |
| `400` | невалидный JSON, пустой/нестроковый/слишком длинный `input`, нет букв/цифр, неизвестный `voice`/`response_format` |
| `401` | включён токен, а `Authorization: Bearer <token>` отсутствует или неверен |
| `404` | неизвестный путь |
| `405` | неверный HTTP-метод (в ответе есть `Allow`) |
| `411` | нет `Content-Length` или прислан chunked-запрос |
| `413` | тело запроса больше 64 КиБ |
| `500` | ошибка синтеза или внутренняя ошибка |
| `503` | модель не загружена (в том числе после ошибки загрузки) |

Синтез сериализуется глобальным `threading.Lock`: одновременно выполняется
один инференс, остальные запросы ждут в очереди своих потоков. HTTP-сервер
многопоточный, health во время синтеза отвечает сразу.

Длинный текст (до 4000 символов) режется на куски не длиннее 600 символов по
границам предложений (затем по знакам препинания/пробелам, в крайнем случае
жёстко). Silero `v4_ru` падает на тексте длиннее ~1000 символов, поэтому
целиком в модель он не передаётся. Между кусками вставляется 0.15 с тишины.
Если модель отвергла кусок, он автоматически дробится пополам и повторяется
(без логирования текста). Из-за этого интонация на стыках длинного текста
может немного отличаться от одного длинного предложения.

### Авторизация

- Если env `DS_VOX_TTS_TOKEN` не задан или пуст — локальный режим без
  авторизации.
- Если задан — на `/v1/audio/speech` требуется заголовок
  `Authorization: Bearer <token>`, иначе `401`. `/health` остаётся открытым.
- Токен сравнивается за постоянное время (`hmac.compare_digest`) и никогда не
  пишется в лог. Включайте его, если туннель/доступ к loopback разделяется с
  другими пользователями.

### Логи

В `run/server.log` пишутся только метаданные: время, уровень, IP клиента,
метод, путь без query string, статус, `voice`, число символов `chars`,
длительность аудио `audio_s`, время синтеза `elapsed_ms`. Тексты запросов,
аудио, заголовок Authorization и токен не логируются. Health `200` пишется
только на уровне `DEBUG`, чтобы не засорять лог опросами.

## Конфигурация

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `DS_VOX_TTS_PORT` | `8090` | Порт на `127.0.0.1` |
| `DS_VOX_TTS_THREADS` | `4` | Потоки torch (1–64); 4 выбрано, чтобы не конкурировать с Qwen4 на CPU |
| `DS_VOX_TTS_MODEL` | `<каталог>/models/v4_ru.pt` | Путь к весам Silero |
| `DS_VOX_TTS_TOKEN` | пусто | Включает Bearer-авторизацию на `/v1/audio/speech` |
| `DS_VOX_TTS_PYTHON` | `/models/ComfyUI/venv/bin/python` | Интерпретатор для `start.sh`/`stop.sh` |
| `DS_VOX_TTS_RUN_DIR` | `<каталог>/run` | Где лежат `server.pid` и `server.log` |
| `DS_VOX_TTS_START_TIMEOUT` | `60` | Сколько секунд `start.sh` ждёт health |

`start.sh` и `stop.sh` подхватывают `<каталог>/.env` (его надо создать из
`.env.example`; права `600`, если там токен). Переменные из `.env`
переопределяют уже экспортированные значения окружения.

## Развёртывание на ферме

Целевой каталог: `/home/dsh/ds-vox/tts`.

```bash
# код (с машины разработчика)
scp farm/tts/server.py farm/tts/start.sh farm/tts/stop.sh farm/tts/README.md \
    farm/tts/.env.example farm/tts/.gitignore farm/tts/ds-vox-tts.service \
    farm/tts/test_server.py farm:/home/dsh/ds-vox/tts/

# на ферме: убрать возможные CRLF и выставить права
sed -i 's/\r$//' /home/dsh/ds-vox/tts/server.py /home/dsh/ds-vox/tts/start.sh /home/dsh/ds-vox/tts/stop.sh
chmod +x /home/dsh/ds-vox/tts/start.sh /home/dsh/ds-vox/tts/stop.sh /home/dsh/ds-vox/tts/server.py

# модель: взять из кэша max (нужен sudo) и положить в доступное dsh место
sudo install -o dsh -g dsh -m 644 \
  /home/max/.cache/torch/hub/snakers4_silero-models_master/src/silero/model/v4_ru.pt \
  /home/dsh/ds-vox/tts/models/v4_ru.pt

# проверка весов
sha256sum /home/dsh/ds-vox/tts/models/v4_ru.pt
# 896ab96347d5bd781ab97959d4fd6885620e5aab52405d3445626eb7c1414b00  (40 107 184 байт)
```

Код Silero из кэша (`src/silero`, `models.yml`, `hubconf.py`) не нужен:
`server.py` загружает только самодостаточный `v4_ru.pt` через
`torch.package.PackageImporter`. Torch, numpy и звуковой стек берутся из venv
ComfyUI; `torchaudio`, `soundfile`, `omegaconf` и сеть не используются.
`CUDA_VISIBLE_DEVICES=""` принудительно выставляется до импорта torch, модель
проверяется на устройстве `cpu`.

## Запуск и остановка

```bash
cd /home/dsh/ds-vox/tts
./start.sh
./stop.sh

# проверка из новой SSH-сессии
curl -s http://127.0.0.1:8090/health
cat /home/dsh/ds-vox/tts/run/server.pid
tail -n 30 /home/dsh/ds-vox/tts/run/server.log
```

`start.sh`:

- проверяет, что модель и интерпретатор на месте, порт свободен;
- проверяет, не запущен ли уже сервис (по `run/server.pid` и health);
- запускает `setsid nohup python server.py --pid-file ...` с логом в
  `run/server.log`, так что сервис переживает закрытие SSH-сессии;
- ждёт `200` от `/health` (при `503` — сразу ошибка загрузки модели);
- при неудаче останавливает полузапущенный процесс и показывает хвост лога.

`stop.sh` шлёт `SIGTERM`, ждёт до 10 с, при необходимости `SIGKILL`, и перед
сигналом сверяет `/proc/<pid>/cmdline` с `<каталог>/server.py`, чтобы не убить
чужой процесс с тем же PID. Сервер корректно обрабатывает `SIGTERM`/`SIGINT`
и удаляет свой PID-файл.

Если порт 8090 занят, `start.sh` сообщит об этом и ничего не запустит.
Выберите свободный порт в `.env` (`DS_VOX_TTS_PORT`) или разово:

```bash
DS_VOX_TTS_PORT=8091 ./start.sh
```

Примеры запросов (без токена; при включённом токене добавьте
`-H "Authorization: Bearer $DS_VOX_TTS_TOKEN"`):

```bash
curl -sS http://127.0.0.1:8090/health

curl -sS -X POST http://127.0.0.1:8090/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"silero-v4_ru","input":"Привет! Это проверка синтеза речи.","voice":"aidar","response_format":"wav"}' \
  -o /tmp/speech.wav

python3 - <<'PY'
import wave
with wave.open('/tmp/speech.wav', 'rb') as w:
    print(w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes())
PY
```

## Systemd (опционально)

`ds-vox-tts.service` — только шаблон, в рамках деплоя не устанавливался и
автозапуск не включался. Если нужен автозапуск:

```bash
sudo cp /home/dsh/ds-vox/tts/ds-vox-tts.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ds-vox-tts
systemctl status ds-vox-tts
```

Не запускайте одновременно systemd-юнит и `start.sh`. Юнит не использует
PID-файл: systemd сам управляет процессом, а `stop.sh` без PID-файла скажет
`not running`; для остановки используйте `systemctl stop ds-vox-tts`. Если
выбран другой порт/потоки/модель — поправьте `Environment=` в юните или
задайте их в `.env`.

## Ограничения и риски

- Только CPU и только один инференс одновременно; длинный текст (близко к
  4000 символов) может синтезироваться долго, клиенту нужен большой timeout.
- Только WAV 48 кГц моно 16 бит; нет стриминга, MP3/Opus, SSML, изменения
  тона/скорости.
- Голоса ограничены контрактом (`aidar`, `baya`, `kseniya`, `eugene`), хотя в
  модели также есть `xenia` и `random`; они намеренно не экспонируются.
- Модель рассчитана на русский текст; латиница/цифры могут читаться с
  особенностями.
- `/health` без авторизации и весь сервис без TLS: безопасность обеспечивается
  только привязкой к `127.0.0.1`. Не биндите сервис на внешний интерфейс.
- Лог не ротируется; при долгой работе стоит настроить logrotate для
  `run/server.log`.
- Качество и лицензия модели определяются Silero `v4_ru`
  (`https://models.silero.ai/models/tts/ru/v4_ru.pt`,
  `https://github.com/snakers4/silero-models`); перед коммерческим
  использованием проверьте условия лицензии модели.

## Тесты

```bash
# на машине разработчика или на ферме; torch не требуется
python farm/tts/test_server.py
```

Тесты покрывают health, WAV-заголовок, голоса, лимиты, JSON-ошибки, 401,
маршрутизацию, отсутствие текста/токена в логах и разбиение длинного текста.
Реальная проверка синтеза выполняется на ферме с venv ComfyUI (см. отчёт о
деплое).
