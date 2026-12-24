"""Vercel entry point: the read-only online demo. On a computer, use LANCER_EDUVISION.bat instead."""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
DATA = Path(tempfile.gettempdir()) / "eduvision_demo"
os.environ["EDUVISION_DEMO"] = "1"
os.environ["EDUVISION_DATA_DIR"] = str(DATA)

from backend import demo  # noqa: E402

demo.prepare(DATA)

from backend.app import app  # noqa: E402,F401
