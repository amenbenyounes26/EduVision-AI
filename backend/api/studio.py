"""3D classrooms, imported models, and the recording device."""
from flask import jsonify, request

from backend.api import app_api, body, upload
from backend.api.media import _send
from backend.services import classrooms
from backend.services.devices import link
from config.settings import ONLINE


@app_api.get("/classrooms")
def list_classrooms():
    return jsonify(classrooms=classrooms.listing())


@app_api.post("/classrooms")
def create_classroom():
    data = body()
    return jsonify(id=classrooms.create(data.get("name"), data.get("scene"))), 201


@app_api.get("/classrooms/<int:cid>")
def get_classroom(cid):
    return jsonify(classrooms.get(cid))


@app_api.patch("/classrooms/<int:cid>")
def update_classroom(cid):
    classrooms.update(cid, body())
    return jsonify(ok=True)


@app_api.delete("/classrooms/<int:cid>")
def delete_classroom(cid):
    classrooms.delete(cid)
    return jsonify(ok=True)


@app_api.get("/models")
def list_models():
    return jsonify(models=classrooms.models())


@app_api.post("/models")
def add_model():
    return jsonify(classrooms.add_model(upload(), request.form.get("name"), request.form.get("category", "other"))), 201


@app_api.patch("/models/<int:mid>")
def update_model(mid):
    return jsonify(classrooms.update_model(mid, body()))


@app_api.post("/models/<int:mid>/file")
def replace_model(mid):
    return jsonify(classrooms.replace_file(mid, upload()))


@app_api.get("/models/<int:mid>/file")
def model_file(mid):
    # `v` is the stored name: it changes with the file
    return _send(classrooms.model(mid)["path"], mime="model/gltf-binary", max_age=604800 if request.args.get("v") else 0)


@app_api.get("/models/<int:mid>/usage")
def model_usage(mid):
    return jsonify(classrooms=classrooms.model_usage(mid))


@app_api.delete("/models/<int:mid>")
def delete_model(mid):
    classrooms.delete_model(mid)
    return jsonify(ok=True)


# ---------------------------------------------------------------- device and recording lifecycle
@app_api.get("/device")
def device_status():
    if ONLINE:
        from backend import online
        return jsonify(online.device_status())
    return jsonify(link.status())


@app_api.post("/device/start")
def device_start():
    data = body()
    return jsonify(session=link.begin("iot" if data.get("via") == "iot" else "local", data.get("client"))), 202


@app_api.post("/device/stop")
def device_stop():
    link.end()
    return jsonify(link.status())


@app_api.post("/device/camera")
def device_camera():
    data = body()
    link.camera(data.get("session"), data.get("state"), data.get("error"))
    return jsonify(link.status())


@app_api.post("/device/test")
def device_test():
    return jsonify(milliseconds=link.test())
