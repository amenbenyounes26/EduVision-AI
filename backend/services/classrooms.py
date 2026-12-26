"""3D classrooms and the library of imported models (GLB)."""
import base64
import json
import struct
from pathlib import Path

from backend.database import db, now_iso
from backend.services import events, files
from config.settings import MODEL_DIR

CATEGORIES = {"table", "chair", "whiteboard", "camera", "furniture", "teacher_desk", "door", "window",
              "esp32", "microphone", "push_button", "led", "other"}
MAX_OBJECTS = 1000


def _numbers(value, count, name):
    if not isinstance(value, list) or len(value) != count or not all(isinstance(x, (int, float)) and abs(x) < 1e5 for x in value):
        raise ValueError(f"Valeur invalide : {name}")
    return value


def check_scene(scene):
    """Rejects a damaged scene instead of storing it over a good one."""
    if not isinstance(scene, dict) or not isinstance(scene.get("objects"), list):
        raise ValueError("Salle invalide")
    if len(scene["objects"]) > MAX_OBJECTS:
        raise ValueError(f"Une salle peut contenir {MAX_OBJECTS} objets au plus")
    ids = set()
    for o in scene["objects"]:
        for key in ("position", "rotation", "scale"):
            _numbers(o.get(key), 3, key)
        if not o.get("id") or o["id"] in ids or not o.get("type"):
            raise ValueError("Objet invalide dans la salle")
        ids.add(o["id"])
    return scene


def listing():
    with db() as c:
        rows = c.execute("SELECT id,name,thumbnail,created_at,updated_at,scene FROM classrooms ORDER BY updated_at DESC").fetchall()
    return [{**{k: r[k] for k in ("id", "name", "thumbnail", "created_at", "updated_at")}, "objects": len(json.loads(r["scene"])["objects"])} for r in rows]


def get(cid):
    with db() as c:
        row = c.execute("SELECT * FROM classrooms WHERE id=?", (cid,)).fetchone()
    if not row:
        raise LookupError("Salle introuvable")
    return {**dict(row), "scene": json.loads(row["scene"])}


def _name(value):
    name = str(value or "").strip()[:120]
    if not name:
        raise ValueError("La salle doit avoir un nom")
    return name


def create(name, scene):
    with db() as c:
        return c.execute("INSERT INTO classrooms(name,scene,created_at,updated_at) VALUES (?,?,?,?)",
                         (_name(name), json.dumps(check_scene(scene)), now_iso(), now_iso())).lastrowid


def update(cid, data):
    get(cid)
    fields = {}
    if "name" in data:
        fields["name"] = _name(data["name"])
    if "scene" in data:
        fields["scene"] = json.dumps(check_scene(data["scene"]))
    picture = data.get("thumbnail")
    if isinstance(picture, str) and picture.startswith("data:image/jpeg;base64,") and len(picture) < 400_000:
        base64.b64decode(picture.split(",", 1)[1], validate=True)
        fields["thumbnail"] = picture
    if fields:
        with db() as c:
            c.execute(f"UPDATE classrooms SET {','.join(k + '=?' for k in fields)},updated_at=? WHERE id=?", (*fields.values(), now_iso(), cid))


def delete(cid):
    get(cid)
    with db() as c:
        c.execute("DELETE FROM classrooms WHERE id=?", (cid,))


# ---------------------------------------------------------------- models
def models():
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM models3d ORDER BY name COLLATE NOCASE")]


def model(mid):
    with db() as c:
        row = c.execute("SELECT * FROM models3d WHERE id=?", (mid,)).fetchone()
    if not row:
        raise LookupError("Modèle introuvable")
    return dict(row)


def check_glb(path):
    """A GLB is self-contained; .gltf files depend on side files, so they are refused with an explanation."""
    data = Path(path).read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        raise ValueError("Ce fichier n’est pas un GLB. Dans Blender, exportez au format glTF Binary (.glb).")
    version, length = struct.unpack("<II", data[4:12])
    size, kind = struct.unpack("<I4s", data[12:20])
    if version != 2 or length > len(data) or kind != b"JSON":
        raise ValueError("Ce fichier GLB est endommagé ou utilise un ancien format (glTF 2.0 requis)")
    info = json.loads(data[20:20 + size])
    if any(not str(b.get("uri", "data:")).startswith("data:") for b in info.get("buffers", []) + info.get("images", [])):
        raise ValueError("Ce modèle dépend de fichiers séparés. Exportez-le en un seul GLB, textures incluses.")
    unsupported = set(info.get("extensionsRequired", [])) & {"KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu"}
    if unsupported:
        raise ValueError(f"Ce modèle utilise {', '.join(sorted(unsupported))}. Exportez-le sans compression.")
    if not info.get("meshes"):
        raise ValueError("Ce modèle ne contient aucune géométrie")


def _category(value):
    if value not in CATEGORIES:
        raise ValueError("Catégorie inconnue")
    return value


def add_model(upload, name, category, max_mb=100):
    path = files.save_upload(upload, MODEL_DIR, {".glb"}, max_mb)
    try:
        check_glb(path)
        _category(category)
    except Exception:
        path.unlink()
        raise
    with db() as c:
        mid = c.execute("INSERT INTO models3d(name,category,path,size,created_at) VALUES (?,?,?,?,?)",
                        ((name or Path(upload.filename).stem).strip()[:120], category, files.relative(path), path.stat().st_size, now_iso())).lastrowid
    events.publish("models", id=mid)
    return model(mid)


def replace_file(mid, upload, max_mb=100):
    """New file, same model: every classroom that uses it is updated."""
    old = model(mid)
    path = files.save_upload(upload, MODEL_DIR, {".glb"}, max_mb)
    try:
        check_glb(path)
    except Exception:
        path.unlink()
        raise
    with db() as c:
        c.execute("UPDATE models3d SET path=?,size=? WHERE id=?", (files.relative(path), path.stat().st_size, mid))
    files.remove(old["path"])
    events.publish("models", id=mid)
    return model(mid)


def update_model(mid, data):
    current, fields = model(mid), {}
    if str(data.get("name") or "").strip():
        fields["name"] = str(data["name"]).strip()[:120]
    if "category" in data:
        fields["category"] = _category(data["category"])
    for key, low, high in (("scale", 0.0001, 10000), ("rotation_y", -360, 360)):
        if key in data:
            fields[key] = float(data[key])
            if not low <= fields[key] <= high:
                raise ValueError(f"Valeur invalide : {key}")
    with db() as c:
        if "is_default" in data:   # one default model per category: it stands for the built-in object everywhere
            c.execute("UPDATE models3d SET is_default=0 WHERE category=?", (fields.get("category", current["category"]),))
            fields["is_default"] = int(bool(data["is_default"]))
        if fields:
            c.execute(f"UPDATE models3d SET {','.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), mid))
    events.publish("models", id=mid)
    return model(mid)


def model_usage(mid):
    with db() as c:
        rows = c.execute("SELECT name,scene FROM classrooms").fetchall()
    return [r["name"] for r in rows if any(o.get("model_id") == mid for o in json.loads(r["scene"])["objects"])]


def delete_model(mid):
    row = model(mid)
    with db() as c:
        c.execute("DELETE FROM models3d WHERE id=?", (mid,))
    files.remove(row["path"])
    events.publish("models", id=mid)
