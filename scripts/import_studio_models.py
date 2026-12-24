"""Imports the models of samples/studio_models into the 3D studio of a running EduVision.

They come from the artifact "amen office design". Running it again adds only the missing ones.
Usage: venv\\Scripts\\python.exe scripts\\import_studio_models.py [http://127.0.0.1:5000]
"""
import json
import sys
from pathlib import Path

import requests

FOLDER = Path(__file__).resolve().parents[1] / "samples" / "studio_models"


def main(base):
    api = base.rstrip("/") + "/api/v2/models"
    listing = requests.get(api, timeout=10)
    listing.raise_for_status()
    present = listing.json()["models"]
    names, defaults = {m["name"] for m in present}, {m["category"] for m in present if m["is_default"]}
    added = 0
    for m in json.loads((FOLDER / "manifest.json").read_text(encoding="utf-8")):
        if m["name"] in names:
            continue
        with open(FOLDER / f"{m['id']}.glb", "rb") as f:
            reply = requests.post(api, files={"file": (m["id"] + ".glb", f)}, data={"name": m["name"], "category": m["category"]}, timeout=30)
        if not reply.ok:
            raise SystemExit(f"{m['name']}: {reply.text}")
        if m["is_default"] and m["category"] not in defaults:      # a default chosen by the user stays
            requests.patch(f"{api}/{reply.json()['id']}", json={"is_default": True}, timeout=10).raise_for_status()
        added += 1
    print(f"{added} models added, {len(present)} were already there")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5000")
