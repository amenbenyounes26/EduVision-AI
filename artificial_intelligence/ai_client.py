"""Appels IA (texte et vision) via l'API Groq.

Même configuration que le projet AI Accountant (RAG/api/app/llm/model.py) :
- texte : openai/gpt-oss-120b, puis gpt-oss-20b et qwen quand la limite journalière d'un modèle est atteinte ;
- vision : qwen/qwen3.8-27b (seul modèle Groq de ce compte qui lit les images), 1000 jetons de sortie max ;
- la limite par minute de l'offre gratuite (8 000 jetons/min) est attendue puis réessayée au lieu d'échouer.
"""
import base64
import io
import json
import random
import re
import time

import requests

from backend import online
from backend.services import store

CHAT_FALLBACKS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]
CHAT_MAX_TOKENS = 3000
VISION_MAX_TOKENS = 1000      # l'offre gratuite autorise ~1000 jetons de sortie/min pour qwen
VISION_MAX_SIDE = 1600
RATE_LIMIT_RETRIES = 5

_RETRY_IN_RE = re.compile(r"try again in ([\d.]+)(ms|s)")
_WAIT_RE = re.compile(r"try again in ((?:[\d.]+(?:h|ms|m|s))+)")
_UNIT = {"h": 3600, "m": 60, "s": 1, "ms": 0.001}
_exhausted = {}  # modèle -> instant où sa limite journalière se libère


class GroqError(RuntimeError):
    def __init__(self, status, message):
        known = {401: "La clé d’IA est refusée. Vérifiez-la dans les paramètres.", 403: "Le fournisseur d’IA a refusé l’accès.",
                 413: "Le contenu est trop long pour l’IA.", 429: "La limite du fournisseur d’IA est atteinte. Réessayez plus tard."}
        super().__init__(known.get(status, "Le fournisseur d’IA a renvoyé une erreur.") + f" (HTTP {status}) {'' if status in known else message[:300]}".rstrip())
        self.status = status
        self.message = message


def _daily_limit(message):
    return "per day" in message or "(TPD)" in message or "(RPD)" in message


def _daily_wait(message):
    m = _WAIT_RE.search(message)
    if not m:
        return 600.0
    return sum(float(n) * _UNIT[u] for n, u in re.findall(r"([\d.]+)(h|ms|m|s)", m.group(1)))


def _request(path, timeout, **kwargs):
    key = store.api_key()
    if not key:
        raise RuntimeError("Aucune clé d’IA configurée. Ajoutez-la dans Paramètres, Fournisseur d’IA.")
    url = store.get("ai.base_url").rstrip("/") + path
    method = "GET" if path == "/models" else "POST"
    online.count_ai()
    with online.unlocked():
        response = requests.request(method, url, headers={"Authorization": f"Bearer {key}"}, timeout=timeout, **kwargs)
    if not response.ok:
        try:
            message = response.json().get("error", {}).get("message", response.text)
        except ValueError:
            message = response.text
        raise GroqError(response.status_code, re.sub(r"organization `?org_\w+`?", "ce compte", str(message)))
    return response


def list_models():
    """Models this key can use. Also serves as the connection test."""
    return sorted(m["id"] for m in _request("/models", 20).json().get("data", []))


def _post(payload, timeout):
    response = _request("/chat/completions", timeout, json=payload)
    text = response.json()["choices"][0]["message"].get("content") or ""
    # Certains modèles (qwen) peuvent inclure leur raisonnement : on ne garde que la réponse.
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def _create(models, messages, max_tokens, timeout=180, send=None, **extra):
    send = send or _post
    now = time.time()
    models = [m for m in models if _exhausted.get(m, 0) <= now] + [m for m in models if _exhausted.get(m, 0) > now]
    attempt = 0
    while True:
        payload = {"model": models[0], "messages": messages, "temperature": store.get("ai.temperature"), "max_completion_tokens": max_tokens, **extra}
        if "gpt-oss" in models[0]:
            payload["reasoning_effort"] = "low"
        try:
            result = send(payload, timeout)
            _exhausted.pop(models[0], None)
            return result
        except GroqError as exc:
            if exc.status == 429 and _daily_limit(exc.message) and len(models) > 1:
                _exhausted[models[0]] = time.time() + _daily_wait(exc.message)
                models = models[1:]
                continue
            attempt += 1
            if exc.status != 429 or attempt > RATE_LIMIT_RETRIES:
                raise
            m = _RETRY_IN_RE.search(exc.message)
            wait = float(m.group(1)) / (1000 if m.group(2) == "ms" else 1) if m else 0
            with online.unlocked():
                time.sleep(max(wait, 2.0 * (attempt + 1)) * random.uniform(1.0, 2.0))


