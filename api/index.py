"""Vercel entry point: the online version (backend/online.py). On a computer, use LANCER_EDUVISION.bat instead."""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["EDUVISION_ONLINE"] = "1"
os.environ.setdefault("EDUVISION_DATA_DIR", str(Path(tempfile.gettempdir()) / "eduvision_online"))
# Public address and public key of the database: they open nothing without EDUVISION_SECRET, which only exists in the hosting settings.
os.environ.setdefault("SUPABASE_URL", "https://bvzyyswcofhhntrcdwan.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "sb_publishable_bUasy53DenxuIXDjUxmhrA_bOK0xMUP")

from backend import online  # noqa: E402

online.prepare(os.environ["EDUVISION_DATA_DIR"])

from backend.app import app  # noqa: E402,F401
