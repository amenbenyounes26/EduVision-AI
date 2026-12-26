"""Application API (`/api/v2`), used by the interface. The device API stays in backend/routes.py."""
import logging
from urllib.parse import urlsplit

from flask import Blueprint, jsonify, request

from backend.services.intake import Duplicate
from config.settings import API_TOKEN, ONLINE

app_api = Blueprint("app_api", __name__)
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
log = logging.getLogger("eduvision.api")


def guard():
    """Only this computer uses the application. Other devices need the token, or may only send captures."""
    if ONLINE:
        from backend import online
        return online.guard()
    host = urlsplit(f"//{request.host}").hostname
    origin = request.headers.get("Origin")
    if origin and urlsplit(origin).netloc != request.host:
        return jsonify(error="Requête d’un autre site refusée"), 403
    if request.path == "/api/health" or request.path.startswith("/api/capture/"):
        return None                       # the token of these routes is checked in backend/routes.py
    if API_TOKEN and request.headers.get("X-API-Token") == API_TOKEN:
        return None
    if request.remote_addr in ("127.0.0.1", "::1") and host in LOCAL_HOSTS:
        return None
    return jsonify(error="Cette adresse n’est disponible que sur l’ordinateur qui exécute EduVision"), 403


def body():
    data = request.get_json(silent=True)
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ValueError("Requête invalide")
    return data


def number(name):
    """Optional integer form or query field."""
    value = request.values.get(name)
    if value in (None, "", "null"):
        return None
    return int(value)


def upload():
    file = request.files.get("file")
    if not file or not file.filename:
        raise ValueError("Choisissez un fichier")
    return file


@app_api.errorhandler(Duplicate)
def _duplicate(exc):
    return jsonify(error=str(exc), code="duplicate"), 409


@app_api.errorhandler(ValueError)
def _invalid(exc):
    return jsonify(error=str(exc)), 400


@app_api.errorhandler(LookupError)
@app_api.errorhandler(FileNotFoundError)
def _missing(exc):
    if isinstance(exc, (KeyError, IndexError)):
        return _crash(exc)
    return jsonify(error=str(exc)), 404


@app_api.errorhandler(RuntimeError)
def _unavailable(exc):
    log.warning("%s %s: %s", request.method, request.path, exc)
    return jsonify(error=str(exc)[:600]), 503


@app_api.errorhandler(Exception)
def _crash(exc):
    from werkzeug.exceptions import HTTPException
    if isinstance(exc, HTTPException):
        return jsonify(error={404: "Cette adresse n’existe pas", 405: "Action non autorisée", 413: "Le fichier est trop volumineux"}.get(exc.code, "La requête est invalide")), exc.code
    log.exception("%s %s failed", request.method, request.path)
    return jsonify(error=f"Erreur inattendue : {type(exc).__name__}. Détails dans storage/web_server.log"), 500


from backend.api import learning, media, studio, system  # noqa: E402,F401  (register the routes)

if ONLINE:
    from backend.api import session  # noqa: E402,F401
