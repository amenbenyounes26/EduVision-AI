"""Online version (EDUVISION_ONLINE=1, see api/index.py): accounts, one private workspace per account, and the limits of the hosting.

A workspace is the same SQLite file as on a computer, kept with its media in a private database (online/database.sql).
Each request reads its latest state. A request that changes something first takes the only right to write, works on a copy,
then stores it. The right is given back while the AI answers, so the rest of the application never waits for it.
"""
import base64
import gzip
import hashlib
import json
import os
import secrets
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import requests
from flask import g, has_request_context, jsonify, request
from itsdangerous import BadData, URLSafeTimedSerializer

from config.settings import DATA_DIR, DB_PATH, ONLINE, ROOT

COOKIE, SESSION_DAYS = "eduvision_session", 30
CLOSED = ("events", "storage", "system", "ai/", "settings/api-key", "recordings/live", "device/")     # need the application installed on a computer
OPEN = ("session", "session/guest", "daily")                                                         # available before signing in
STORED = {"captures": ("original_path", "corrected_path"), "documents": ("path",), "recordings": ("path", "web_path"),
          "models3d": ("path",), "timetable_imports": ("image_path",)}
FOLDER = DATA_DIR / "workspaces"
_cache, _cache_lock, _local = {}, threading.Lock(), threading.local()      # owner -> (version, database file)
_device_lock, _device = threading.Lock(), {"at": 0.0, "status": None}


# ---------------------------------------------------------------- sample data
def prepare(folder):
    """Copies the sample data of a new workspace to a writable folder. Must run before the database is opened."""
    folder = Path(folder)
    if (folder / "data_base" / "ready").is_file():
        return
    for part in ("storage", "data_base"):
        shutil.copytree(ROOT / "demo" / part, folder / part, dirs_exist_ok=True)
    models = folder / "storage" / "models3d"
    models.mkdir(parents=True, exist_ok=True)
    for model in (ROOT / "samples" / "studio_models").glob("*.glb"):
        shutil.copyfile(model, models / model.name)
    (folder / "data_base" / "ready").touch()


def _sample(stored):
    """The original of a sample file, which every workspace shares."""
    path = Path(str(stored))
    for source in (ROOT / "demo" / path, ROOT / "samples" / "studio_models" / path.name if path.parts[:2] == ("storage", "models3d") else None):
        if source and source.is_file():
            return source
    return None


def is_sample(stored):
    return ONLINE and _sample(stored) is not None


# ---------------------------------------------------------------- private database
def _call(name, **values):
    """Runs one function of online/database.sql. Its errors never reach the visitor: they could describe the storage."""
    if not hasattr(_local, "http"):
        _local.http = requests.Session()
    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_KEY", "")
    for attempt in range(2):
        try:
            reply = _local.http.post(f"{url}/rest/v1/rpc/{name}", headers={"apikey": key}, timeout=25,
                                     json={"p_secret": os.environ.get("EDUVISION_SECRET", ""), **{f"p_{k}": v for k, v in values.items()}})
            break
        except requests.RequestException:
            if attempt or name == "edu_save":
                raise RuntimeError("Le stockage en ligne ne répond pas. Réessayez dans un instant.") from None
    if reply.ok:
        return reply.json() if reply.content else None
    if "workspace full" in reply.text:
        raise ValueError("Cet espace en ligne est plein. Supprimez d’abord des documents ou des enregistrements.")
    print(f"online storage: {name} answered {reply.status_code} {reply.text[:200]}")
    raise RuntimeError("Le stockage en ligne a refusé la requête. Réessayez dans un instant.")


