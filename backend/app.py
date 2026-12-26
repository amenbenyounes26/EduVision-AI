"""Flask application: interface, application API and device API."""
import logging
import threading
import time
from pathlib import Path

from flask import Flask, jsonify, send_from_directory

from backend.api import app_api, guard
from backend.routes import api
from backend import online
from config.settings import ONLINE, ROOT

FRONTEND = Path(ROOT) / "frontend"
log = logging.getLogger("eduvision")

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 4_400_000 if ONLINE else 4300 * 1024 * 1024   # the limit of each kind of file is checked where it is stored
app.before_request(guard)
if ONLINE:
    app.after_request(online.finish)
    app.teardown_request(online.close)
app.register_blueprint(api, url_prefix="/api")
app.register_blueprint(app_api, url_prefix="/api/v2")


@app.errorhandler(413)
def too_large(_error):
    return jsonify(error="Fichier trop volumineux. Vérifiez les limites configurées."), 413


@app.get("/")
def home():
    if ONLINE:
        return (FRONTEND / "index.html").read_text(encoding="utf-8").replace("<html ", "<html data-online ", 1)
    return send_from_directory(FRONTEND, "index.html", max_age=0)


@app.get("/assets/<path:name>")
def assets(name):
    mime = "text/javascript" if name.endswith(".js") else None   # the Windows registry sometimes says otherwise
    return send_from_directory(FRONTEND, name, max_age=0, mimetype=mime)


def _every_minute():
    from backend.services import timetable
    from backend.services.devices import link
    while True:
        for task in (timetable.remind, link.check_alive):
            try:
                task()
            except Exception:
                log.exception("Periodic task failed")
        time.sleep(60)


def start_services():
    """Background work, device link and reminders. Not started by tests or by a simple import."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    from backend.services import documents, events, intake, jobs  # noqa: F401  (registers the job handlers)
    from backend.services.devices import link
    link.on_audio = intake.device_audio
    events.on_gone = link.window_closed
    jobs.start()
    intake.recover_live()
    jobs.enqueue("reindex")
    jobs.enqueue("embed")
    link.start()
    threading.Thread(target=_every_minute, daemon=True, name="reminders").start()
