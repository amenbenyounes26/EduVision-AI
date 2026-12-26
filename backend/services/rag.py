"""Retrieval over the student's own material: full text (BM25) and local multilingual embeddings, merged by rank."""
import hashlib
import logging
import re
import threading
import time
from pathlib import Path

import numpy as np
import requests

from backend.database import db
from backend.services import jobs, store

log = logging.getLogger("eduvision.rag")
CHUNK, OVERLAP = 900, 150
EMBED_URL = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/"
EMBED_FILES = {       # file -> SHA-256
    "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
    "onnx/model_quantized.onnx": "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
}
EMBED_DIR = Path.home() / ".cache" / "eduvision" / "multilingual-e5-small"
_model = None
_model_lock = threading.Lock()


def split(text):
    """Paragraph-aware pieces of about 900 characters with a small overlap."""
    pieces, current = [], ""
    for block in re.split(r"\n\s*\n|(?<=[.!?])\s+(?=[A-ZÀ-Ý0-9])", re.sub(r"[ \t]+", " ", text or "")):
        block = block.strip()
        while len(block) > CHUNK:
            cut = block.rfind(" ", CHUNK // 2, CHUNK)
            cut = cut if cut > 0 else CHUNK
            pieces.append((current + " " + block[:cut]).strip())
            current, block = "", block[cut:].strip()
        if len(current) + len(block) > CHUNK and current:
            pieces.append(current)
            tail = current[-OVERLAP:]
            current = tail[tail.find(" ") + 1:]
        current = (current + "\n" + block).strip()
    return pieces + [current] if current else pieces


def remove(source_type, source_id):
    with db() as c:
        _remove(c, source_type, source_id)


def _remove(c, source_type, source_id):
    for row in c.execute("SELECT id FROM chunks WHERE source_type=? AND source_id=?", (source_type, source_id)).fetchall():
        c.execute("DELETE FROM chunks_fts WHERE rowid=?", (row["id"],))
    c.execute("DELETE FROM chunks WHERE source_type=? AND source_id=?", (source_type, source_id))


def index(source_type, source_id, title, subject_id, parts):
    """parts: [(location, text)], for example ("Page 3", "...")."""
    with db() as c:
        _remove(c, source_type, source_id)
        for location, text in parts:
            for piece in split(text):
                rid = c.execute("INSERT INTO chunks(source_type,source_id,subject_id,title,location,text) VALUES (?,?,?,?,?,?)",
                                (source_type, source_id, subject_id, title, location, piece)).lastrowid
                c.execute("INSERT INTO chunks_fts(rowid,text,title) VALUES (?,?,?)", (rid, piece, title))
    if store.get("ai.semantic_search"):
        jobs.enqueue("embed")


def set_subject(source_type, source_id, subject_id):
    with db() as c:
        c.execute("UPDATE chunks SET subject_id=? WHERE source_type=? AND source_id=?", (subject_id, source_type, source_id))


def _model_file(name):
    """Local path of a model file. The download continues where it stopped, even after the application was closed."""
    target = EMBED_DIR / Path(name).name
    if target.exists():
        return str(target)
    EMBED_DIR.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    for attempt in range(8):
        done = part.stat().st_size if part.exists() else 0
        try:
            with requests.get(EMBED_URL + name, headers={"Range": f"bytes={done}-"} if done else {}, stream=True, timeout=30) as r:
                if r.status_code != 416:                  # 416: every byte is already here
                    r.raise_for_status()
                    with open(part, "ab" if r.status_code == 206 else "wb") as out:
                        for block in r.iter_content(1 << 16):
                            out.write(block)
            break
        except requests.RequestException as exc:
            log.warning("Search model download interrupted (%s), attempt %s", exc, attempt + 1)
            time.sleep(min(60, 2 ** attempt))
    else:
        raise RuntimeError("Le modèle de recherche n’a pas pu être téléchargé. Le téléchargement reprendra au prochain démarrage.")
    with open(part, "rb") as f:
        correct = hashlib.file_digest(f, "sha256").hexdigest() == EMBED_FILES[name]
    if not correct:
        part.unlink()
        raise RuntimeError("Le modèle de recherche téléchargé est endommagé. Il sera téléchargé à nouveau au prochain démarrage.")
    part.replace(target)
    return str(target)


def _embedder():
    global _model
    with _model_lock:
        if _model is None:
            import onnxruntime
            from tokenizers import Tokenizer
            tokenizer = Tokenizer.from_file(_model_file("tokenizer.json"))
            tokenizer.enable_truncation(512)
            tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
            session = onnxruntime.InferenceSession(_model_file("onnx/model_quantized.onnx"), providers=["CPUExecutionProvider"])
            _model = tokenizer, session, {i.name for i in session.get_inputs()}
    return _model


def embed(texts):
    tokenizer, session, names = _embedder()
    batch = tokenizer.encode_batch(texts)
    ids = np.array([b.ids for b in batch], np.int64)
    mask = np.array([b.attention_mask for b in batch], np.int64)
    feed = {"input_ids": ids, "attention_mask": mask}
    if "token_type_ids" in names:
        feed["token_type_ids"] = np.zeros_like(ids)
    hidden = session.run(None, feed)[0]
    pooled = (hidden * mask[..., None]).sum(1) / mask.sum(1, keepdims=True)
    return (pooled / np.linalg.norm(pooled, axis=1, keepdims=True)).astype(np.float32)


@jobs.handler("embed", lane="index")
def _embed_missing(_target=None):
    if not store.get("ai.semantic_search"):
        return
    with db() as c:
        if not c.execute("SELECT 1 FROM chunks LIMIT 1").fetchone():
            return
    _embedder()       # questions need the model too, even when every passage is already done
    while True:
        with db() as c:
            rows = c.execute("SELECT id,text FROM chunks WHERE embedding IS NULL LIMIT 16").fetchall()
        if not rows:
            return
        vectors = embed(["passage: " + r["text"] for r in rows])
        with db() as c:
            c.executemany("UPDATE chunks SET embedding=? WHERE id=?", [(v.tobytes(), r["id"]) for v, r in zip(vectors, rows)])


def _match(query):
    words = list(dict.fromkeys(w for w in re.findall(r"\w{2,}", query.lower()) if len(w) > 2 or w.isdigit()))[:40]
    return " OR ".join(f'"{w}"' for w in words)


def _full_text(query, subject_id, limit):
    match = _match(query)
    if not match:
        return []
    with db() as c:
        return [r["id"] for r in c.execute("""SELECT c.id FROM chunks_fts f JOIN chunks c ON c.id=f.rowid
            WHERE chunks_fts MATCH ? AND (? IS NULL OR c.subject_id=?) ORDER BY bm25(chunks_fts,1.0,2.0) LIMIT ?""",
            (match, subject_id, subject_id, limit))]


def _semantic(query, subject_id, limit):
    if not store.get("ai.semantic_search") or _model is None:
        return []   # the model is loaded by the background job, never while a question waits
    with db() as c:
        rows = c.execute("SELECT id,embedding FROM chunks WHERE embedding IS NOT NULL AND (? IS NULL OR subject_id=?)", (subject_id, subject_id)).fetchall()
    if not rows:
        return []
    matrix = np.frombuffer(b"".join(r["embedding"] for r in rows), np.float32).reshape(len(rows), -1)
    scores = matrix @ embed(["query: " + query])[0]
    return [rows[i]["id"] for i in np.argsort(-scores)[:limit] if scores[i] > 0.78]


def search(query, subject_id=None, limit=6, only=None):
    """Best passages. `only` = (source_type, source_id) restricts the search to attached items."""
    ranks = {}
    try:
        semantic = _semantic(query, subject_id, 30)
    except Exception as exc:
        log.warning("Semantic search unavailable, full text only: %s", exc)
        semantic = []
    for ids in (_full_text(query, subject_id, 30), semantic):
        for rank, cid in enumerate(ids):
            ranks[cid] = ranks.get(cid, 0) + 1 / (60 + rank)
    best = sorted(ranks, key=ranks.get, reverse=True)
    with db() as c:
        rows = {r["id"]: dict(r) for r in c.execute(
            f"SELECT id,source_type,source_id,subject_id,title,location,text FROM chunks WHERE id IN ({','.join('?' * len(best))})", best)}
        if only:
            allowed = set(only)
            best = [i for i in best if (rows[i]["source_type"], rows[i]["source_id"]) in allowed]
            for kind, sid in only:   # attached items are always represented, even by a vague question
                if not any((rows[i]["source_type"], rows[i]["source_id"]) == (kind, sid) for i in best):
                    for r in c.execute("SELECT id,source_type,source_id,subject_id,title,location,text FROM chunks WHERE source_type=? AND source_id=? ORDER BY id LIMIT 4", (kind, sid)):
                        rows[r["id"]] = dict(r)
                        best.append(r["id"])
    return [rows[i] for i in best[:limit]]


def subject_votes(text):
    """How many of the closest passages belong to each course."""
    votes = {}
    ids = _full_text(text, None, 12)
    with db() as c:
        for i in ids:
            sid = c.execute("SELECT subject_id FROM chunks WHERE id=?", (i,)).fetchone()["subject_id"]
            if sid:
                votes[sid] = votes.get(sid, 0) + 1
    return votes


def status():
    with db() as c:
        total, embedded = c.execute("SELECT COUNT(*), COUNT(embedding) FROM chunks").fetchone()
        failed = c.execute("SELECT error FROM jobs WHERE kind='embed' ORDER BY id DESC LIMIT 1").fetchone()
    return {"passages": total, "embedded": embedded, "model_loaded": _model is not None, "error": failed["error"] if failed else None}