class Workspace:
    def __init__(self, owner):
        self.owner, self.path, self.token, self.files, self.before = owner, DB_PATH, None, [], None

    def _latest(self, **lock):
        with _cache_lock:
            version, path = _cache.get(self.owner, (0, None))
        if path and not path.is_file():
            version, path = 0, None
        reply = _call("edu_open", owner=self.owner, known=version, **lock)
        if reply.get("full"):
            raise RuntimeError("La version en ligne ne peut plus accueillir de nouvel invité aujourd’hui. Connectez-vous avec un compte.")
        if reply.get("data"):
            path = self._new_file()
            path.write_bytes(gzip.decompress(base64.b64decode(reply["data"])))
            with _cache_lock:
                _cache[self.owner] = (reply["version"], path)
        return reply, path if reply.get("version") else DB_PATH     # nothing saved yet: the sample data

    def _new_file(self):
        FOLDER.mkdir(parents=True, exist_ok=True)
        for old in FOLDER.glob("*.db"):
            if old.stat().st_mtime < time.time() - 1800:
                old.unlink(missing_ok=True)
        return FOLDER / f"{hashlib.sha256(self.owner.encode()).hexdigest()[:16]}_{secrets.token_hex(6)}.db"

    def read(self):
        self.path = self._latest()[1]

    def begin(self):
        token, limit = secrets.token_hex(16), time.monotonic() + 45
        while True:
            reply, path = self._latest(token=token, seconds=90)
            if reply["locked"]:
                break
            if time.monotonic() > limit:
                raise RuntimeError("Une autre modification est en cours d’enregistrement. Réessayez dans un instant.")
            time.sleep(0.3)
        self.token, self.files = token, reply["files"]
        self.path = self._new_file()                                # a failed request leaves no trace in the shared copy
        shutil.copyfile(path, self.path)
        self.before = self._content()[0]

    def _content(self):
        con = sqlite3.connect(self.path)
        try:
            data = con.serialize()
        finally:
            con.close()
        return hashlib.sha256(data).digest(), data

    def _used(self):
        con = sqlite3.connect(self.path)
        try:
            return {row[0] for table, columns in STORED.items() for column in columns
                    for row in con.execute(f"SELECT {column} FROM {table} WHERE {column}<>''")}
        finally:
            con.close()

    def commit(self):
        """Stores what changed and gives the right to write back."""
        digest, data = self._content()
        changed = digest != self.before
        used = self._used() if changed else set()
        for stored in used - set(self.files) if changed else ():
            path = DATA_DIR / stored
            if _sample(stored) is None and path.is_file():
                _call("edu_put_file", owner=self.owner, token=self.token, path=stored, data=base64.b64encode(path.read_bytes()).decode())
        reply = _call("edu_save", owner=self.owner, token=self.token, data=base64.b64encode(gzip.compress(data, 6)).decode() if changed else None,
                      drop=[f for f in self.files if f not in used] if changed else [])
        self.token = None
        if not reply["saved"]:
            raise RuntimeError("L’opération a pris trop de temps et n’a pas été enregistrée. Réessayez.")
        if changed:
            with _cache_lock:
                _cache[self.owner] = (reply["version"], self.path)

    def abandon(self):
        token, self.token = self.token, None
        if token:
            try:
                _call("edu_save", owner=self.owner, token=token, data=None)
            except RuntimeError:
                pass                                                # the right to write ends by itself


def workspace():
    return g.get("workspace") if ONLINE and has_request_context() else None


def connect(default=DB_PATH):
    """Database of the current workspace. Outside a change it is read-only, so nothing can be written in the shared sample data."""
    ws = workspace()
    if not ws:
        return sqlite3.connect(default, timeout=20)
    con = sqlite3.connect(ws.path, timeout=20)
    if not ws.token:
        con.execute("PRAGMA query_only=ON")
    return con


@contextmanager
def writing():
    """A change made after the request itself was stored (end of a streamed answer)."""
    ws = workspace()
    if not ws or ws.token:
        yield
        return
    ws.begin()
    try:
        yield
        ws.commit()
    finally:
        ws.abandon()


@contextmanager
def unlocked():
    """Stores the current state and lets other requests write during a long wait."""
    ws = workspace()
    if not ws or not ws.token:
        yield
        return
    ws.commit()
    try:
        yield
    finally:
        ws.begin()


def restore_file(stored, path):
    """Brings back a file of the workspace that this server does not have."""
    ws = workspace()
    if not ws:
        return
    source = _sample(stored)
    if source:
        data = source.read_bytes()
    else:
        found = _call("edu_get_file", owner=ws.owner, path=str(stored))
        if not found:
            return
        data = base64.b64decode(found)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f"{path.name}.{secrets.token_hex(4)}")
    part.write_bytes(data)
    part.replace(path)


