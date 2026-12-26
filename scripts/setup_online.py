"""Gives the hosting (Vercel) the two secrets of the online version, without ever showing them.

Run once, and again after a change of key:  venv\\Scripts\\python.exe scripts\\setup_online.py
GROQ_API_KEY comes from .env, EDUVISION_SECRET from .env.online. Both files stay on this computer.
"""
import shutil
import subprocess
import sys
from pathlib import Path

from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
PROJECT = "eduvision-ai"


def vercel(*args, **options):
    npx = shutil.which("npx") or sys.exit("Node.js is needed: https://nodejs.org")
    return subprocess.run([npx, "--yes", "vercel", *args], cwd=ROOT, **options)


def main():
    values = {"GROQ_API_KEY": dotenv_values(ROOT / ".env").get("GROQ_API_KEY"),
              "EDUVISION_SECRET": dotenv_values(ROOT / ".env.online").get("EDUVISION_SECRET")}
    missing = [name for name, value in values.items() if not value]
    if missing:
        sys.exit(f"Missing value: {', '.join(missing)}")
    if vercel("whoami", capture_output=True).returncode and vercel("login").returncode:
        sys.exit("Sign-in to Vercel was not completed.")
    if vercel("link", "--project", PROJECT, "--yes", stdout=subprocess.DEVNULL).returncode:
        sys.exit("The Vercel project was not found with this account.")
    for name, value in values.items():
        vercel("env", "rm", name, "production", "--yes", capture_output=True)      # an earlier value, if any
        done = vercel("env", "add", name, "production", "--sensitive", input=value.strip().encode(), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if done.returncode:
            sys.exit(f"{name} could not be saved: {done.stderr.decode(errors='replace').replace(value.strip(), '***')[-400:]}")
        print(f"{name}: saved")
    print("Finished. The next deployment uses these values.")


if __name__ == "__main__":
    main()
