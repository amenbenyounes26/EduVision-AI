"""Traitement fiable des médias d'une séance EduVision."""
import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

from backend.database import session_data, save_lesson
from config.settings import DATA_DIR as ROOT
from artificial_intelligence.image_analysis import extract_text
from artificial_intelligence.speech_to_text import transcribe_audio
from artificial_intelligence.lesson_analysis import structure_lesson
from pdf.pdf_generator import generate_pdf


def _resolve_media_path(media, sid):
    raw = str(media.get("path") or "").strip()
    if not raw:
        raise FileNotFoundError("chemin du média absent dans la base de données")
    candidate = Path(raw).expanduser()
    possibilities = [candidate] if candidate.is_absolute() else [ROOT / candidate]
    if not candidate.is_absolute():
        kind = media.get("kind")
        folder = {"image": "images", "audio": "audio", "video": "videos"}.get(kind)
        if folder:
            possibilities.append(ROOT / "storage" / folder / str(sid) / candidate.name)
            possibilities.append(ROOT / "storage" / folder / str(sid) / Path(raw.replace("\\", "/")).name)
    for path in possibilities:
        try:
            resolved = path.resolve()
            if resolved.is_file() and resolved.stat().st_size > 0:
                return resolved
        except OSError:
            continue
    raise FileNotFoundError(f"fichier absent ou vide (chemin enregistré : {raw})")


def _extract_video_audio(video_path):
    """Extrait temporairement la piste audio d'une vidéo si FFmpeg est disponible."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg n'est pas installé : impossible d'extraire l'audio de cette vidéo.")
    temporary = tempfile.NamedTemporaryFile(prefix="eduvision_", suffix=".wav", delete=False)
    temporary.close()
    target = Path(temporary.name)
    command = [
        ffmpeg, "-nostdin", "-y", "-i", str(video_path),
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(target)
    ]
    result = subprocess.run(command, capture_output=True, text=True, timeout=600)
    if result.returncode != 0 or not target.exists() or target.stat().st_size <= 44:
        target.unlink(missing_ok=True)
        reason = (result.stderr or "aucune piste audio exploitable")[-1200:]
        raise RuntimeError(f"Extraction audio de la vidéo impossible : {reason}")
    return target


def process(sid):
    data = session_data(sid)
    if not data:
        raise ValueError("Séance inconnue dans la base de données.")

    media_items = data.get("media") or []
    if not media_items:
        raise RuntimeError("Cette séance ne contient aucun média. Importez une image, un audio ou une vidéo puis réessayez.")

    board_parts, transcript_parts, errors = [], [], []
    successful_sources = []

    for media in media_items:
        kind = str(media.get("kind") or "").lower()
        name = str(media.get("original_name") or Path(str(media.get("path") or "média")).name)
        temporary_audio = None
        try:
            path = _resolve_media_path(media, sid)
            if kind == "image":
                extracted = (extract_text(path) or "").strip()
                if extracted and not extracted.startswith(("Extraction OCR impossible.", "Aucun texte reconnu")):
                    board_parts.append(f"[Image : {name}]\n{extracted}")
                    successful_sources.append(name)
                else:
                    errors.append(f"{name} : aucun texte exploitable extrait de l'image. Vérifiez le cadrage et l'installation de Tesseract/IA (Groq).")
            elif kind == "audio":
                extracted = (transcribe_audio(path) or "").strip()
                if extracted and "Aucune parole détectée" not in extracted:
                    transcript_parts.append(f"[Audio : {name}]\n{extracted}")
                    successful_sources.append(name)
                else:
                    errors.append(f"{name} : aucune parole détectée dans l'enregistrement.")
            elif kind == "video":
                temporary_audio = _extract_video_audio(path)
                extracted = (transcribe_audio(temporary_audio) or "").strip()
                if extracted and "Aucune parole détectée" not in extracted:
                    transcript_parts.append(f"[Vidéo : {name}]\n{extracted}")
                    successful_sources.append(name)
                else:
                    errors.append(f"{name} : aucune parole détectée dans la piste audio.")
            else:
                errors.append(f"{name} : type de média non pris en charge ({kind or 'inconnu'}).")
        except Exception as exc:
            errors.append(f"{name} : {type(exc).__name__} — {exc}")
        finally:
            if temporary_audio is not None:
                temporary_audio.unlink(missing_ok=True)

    board = "\n\n".join(board_parts).strip()
    transcript = "\n\n".join(transcript_parts).strip()

    if not board and not transcript:
        diagnostic = "\n".join(f"• {message}" for message in errors) or "• Aucun texte n'a été extrait."
        raise RuntimeError(
            "Aucun contenu pédagogique n'a pu être extrait. "
            "Les fichiers originaux sont conservés. Détails du diagnostic :\n" + diagnostic
        )

    if errors:
        transcript += ("\n\n" if transcript else "") + "FICHIERS NON TRAITÉS / À VÉRIFIER :\n" + "\n".join(errors)

    lesson = structure_lesson(board, transcript)
    if not lesson or not str(lesson).strip():
        raise RuntimeError("Les médias ont été lus, mais la génération du cours a renvoyé un résultat vide. Vérifiez la configuration IA (GROQ_API_KEY).")

    pdf = generate_pdf(sid, board, transcript, lesson)
    if not pdf or not Path(pdf).is_file() or Path(pdf).stat().st_size == 0:
        raise RuntimeError("Le cours a été structuré, mais le fichier PDF n'a pas été créé correctement.")

    save_lesson(sid, board, transcript, lesson, pdf)
    print("Sources traitées :", ", ".join(successful_sources))
    print("PDF créé :", pdf)
    return pdf


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--session-id", required=True)
    process(parser.parse_args().session_id)
