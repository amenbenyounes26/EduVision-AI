"""Starts the EduVision AI server in the background when needed, then opens it in the browser."""
import os
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from config.settings import DATA_DIR, PORT  # noqa: E402

LOG = DATA_DIR / "storage" / "web_server.log"


def answers(port):
    try:
        return "values" in requests.get(f"http://127.0.0.1:{port}/api/v2/settings", timeout=2).json()
    except (requests.RequestException, ValueError):
        return False


def free(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def main():
    port = int(os.getenv("EDUVISION_PORT", PORT))
    if not answers(port):
        port = next((p for p in range(port, port + 20) if free(p)), None)      # another program may hold the usual port
        if port is None:
            sys.exit("No free network port was found on this computer.")
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG, "a", encoding="utf-8") as log:
            server = subprocess.Popen([sys.executable, str(ROOT / "run_server.py")], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                      env={**os.environ, "EDUVISION_PORT": str(port)}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        limit = time.time() + 90            # the first start can be slow: large libraries, antivirus
        while not answers(port):
            if server.poll() is not None or time.time() > limit:
                sys.exit(f"The EduVision AI server did not start. Details: {LOG}")
            time.sleep(0.3)
    if "--no-browser" not in sys.argv:
        webbrowser.open(f"http://127.0.0.1:{port}/")


if __name__ == "__main__":
    main()
