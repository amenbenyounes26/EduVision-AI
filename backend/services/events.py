"""Live events for the interface (server-sent events)."""
import itertools
import json
import queue
import threading

_lock = threading.Lock()
_clients = {}          # client id -> ((camera allowed, order of connection), queue)
_order = itertools.count()
on_gone = None         # called with the client id when a window closes


def publish(kind, target=None, /, **data):
    message = json.dumps({"type": kind, **data}, ensure_ascii=False)
    with _lock:
        for cid, (_, q) in _clients.items():
            if target is None or cid == target:
                try:
                    q.put_nowait(message)
                except queue.Full:
                    pass   # a stalled window reloads its data when it reconnects


def connected(client_id):
    with _lock:
        return client_id in _clients


def capture_host():
    """The only window asked to drive the camera: one that may use it without asking the user, then the most recent."""
    with _lock:
        return max(_clients, key=lambda cid: _clients[cid][0]) if _clients else None


def stream(client_id, camera_allowed=False):
    q = queue.Queue(maxsize=500)
    with _lock:
        _clients[client_id] = ((bool(camera_allowed), next(_order)), q)
    try:
        yield "retry: 2000\n\n"
        while True:
            try:
                yield f"data: {q.get(timeout=15)}\n\n"
            except queue.Empty:
                yield ": keep-alive\n\n"
    finally:
        with _lock:
            if client_id in _clients and _clients[client_id][1] is q:
                del _clients[client_id]
        if on_gone:
            on_gone(client_id)
