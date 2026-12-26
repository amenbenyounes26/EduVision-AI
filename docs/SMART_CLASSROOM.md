# EduVision Smart Classroom: architecture and progress

Resume from the checklist below; do not redo the audit.

## Decisions
- Stack kept: Flask + SQLite + PySide6. The UI is a web app in `frontend/` (Preact + htm, ES modules, no build step),
  served by Flask at `/` and opened in the browser by `scripts/open_web.py` (hidden server, log in `storage/web_server.log`). `desktop/main.py` still shows it in a window, but no launcher uses it. The former Qt widgets UI is `desktop/classic.py`.
- Legacy API (`backend/routes.py`) is kept: the ESP32 firmware and simulators use it. New endpoints: `backend/api/*`.
- Business logic lives in `backend/services/*`. AI, OCR, speech stay in `artificial_intelligence/*`, PDF in `pdf/*`.
- `EDUVISION_DATA_DIR` moves the database and storage (tests and development never touch real data).
  `EDUVISION_PORT` overrides the port.
- Without `API_TOKEN`, only this computer may use the app; other devices may only send captures (`/api/capture/*`).
- Secrets stay in `.env`. Other settings are in the `settings` table and read at run time.
- RAG: SQLite FTS5 (BM25) + local multilingual embeddings (ONNX, runtime already installed with faster-whisper),
  merged by reciprocal rank. If the embedding model is not available, BM25 alone is used.
- Boards with formulas are read by the vision model: Tesseract damages indices and exponents even when it is confident.
- Jobs run in three lanes (light, heavy, index), so a model download never delays a capture or a lecture.
- Live updates use one connection per tab and browsers allow six per site: visible tabs, a filming tab and one background tab stay connected (`connectEvents`).
- With several windows open, the one already allowed to use the camera drives it.
- Opening page `#/` (`frontend/js/pages/home.js`, `css/home.css`): the video and the General Sans font come from the internet; offline, a plain dark background and Geist replace them.
- Online version (Vercel): `api/index.py` sets `EDUVISION_ONLINE=1`. `backend/online.py` gives each account or guest a private workspace: the same SQLite file and media, kept in Supabase (`online/database.sql`, reached only with `EDUVISION_SECRET`). A writing request holds a lock, saves a new version, and gives the lock back during AI calls. There is no background work: `X-Jobs` asks the page to call `POST /api/v2/jobs/run`.
  `GROQ_API_KEY` and `EDUVISION_SECRET` exist only in the hosting settings: `scripts/setup_online.py` sends them. AI, speech, IoT and storage settings are locked online. Limits: 4 MB a file, 300 AI requests a day for an account, 15 for a guest.
- `frontend/js/online.js` listens to `<topic>/state` and `/event` (live messages only) and `board.js` keeps the state of the devices. The Wokwi buttons never start the camera or the microphone of the visitor. `studio/test.js` is the Test panel of a classroom.
- Voice messages (`frontend/js/voice.js`) use the microphone only and are stored as lectures, locally and online.
- Theme tokens are in `css/base.css`: background `hsl(260 87% 3%)`, text `hsl(40 6% 95%)`, accent `#6366f1`, gradient indigo, purple, amber kept for the brand.
- The browser cannot close the server: `POST /api/v2/system/stop`, from the profile menu.
- Desktop window only (`desktop/main.py`): a running window answers a second launch, so a crashed one never blocks the next start.
- Desktop window only: a normal close asks the page first (unsaved room, recording in progress), then stops the server it started.
- The search model is downloaded by `rag.py` itself: it resumes after an interruption and is checked by SHA-256. It is stored in `~/.cache/eduvision`.
- Imported models without normals get them computed: drawing their shadows crashed QtWebEngine (access violation).
- `samples/studio_models`: 52 classroom models generated from the artifact "amen office design" (same geometry and colours; doors and windows come from its wall builder).
  Materials carry `extras.finish`; `frontend/js/studio/finish.js` adds the grain, reflections and daylight of the artifact. Scene extras give `mount`, `elevation` and `lens`.
  `scripts/import_studio_models.py` adds them to a running app.
- The 3D studio records with the device when it is online, otherwise with the computer's camera alone. In Wokwi, the lens on the ov2640 is a push button on GPIO 4.
- A slow Wokwi simulation is normal: a silent device is pinged after 60 s, declared offline after 240 s, and has 30 s to confirm a command.
- Camera: pixels come from a real camera (PC webcam or ESP32-CAM uploads). Wokwi's ov2640 is a custom chip without an
  image sensor, so Wokwi controls the capture (start/stop/photo) and the webcam provides the images.

## Wokwi / device protocol (MQTT, base topic = `MQTT_TOPIC`)
| Topic | Direction | Payload |
| --- | --- | --- |
| `<base>/cmd` | app to device | `{"id","action":"start\|stop\|ping","session"}` |
| `<base>/state` | device to app (retained, last will = offline) | `{"state":"idle\|recording\|offline","session","ack","uptime"}` |
| `<base>/event` | device to app | `{"type":"photo\|record_toggle","session"}` |
| `<base>/audio/<session>` | device to app | WAV bytes (earlier sketch) |
| `<base>/camera`, `<base>/status` | device to app | earlier sketch, still accepted |

## Checklist
- [x] Audit, backup, vendored libraries
- [x] Backend: schema, settings, jobs, events, security
- [x] Backend: courses, timetable, classification, documents
- [x] Backend: capture (whiteboard detection, OCR, PDF), recordings, devices
- [x] Backend: RAG assistant, classrooms, dashboard
- [x] Frontend: design system, shell, components
- [x] Frontend: overview, courses, timetable, documents
- [x] Frontend: capture, recordings, assistant
- [x] Frontend: 3D studio, settings
- [x] Web app in the browser with an opening page (checked in Chrome 2026-12-22, except the real webcam), Wokwi sketch
- [x] Tests (`tests/`), visual checks in both themes and small windows, real Groq, Whisper, MQTT

## Limits
- Wokwi cannot provide pictures or sound; the computer's webcam and microphone do.
- Ray-Ban Meta glasses do not appear as a webcam: import their videos in Lecture Recordings.
- The public MQTT broker has no access control; "Let the device use the camera" can be turned off in Settings.
- 3D models: GLB files only (glTF Binary export in Blender).