def _image_data_url(path):
    """Image réduite à 1600 px en PNG (comme AI Accountant), sans modifier le fichier original."""
    from PIL import Image, ImageOps

    with Image.open(path) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((VISION_MAX_SIDE, VISION_MAX_SIDE))
        buffer = io.BytesIO()
        image.save(buffer, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _chat_chain():
    model = store.get("ai.model")
    if "groq.com" not in store.get("ai.base_url"):
        return [model]   # the fallback models only exist at Groq
    return [model] + [m for m in CHAT_FALLBACKS if m != model]


def ask_ai(prompt, max_tokens=CHAT_MAX_TOKENS):
    return _create(_chat_chain(), [{"role": "user", "content": prompt}], max_tokens)


def ask_json(prompt, max_tokens=CHAT_MAX_TOKENS):
    """Asks for JSON and decodes it, tolerating a Markdown fence or text around it."""
    raw = ask_ai(prompt, max_tokens)
    return parse_json(raw)


def parse_json(raw):
    match = re.search(r"[\[{].*[\]}]", raw or "", re.DOTALL)
    if not match:
        raise ValueError("L’IA n’a pas renvoyé de données structurées")
    return json.loads(match.group(0))


def stream_chat(messages, max_tokens=CHAT_MAX_TOKENS):
    """Yields the answer piece by piece. Rate limits are handled before the first piece arrives."""
    def send(payload, timeout):
        return _request("/chat/completions", timeout, json={**payload, "stream": True}, stream=True)

    response = _create(_chat_chain(), messages, max_tokens, send=send)
    response.encoding = "utf-8"
    thinking = False
    with response:
        for line in response.iter_lines(decode_unicode=True):
            if not line or not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                return
            event = json.loads(data)
            if event.get("error"):
                raise GroqError(500, event["error"].get("message", "flux interrompu"))
            piece = ((event.get("choices") or [{}])[0].get("delta") or {}).get("content") or ""
            # Some models (qwen) stream their reasoning first: it is not part of the answer.
            if "<think>" in piece:
                thinking = True
            if thinking:
                if "</think>" in piece:
                    thinking, piece = False, piece.split("</think>", 1)[1]
                else:
                    continue
            if piece:
                yield piece


def ask_vision(prompt, image_path):
    content = [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": _image_data_url(image_path)}}]
    # frequency_penalty : sans elle le modèle peut boucler sur des lignes vides (constaté dans AI Accountant).
    return _create([store.get("ai.vision_model")], [{"role": "user", "content": content}], VISION_MAX_TOKENS, frequency_penalty=0.3)


def transcribe_cloud(path):
    """Speech to text at the provider: returns (language, [{start, end, text}])."""
    with open(path, "rb") as stream:
        data = _request("/audio/transcriptions", 600, files={"file": (path.name, stream)},
                        data={"model": store.get("speech.cloud_model"), "response_format": "verbose_json"}).json()
    return data.get("language"), [{"start": round(x["start"], 1), "end": round(x["end"], 1), "text": x["text"].strip()}
                                  for x in data.get("segments", []) if x.get("text", "").strip()]


def analyze_image(path):
    return ask_vision(
        "Transcris fidèlement le texte du tableau. Préserve les formules et signale les passages illisibles. "
        "Réponds uniquement avec la transcription.",
        path,
    )


def fit_text(text, head=6000, tail=3000):
    """Coupe le milieu d'un texte trop long (limite gratuite Groq : 8 000 jetons par requête et par minute)."""
    text = text or ""
    if len(text) <= head + tail:
        return text
    return text[:head] + "\n\n[... partie centrale omise (limite de taille Groq) ...]\n\n" + text[-tail:]
