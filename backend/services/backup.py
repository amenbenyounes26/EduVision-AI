"""Storage report, backup and restore of the database and files (never .env)."""
import shutil
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

from backend.database import create_alert, db, init_db
from backend.services import events, jobs
from config.settings import CACHE_DIR, DATA_DIR, DB_PATH, DOCUMENT_DIR, AUDIO_DIR, IMAGE_DIR, MODEL_DIR, PDF_DIR, VIDEO_DIR

FOLDERS = {"images": IMAGE_DIR, "audio": AUDIO_DIR, "videos": VIDEO_DIR, "pdf": PDF_DIR, "documents": DOCUMENT_DIR, "models3d": MODEL_DIR}
BACKUPS = DATA_DIR / "backups"
DB_NAME = "data_base/eduvision.db"


def usage():
    size = lambda folder: sum(f.stat().st_size for f in folder.rglob("*") if f.is_file()) if folder.is_dir() else 0
    return {"folders": {k: size(v) for k, v in FOLDERS.items()}, "cache": size(CACHE_DIR), "database": DB_PATH.stat().st_size,
            "backups": size(BACKUPS), "free": shutil.disk_usage(DATA_DIR).free, "path": str(DATA_DIR)}


def clear_cache():
    for f in CACHE_DIR.glob("*"):
        if f.is_file():
            f.unlink(missing_ok=True)


def create(prefix="EduVision"):
    BACKUPS.mkdir(exist_ok=True)
    target = BACKUPS / f"{prefix}_{datetime.now():%Y-%m-%d_%H%M%S}.zip"
    try:
        with tempfile.TemporaryDirectory(prefix="eduvision_backup_") as temp, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
            copy = Path(temp) / "eduvision.db"
            with closing(sqlite3.connect(DB_PATH)) as source, closing(sqlite3.connect(copy)) as dest:
                source.backup(dest)          # consistent even while the application writes
            z.write(copy, DB_NAME)
            for folder in FOLDERS.values():
                for f in folder.rglob("*"):
                    if f.is_file() and not f.name.startswith("EduVision_backup_"):
                        z.write(f, f.relative_to(DATA_DIR).as_posix())
    except Exception:
        target.unlink(missing_ok=True)
        raise
    return target


def restore(archive):
    """Replaces the current data. The current state is backed up first and its path returned."""
    with db() as c:
        if c.execute("SELECT 1 FROM jobs WHERE status='running'").fetchone():
            raise ValueError("Files are still being processed. Try again when it is finished.")
    prefixes = {f"storage/{name}/" for name in FOLDERS}
    with tempfile.TemporaryDirectory(prefix="eduvision_restore_", dir=DATA_DIR) as temp:
        payload = Path(temp)
        try:
            with zipfile.ZipFile(archive) as z:
                for info in z.infolist():
                    name = info.filename.replace("\\", "/")
                    if info.is_dir() or not (name == DB_NAME or any(name.startswith(p) for p in prefixes)):
                        continue
                    target = (payload / name).resolve()
                    if not target.is_relative_to(payload.resolve()):
                        raise ValueError("This archive contains an invalid path")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(info) as src, open(target, "wb") as dst:
                        shutil.copyfileobj(src, dst)
        except zipfile.BadZipFile:
            raise ValueError("This is not a valid ZIP archive") from None
        restored = payload / DB_NAME
        if not restored.is_file():
            raise ValueError("This archive is not an EduVision backup (no database inside)")
        try:
            with closing(sqlite3.connect(restored)) as check:
                if check.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or not check.execute(
                        "SELECT 1 FROM sqlite_master WHERE name='sessions'").fetchone():
                    raise ValueError("The database in this archive is damaged")
        except sqlite3.DatabaseError:
            raise ValueError("The database in this archive is damaged") from None
        safety = create("before_restore")
        with closing(sqlite3.connect(restored)) as source, closing(sqlite3.connect(DB_PATH)) as dest:
            source.backup(dest)
        for name, folder in FOLDERS.items():
            old = payload / "old" / name
            old.parent.mkdir(exist_ok=True)
            if folder.exists():
                shutil.move(folder, old)
            new = payload / "storage" / name
            shutil.move(new, folder) if new.is_dir() else folder.mkdir(parents=True)
    clear_cache()
    init_db()
    jobs.enqueue("reindex")
    create_alert("success", "Backup restored", f"The previous data was saved in {safety.name}.")
    events.publish("reload")
    return safety
