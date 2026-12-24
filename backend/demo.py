"""Read-only online demo (EDUVISION_DEMO=1): sample data, no camera, no AI key. The application itself runs on a computer."""
import json
import shutil
import threading
import time
from pathlib import Path

from flask import jsonify, request

ROOT = Path(__file__).resolve().parents[1]
CLOSED = ("/api/v2/events", "/api/v2/storage", "/api/v2/ai")      # nothing to show there without the local application
REFUSED = "This is the online demo: it is read only. Install EduVision AI on your computer to record, import and edit."
_lock = threading.Lock()
_device = {"at": 0.0, "status": None}


def prepare(folder):
    """Copies the sample data to a writable folder. Must run before config.settings is imported."""
    folder = Path(folder)
    if (folder / "data_base" / "eduvision.db").is_file():
        return
    for part in ("storage", "data_base"):
        shutil.copytree(ROOT / "demo" / part, folder / part, dirs_exist_ok=True)
    models = folder / "storage" / "models3d"
    models.mkdir(parents=True, exist_ok=True)
    for model in (ROOT / "samples" / "studio_models").glob("*.glb"):
        shutil.copyfile(model, models / model.name)


def guard():
    path = request.path
    if request.method not in ("GET", "HEAD"):
        return jsonify(error=REFUSED), 403
    if path == "/" or path.startswith("/assets/") or (path.startswith("/api/v2/") and not path.startswith(CLOSED)):
        return None
    return jsonify(error=REFUSED), 403


def device_status():
    """State the board left on the broker. The server only listens; the page itself answers the buttons (frontend/js/demo.js)."""
    from backend.services import store
    with _lock:
        if _device["status"] is None or time.time() - _device["at"] > 10:
            topic = store.get("iot.topic")
            broker, state = _read_state(store.get("iot.broker"), store.get("iot.port"), topic + "/state")
            _device.update(at=time.time(), status={
                "enabled": True, "broker": broker, "broker_error": None, "topic": topic, "device": state, "device_seen": None, "device_legacy": False,
                "recording": {"state": "idle", "session": None, "via": None, "started_at": None, "camera": False, "device_ok": False, "error": None}})
        return _device["status"]


def _read_state(host, port, topic, wait=3):
    import paho.mqtt.client as mqtt
    found, done = {"broker": "error", "state": "offline"}, threading.Event()

    def on_connect(client, _data, _flags, reason, _properties=None):
        if not reason.is_failure:
            found["broker"] = "connected"
            client.subscribe(topic)

    def on_message(_client, _data, message):
        try:
            state = json.loads(message.payload).get("state")
        except (ValueError, AttributeError):
            return
        if state in ("idle", "recording", "offline"):
            found["state"] = state
            done.set()

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.on_connect, client.on_message = on_connect, on_message
    try:
        client.connect(host, port, keepalive=15)
        client.loop_start()
        done.wait(wait)
        client.disconnect()
        client.loop_stop()
    except OSError:
        pass
    return found["broker"], found["state"]
