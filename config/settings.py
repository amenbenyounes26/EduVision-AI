import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env", override=True)
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
GROQ_VISION_MODEL = os.getenv("GROQ_VISION_MODEL", "qwen/qwen3.8-27b")
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "5000"))
DEBUG = os.getenv("DEBUG", "false").lower() == "true"
API_TOKEN = os.getenv("API_TOKEN", "")
ONLINE = os.getenv("EDUVISION_ONLINE") == "1"      # version hosted for several visitors, see backend/online.py
MAX_IMAGE_MB = int(os.getenv("MAX_IMAGE_MB", "12"))
MAX_AUDIO_MB = int(os.getenv("MAX_AUDIO_MB", "25"))
MAX_VIDEO_MB = int(os.getenv("MAX_VIDEO_MB", "250"))
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")
TESSERACT_CMD = os.getenv("TESSERACT_CMD", "")
# Données (base + fichiers) : le projet par défaut, un autre dossier pour les tests et le développement.
DATA_DIR = Path(os.getenv("EDUVISION_DATA_DIR") or ROOT).resolve()
MQTT_BROKER = os.getenv("MQTT_BROKER", "broker.hivemq.com")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_TOPIC = os.getenv("MQTT_TOPIC", "")
DB_PATH = DATA_DIR / "data_base" / "eduvision.db"
IMAGE_DIR = DATA_DIR / "storage" / "images"
AUDIO_DIR = DATA_DIR / "storage" / "audio"
VIDEO_DIR = DATA_DIR / "storage" / "videos"
PDF_DIR = DATA_DIR / "storage" / "pdf"
DOCUMENT_DIR = DATA_DIR / "storage" / "documents"
MODEL_DIR = DATA_DIR / "storage" / "models3d"
CACHE_DIR = DATA_DIR / "storage" / "cache"
for folder in (DB_PATH.parent, IMAGE_DIR, AUDIO_DIR, VIDEO_DIR, PDF_DIR, DOCUMENT_DIR, MODEL_DIR, CACHE_DIR):
    folder.mkdir(parents=True, exist_ok=True)
