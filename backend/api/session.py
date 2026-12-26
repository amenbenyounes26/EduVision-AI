"""Accounts and waiting work of the online version."""
from datetime import datetime, timedelta, timezone

from flask import jsonify

from backend import online
from backend.api import app_api, body
from backend.database import db
from backend.services import jobs


@app_api.get("/session")
def current_session():
    return jsonify(user=online.describe(online.session()))


@app_api.post("/session")
def sign_in():
    data = body()
    return online.sign_in(data.get("email"), data.get("password"))


@app_api.post("/session/guest")
def sign_in_guest():
    return online.sign_in_guest()


@app_api.delete("/session")
def sign_out():
    return online.sign_out()


@app_api.get("/daily")
def daily():
    """Called once a day by the hosting (vercel.json)."""
    online.daily()
    return jsonify(ok=True)


@app_api.post("/jobs/run")
def run_jobs():
    """There is no background work online: the page asks for it after a change (see `X-Jobs`)."""
    late = (datetime.now(timezone.utc) - timedelta(minutes=6)).isoformat()
    with db() as c:
        c.execute("UPDATE jobs SET status='queued' WHERE status='running' AND updated_at<?", (late,))
    jobs.run_pending()
    return jsonify(ok=True)