def count_ai():
    ws = workspace()
    if ws and not _call("edu_use_ai", owner=ws.owner):
        raise RuntimeError("Les requêtes à l’IA du jour sont épuisées. Elles reprennent demain." + (" Un compte dispose d’un quota plus élevé." if ws.owner.startswith("guest:") else ""))


# ---------------------------------------------------------------- sessions
def _signer():
    secret = os.environ.get("EDUVISION_SECRET")
    if not secret:
        raise RuntimeError("La version en ligne n’est pas encore configurée.")
    return URLSafeTimedSerializer(secret, salt="eduvision-session")


def session():
    """{owner, name, email} of the visitor, or None."""
    try:
        return _signer().loads(request.cookies.get(COOKIE, ""), max_age=SESSION_DAYS * 86400)
    except BadData:
        return None


def describe(user):
    return user and {"name": user["name"], "email": user["email"], "guest": user["owner"].startswith("guest:")}


def _signed_in(user):
    response = jsonify(user=describe(user))
    secure = request.headers.get("X-Forwarded-Proto", request.scheme) == "https"
    response.set_cookie(COOKIE, _signer().dumps(user), max_age=SESSION_DAYS * 86400, httponly=True, secure=secure, samesite="Lax")
    return response


def sign_in(email, password):
    from werkzeug.security import check_password_hash, generate_password_hash
    address = request.headers.get("X-Real-Ip") or request.remote_addr or ""
    who = hashlib.sha256(f"{address}{os.environ.get('EDUVISION_SECRET')}".encode()).hexdigest()[:32]
    found = _call("edu_account", email=str(email or "")[:200], who=who)
    if found["blocked"]:
        return jsonify(error="Trop de tentatives. Attendez 15 minutes, puis réessayez."), 429
    known = found["password_hash"] or generate_password_hash("no account")      # same time with or without an account
    if not check_password_hash(known, str(password or "")[:200]) or not found["password_hash"]:
        return jsonify(error="L’e-mail ou le mot de passe est incorrect."), 401
    return _signed_in({"owner": f"account:{found['email']}", "name": found["name"], "email": found["email"]})


def sign_in_guest():
    return _signed_in({"owner": f"guest:{secrets.token_hex(12)}", "name": "", "email": ""})


def sign_out():
    response = jsonify(ok=True)
    response.delete_cookie(COOKIE)
    return response


def daily():
    _call("edu_daily")


# ---------------------------------------------------------------- around each request
def guard():
    path = request.path
    if path == "/" or path.startswith("/assets/"):
        return None
    if not path.startswith("/api/v2/"):
        return jsonify(error="Indisponible en ligne"), 403
    name, change = path.removeprefix("/api/v2/"), request.method not in ("GET", "HEAD")
    origin = request.headers.get("Origin")
    if change and (origin and origin.split("://")[-1] != request.host or request.headers.get("Sec-Fetch-Site") == "cross-site"):
        return jsonify(error="Requête d’un autre site refusée"), 403
    if name in OPEN:
        return None
    if name.startswith(CLOSED):
        return jsonify(error="Cette partie nécessite EduVision AI installé sur un ordinateur."), 403
    user = session()
    if not user:
        return jsonify(error="Connectez-vous d’abord", code="signin"), 401
    ws = g.workspace = Workspace(user["owner"])
    try:
        ws.begin() if change else ws.read()
    except (RuntimeError, ValueError) as exc:
        return jsonify(error=str(exc)), 503
    return None


def finish(response):
    """Stores the change before the answer leaves. `X-Jobs` asks the page to start the work that is waiting."""
    ws = workspace()
    if not ws or not ws.token:
        return response
    try:
        with connect() as c:
            waiting = c.execute("SELECT 1 FROM jobs WHERE status='queued' LIMIT 1").fetchone()
        ws.commit()
    except (RuntimeError, ValueError) as exc:
        return jsonify(error=str(exc)), 400 if isinstance(exc, ValueError) else 503
    if waiting:
        response.headers["X-Jobs"] = "1"
    return response


def close(_error=None):
    ws = workspace()
    if ws:
        ws.abandon()


# ---------------------------------------------------------------- Wokwi board
def device_status():
    """State the board left on the broker. The online version only listens (see also frontend/js/online.js)."""
    from backend.services import store
    with _device_lock:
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
