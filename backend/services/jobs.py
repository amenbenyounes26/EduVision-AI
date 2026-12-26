"""Background work. Separate lanes: a long transcription never blocks a whiteboard capture, and the first download of the
search model never blocks either of them."""
import logging
import queue
import threading

from backend.database import db, now_iso
from backend.services import events
from config.settings import ONLINE

log = logging.getLogger("eduvision.jobs")
_handlers = {}
_lanes = {"light": queue.Queue(), "heavy": queue.Queue(), "index": queue.Queue()}
_started = False


def handler(kind, lane="light"):
    def register(fn):
        _handlers[kind] = (fn, lane)
        return fn
    return register


def enqueue(kind, target_id=None):
    with db() as c:
        same = c.execute("SELECT id FROM jobs WHERE kind=? AND target_id IS ? AND status='queued'", (kind, target_id)).fetchone()
        if same:
            return same["id"]
        job_id = c.execute("INSERT INTO jobs(kind,target_id,created_at,updated_at) VALUES (?,?,?,?)",
                           (kind, target_id, now_iso(), now_iso())).lastrowid
    if not ONLINE:                      # online, the page asks for the work (backend/api/session.py)
        _lanes[_handlers[kind][1]].put(job_id)
    return job_id


def run(job_id):
    with db() as c:
        job = c.execute("SELECT * FROM jobs WHERE id=? AND status IN ('queued','running')", (job_id,)).fetchone()
        if not job:
            return
        c.execute("UPDATE jobs SET status='running',updated_at=? WHERE id=?", (now_iso(), job_id))
    status, error = "done", None
    try:
        _handlers[job["kind"]][0](job["target_id"])
    except Exception as exc:
        log.exception("Job %s (%s %s) failed", job_id, job["kind"], job["target_id"])
        status, error = "failed", str(exc)[:1000]
    with db() as c:
        c.execute("UPDATE jobs SET status=?,error=?,updated_at=? WHERE id=?", (status, error, now_iso(), job_id))
    events.publish("job", id=job_id, kind=job["kind"], target_id=job["target_id"], status=status, error=error)


def run_pending():
    """Runs everything queued in the current thread (tests and command line)."""
    while True:
        with db() as c:
            row = c.execute("SELECT id FROM jobs WHERE status='queued' ORDER BY id LIMIT 1").fetchone()
        if not row:
            return
        run(row["id"])


def _worker(lane):
    while True:
        job_id = _lanes[lane].get()
        try:
            run(job_id)
        except Exception:
            log.exception("Job runner error")


def start():
    global _started
    if _started:
        return
    _started = True
    with db() as c:   # work interrupted by a shutdown starts again
        c.execute("UPDATE jobs SET status='queued' WHERE status='running'")
        pending = c.execute("SELECT id,kind FROM jobs WHERE status='queued' ORDER BY id").fetchall()
    for lane in _lanes:
        while not _lanes[lane].empty():
            _lanes[lane].get_nowait()
    for row in pending:
        if row["kind"] in _handlers:
            _lanes[_handlers[row["kind"]][1]].put(row["id"])
    for lane in _lanes:
        threading.Thread(target=_worker, args=(lane,), daemon=True, name=f"jobs-{lane}").start()
