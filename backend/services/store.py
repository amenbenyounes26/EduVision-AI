"""Application settings: defaults, then .env values, then what the user saved in the database."""
import json
import os
import re
from pathlib import Path

from backend.database import db
from config import settings as env

SECRET_KEYS = {"ai.api_key": "GROQ_API_KEY"}
DEFAULTS = {
    "profile.name": "", "profile.program": "", "profile.institution": "",
    "appearance.theme": "dark", "appearance.accent": "#6366f1", "appearance.reduce_motion": False,
    "appearance.sidebar_collapsed": False, "appearance.sidebar_order": [], "appearance.sidebar_hidden": [],
    "dashboard.layout": None,
    "camera.device_id": "", "camera.microphone_id": "", "camera.resolution": "1280x720", "camera.record_audio": True,
    "camera.auto_process": True, "camera.auto_perspective": True, "camera.board_frames": True,
    "iot.enabled": bool(env.MQTT_TOPIC), "iot.broker": env.MQTT_BROKER, "iot.port": env.MQTT_PORT, "iot.topic": env.MQTT_TOPIC,
    "iot.allow_camera": True, "iot.ack_timeout": 30,
    "wokwi.project_url": "https://wokwi.com/projects/483750437542796289",
    "ai.base_url": "https://api.groq.com/openai/v1", "ai.model": env.GROQ_MODEL, "ai.vision_model": env.GROQ_VISION_MODEL,
    "ai.temperature": 0.2, "ai.semantic_search": True,
    "speech.engine": "local", "speech.local_model": env.WHISPER_MODEL, "speech.cloud_model": "whisper-large-v3-turbo",
    "storage.max_image_mb": env.MAX_IMAGE_MB, "storage.max_audio_mb": max(env.MAX_AUDIO_MB, 200), "storage.max_video_mb": max(env.MAX_VIDEO_MB, 1024),
    "storage.max_document_mb": 60,
    "notifications.upcoming": True, "notifications.lead_minutes": 15, "notifications.processing": True, "notifications.devices": True,
}
CHOICES = {
    "appearance.theme": {"dark", "light", "system"}, "speech.engine": {"local", "cloud"},
    "speech.local_model": {"tiny", "base", "small", "medium"},
    "camera.resolution": {"640x480", "1280x720", "1920x1080"},
}
RANGES = {"iot.port": (1, 65535), "iot.ack_timeout": (2, 60), "ai.temperature": (0, 1.5), "notifications.lead_minutes": (1, 180),
          "storage.max_image_mb": (1, 100), "storage.max_audio_mb": (1, 2048), "storage.max_video_mb": (1, 4096), "storage.max_document_mb": (1, 500)}

# Online, these belong to the site and not to the visitor. The address of the AI provider in particular receives the key.
MANAGED = ("ai.", "speech.", "iot.", "storage.", "wokwi.")
ONLINE_VALUES = {"iot.enabled": True, "iot.topic": env.MQTT_TOPIC or "eduvision/707340430af52f6d", "iot.allow_camera": False, "ai.semantic_search": False,
                 "speech.engine": "cloud", "storage.max_image_mb": 4, "storage.max_audio_mb": 4, "storage.max_video_mb": 4, "storage.max_document_mb": 4}


def _managed(key):
    return env.ONLINE and key.startswith(MANAGED)


def all_settings():
    values = {**DEFAULTS, **(ONLINE_VALUES if env.ONLINE else {})}
    with db() as c:
        for row in c.execute("SELECT key,value FROM settings"):
            if row["key"] in DEFAULTS and not _managed(row["key"]):
                values[row["key"]] = json.loads(row["value"])
    return values


def get(key):
    if _managed(key):
        return ONLINE_VALUES.get(key, DEFAULTS[key])
    with db() as c:
        row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return json.loads(row["value"]) if row else DEFAULTS[key]


def _check(key, value):
    default = DEFAULTS[key]
    if key in CHOICES and value not in CHOICES[key]:
        raise ValueError(f"{key} : valeur non prise en charge")
    if key in RANGES:
        value = float(value) if isinstance(default, float) else int(value)
        low, high = RANGES[key]
        if not low <= value <= high:
            raise ValueError(f"{key} doit être compris entre {low} et {high}")
    elif isinstance(default, bool):
        if not isinstance(value, bool):
            raise ValueError(f"{key} doit valoir vrai ou faux")
    elif isinstance(default, str):
        value = str(value).strip()[:500]
    if key == "appearance.accent" and not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise ValueError("La couleur d’accent doit ressembler à #6d7cff")
    if key == "iot.topic" and re.search(r"[#+\s]", value):
        raise ValueError("Le topic MQTT ne peut pas contenir #, + ni d’espaces")
    if key in ("ai.base_url", "wokwi.project_url") and value and not re.match(r"https?://", value):
        raise ValueError(f"{key} doit commencer par http:// ou https://")
    return value


def update(changes):
    unknown = set(changes) - set(DEFAULTS)
    if unknown:
        raise ValueError("Paramètre inconnu : " + ", ".join(sorted(unknown)))
    if any(map(_managed, changes)):
        raise ValueError("Ce paramètre est géré par la version en ligne")
    checked = {k: _check(k, v) for k, v in changes.items()}
    with db() as c:
        for key, value in checked.items():
            c.execute("INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                      (key, json.dumps(value, ensure_ascii=False)))
    return checked


def api_key():
    return os.environ.get("GROQ_API_KEY", "")


def save_api_key(value):
    """Writes the key to .env only: it never goes to the database, the logs or the browser."""
    value = str(value).strip()
    if not re.fullmatch(r"[A-Za-z0-9_\-.]{8,300}", value):
        raise ValueError("Ceci ne ressemble pas à une clé d’API")
    path = Path(env.ROOT) / ".env"
    lines = path.read_text(encoding="utf-8").splitlines() if path.is_file() else []
    found = False
    for i, line in enumerate(lines):
        if line.startswith("GROQ_API_KEY="):
            lines[i], found = "GROQ_API_KEY=" + value, True
    if not found:
        lines.append("GROQ_API_KEY=" + value)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.environ["GROQ_API_KEY"] = value
