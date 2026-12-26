"""The search model download must continue after an interruption."""
import hashlib

import pytest

from backend.services import rag


@pytest.fixture
def source(monkeypatch, tmp_path):
    data, asked = bytes(range(256)) * 1000, []

    class Reply:
        def __init__(self, start, cut):
            self.status_code, self.body, self.cut = 206 if start else 200, data[start:], cut
        def __enter__(self): return self
        def __exit__(self, *_): return False
        def raise_for_status(self): pass
        def iter_content(self, _size):
            yield self.body[:100_000]
            if self.cut:
                raise rag.requests.ConnectionError("cut")
            yield self.body[100_000:]

    def get(_url, headers, **_):
        start = int(headers["Range"][6:-1]) if headers else 0
        asked.append(start)
        return Reply(start, cut=len(asked) == 1)

    monkeypatch.setattr(rag.requests, "get", get)
    monkeypatch.setattr(rag.time, "sleep", lambda _s: None)
    monkeypatch.setattr(rag, "EMBED_DIR", tmp_path)
    monkeypatch.setitem(rag.EMBED_FILES, "tokenizer.json", hashlib.sha256(data).hexdigest())
    return data, asked


def test_resumes_after_an_interruption(source):
    data, asked = source
    assert open(rag._model_file("tokenizer.json"), "rb").read() == data
    assert asked == [0, 100_000]


def test_damaged_file_is_refused(source, monkeypatch):
    monkeypatch.setitem(rag.EMBED_FILES, "tokenizer.json", "0" * 64)
    with pytest.raises(RuntimeError, match="endommagé"):
        rag._model_file("tokenizer.json")
    assert not list(rag.EMBED_DIR.iterdir())


@pytest.mark.parametrize("enabled, passages, expected", [(True, 1, 1), (True, 0, 0), (False, 1, 0)])
def test_model_is_loaded_after_a_restart(monkeypatch, enabled, passages, expected):
    """Nothing left to embed: the model must still load, or questions would use keywords only."""
    import sqlite3
    from contextlib import nullcontext
    con = sqlite3.connect(":memory:")
    con.execute("CREATE TABLE chunks(id INTEGER, text TEXT, embedding BLOB)")
    con.executemany("INSERT INTO chunks VALUES(1,'done',x'00')", [()] * passages)
    loads = []
    monkeypatch.setattr(rag, "db", lambda: nullcontext(con))
    monkeypatch.setattr(rag.store, "get", lambda _key: enabled)
    monkeypatch.setattr(rag, "_embedder", lambda: loads.append(1))
    rag._embed_missing()
    assert len(loads) == expected
