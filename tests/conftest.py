"""Tests run on a temporary data folder: the real database and files are never touched, and no AI request is sent."""
import os
import tempfile

os.environ["EDUVISION_DATA_DIR"] = tempfile.mkdtemp(prefix="eduvision_tests_")

import pytest  # noqa: E402

from artificial_intelligence import ai_client  # noqa: E402
from backend import database  # noqa: E402
from backend.app import app  # noqa: E402
from backend.services import captures, documents, events, intake, jobs, rag, recordings, store  # noqa: E402,F401


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*_a, **_k):
        raise RuntimeError("AI disabled in tests")
    monkeypatch.setattr(ai_client.requests, "request", refuse)


@pytest.fixture
def api():
    """Client of the application API on an empty database."""
    with database.db() as c:
        for (name,) in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'chunks_fts_%'").fetchall():
            c.execute(f"DELETE FROM {name}")
    store.update({"ai.semantic_search": False})
    client = app.test_client()

    class Api:
        raw = client

        def __call__(self, method, path, expect=200, **kw):
            r = client.open("/api/v2/" + path, method=method, **kw)
            assert r.status_code == expect, (r.status_code, r.get_data(as_text=True)[:500])
            return r.get_json() if r.is_json else r

        def upload(self, path, data, name, expect=201, /, **fields):
            import io
            return self("POST", path, expect, data={"file": (io.BytesIO(data), name), **{k: str(v) for k, v in fields.items()}}, content_type="multipart/form-data")

        run_jobs = staticmethod(jobs.run_pending)

    return Api()
