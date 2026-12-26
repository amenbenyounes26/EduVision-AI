"""Paths and uploads: everything stored stays inside the data folder."""
import re
import uuid
from pathlib import Path

from werkzeug.utils import secure_filename

from backend import online
from config.settings import DATA_DIR


def relative(path):
    return Path(path).resolve().relative_to(DATA_DIR).as_posix()


def absolute(stored):
    path = (DATA_DIR / str(stored)).resolve()
    if not path.is_relative_to(DATA_DIR / "storage"):
        raise FileNotFoundError("File outside the storage folder")
    if not path.is_file():
        online.restore_file(stored, path)
    if not path.is_file():
        raise FileNotFoundError(f"File missing: {Path(str(stored)).name}")
    return path


def unique(folder, name):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{uuid.uuid4().hex[:8]}_{secure_filename(name) or 'file'}"


def save_upload(upload, folder, allowed, max_mb):
    """Checks the extension and size, then stores the file. Raises ValueError with a readable reason."""
    name = Path(upload.filename or "").name
    ext = Path(name).suffix.lower()
    if ext not in allowed:
        raise ValueError(f"{ext or 'This file type'} is not supported. Accepted: {', '.join(sorted(allowed))}")
    path = unique(folder, name)
    upload.save(path)
    size = path.stat().st_size
    if size == 0 or size > max_mb * 1024 * 1024:
        path.unlink()
        raise ValueError("The file is empty" if size == 0 else f"The file is larger than {max_mb} MB (see Settings, Storage)")
    return path


def download_name(title, suffix):
    return (re.sub(r'[\\/:*?"<>|\r\n]+', " ", title).strip()[:120] or "document") + suffix


def remove(stored):
    if stored and not online.is_sample(stored):          # the sample files are shared by every workspace
        try:
            absolute(stored).unlink()
        except FileNotFoundError:
            pass
