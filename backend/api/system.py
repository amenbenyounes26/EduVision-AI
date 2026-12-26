"""Settings, live events, notifications, storage."""
import os
import tempfile
import threading
from pathlib import Path

from flask import Response, jsonify, request, send_file

from backend.api import app_api, body, upload
from backend.database import db
from backend.services import backup, events, jobs, overview, rag, store
from backend.services.devices import link


@app_api.get("/events")
def event_stream():
    client = request.args.get("client", "")[:64]
    if not client:
        raise ValueError("client is required")
    return Response(events.stream(client, request.args.get("camera") == "granted"), mimetype="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app_api.get("/settings")
def get_settings():
    return jsonify(values=store.all_settings(), defaults=store.DEFAULTS, has_api_key=bool(store.api_key()))


@app_api.patch("/settings")
def patch_settings():
    changed = store.update(body())
    if any(k.startswith("iot.") for k in changed):
        link.start()
    if changed.get("ai.semantic_search"):
        jobs.enqueue("embed")
    events.publish("settings")
    return jsonify(changed=changed)


@app_api.put("/settings/api-key")
def set_api_key():
    store.save_api_key(body().get("value", ""))
    events.publish("settings")
    return jsonify(ok=True)


@app_api.get("/ai/models")
def ai_models():
    from artificial_intelligence.ai_client import list_models
    return jsonify(models=list_models())


@app_api.get("/system")
def system_status():
    import shutil
    from artificial_intelligence.image_analysis import tesseract_path
    return jsonify(ffmpeg=bool(shutil.which("ffmpeg")), tesseract=bool(tesseract_path()), search=rag.status(), storage=backup.usage())


@app_api.post("/system/stop")
def stop_server():
    """The browser has no window to close the server with. Unfinished processing resumes at the next start."""
    if link.recording["state"] != "idle":
        return jsonify(error="Un enregistrement est en cours. Arrêtez-le d’abord."), 409
    threading.Timer(0.5, os._exit, (0,)).start()       # after this answer has been sent
    return jsonify(ok=True)


@app_api.post("/storage/clear-cache")
def clear_cache():
    backup.clear_cache()
    return jsonify(ok=True)


@app_api.post("/storage/reindex")
def reindex():
    with db() as c:
        c.execute("DELETE FROM chunks")
        c.execute("DELETE FROM chunks_fts")
    jobs.enqueue("reindex")
    return jsonify(ok=True), 202


@app_api.post("/storage/backup")
def make_backup():
    path = backup.create()
    return jsonify(name=path.name, size=path.stat().st_size), 201


@app_api.get("/storage/backup/<name>")
def get_backup(name):
    path = (backup.BACKUPS / name).resolve()
    if path.parent != backup.BACKUPS.resolve() or not path.is_file():
        raise LookupError("Sauvegarde introuvable")
    return send_file(path, as_attachment=True, download_name=path.name)


@app_api.post("/storage/restore")
def restore_backup():
    file = upload()
    with tempfile.TemporaryDirectory(prefix="eduvision_") as temp:
        archive = Path(temp) / "backup.zip"
        file.save(archive)
        safety = backup.restore(archive)
    return jsonify(previous=safety.name)


@app_api.get("/alerts")
def list_alerts():
    return jsonify(overview.alerts())


@app_api.post("/alerts/read")
def read_alerts():
    ids = body().get("ids")
    with db() as c:
        if ids:
            c.executemany("UPDATE alerts SET is_read=1 WHERE id=?", [(int(i),) for i in ids])
        else:
            c.execute("UPDATE alerts SET is_read=1")
    return jsonify(ok=True)


@app_api.delete("/alerts")
def clear_alerts():
    with db() as c:
        c.execute("DELETE FROM alerts")
    return jsonify(ok=True)
