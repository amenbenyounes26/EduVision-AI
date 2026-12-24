"""Transcription audio Faster-Whisper avec diagnostics explicites."""
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from backend.services import store


@lru_cache(maxsize=2)
def _load_model(model_size):
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError(
            "Faster-Whisper n'est pas installé. Dans l'environnement virtuel, exécutez : "
            "pip install faster-whisper"
        ) from exc
    try:
        return WhisperModel(model_size, device="cpu", compute_type="int8")
    except Exception as exc:
        raise RuntimeError(
            f"Impossible de charger le modèle Whisper « {model_size} ». "
            "Vérifiez la connexion au premier téléchargement du modèle, l'espace disque et la mémoire. "
            f"Détail : {exc}"
        ) from exc


def _decode_with_ffmpeg(audio_path):
    """Décode en 16 kHz mono float32 avec FFmpeg. Évite l'ouverture des fichiers par PyAV :
    faster-whisper 1.2 lui passe une option (metadata_errors) que PyAV >= 15 ne connaît plus."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    import numpy as np
    result = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", "-i", str(audio_path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        capture_output=True, timeout=900,
    )
    if result.returncode != 0:
        raise RuntimeError("FFmpeg : " + result.stderr.decode("utf-8", "replace")[-500:])
    return np.frombuffer(result.stdout, np.int16).astype(np.float32) / 32768.0


def transcribe_segments(path, model_size=None, progress=None):
    """Returns (language, [{start, end, text}]) with the local model. `progress` receives 0..1."""
    audio_path = Path(path)
    if not audio_path.is_file():
        raise FileNotFoundError(f"Fichier audio introuvable : {audio_path}")
    if audio_path.stat().st_size <= 0:
        raise RuntimeError("Le fichier audio est vide.")
    model = _load_model(model_size or store.get("speech.local_model"))
    try:
        audio = _decode_with_ffmpeg(audio_path)
        segments, info = model.transcribe(
            audio if audio is not None else str(audio_path),
            vad_filter=True,
            beam_size=5,
            condition_on_previous_text=False,
        )
        result = []
        for segment in segments:
            text = (segment.text or "").strip()
            if text:
                result.append({"start": round(segment.start, 1), "end": round(segment.end, 1), "text": text})
            if progress and info.duration:
                progress(min(segment.end / info.duration, 1))
    except Exception as exc:
        raise RuntimeError(
            f"Whisper n'a pas pu décoder « {audio_path.name} ». "
            "Vérifiez que le fichier audio est lisible et que FFmpeg/PyAV fonctionne. "
            f"Détail : {exc}"
        ) from exc
    return getattr(info, "language", None), result


def transcribe_audio(path, model_size=None):
    language, segments = transcribe_segments(path, model_size)
    if not segments:
        return ""
    lines = [f"[{x['start']:.1f}s–{x['end']:.1f}s] {x['text']}" for x in segments]
    return f"[Langue détectée : {language or 'inconnue'}]\n" + "\n".join(lines)
