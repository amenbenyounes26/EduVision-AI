import os
from pathlib import Path
from PIL import Image, ImageOps, ImageEnhance, ImageFilter

import re

# Mêmes langues que AI Accountant (fra, ara, eng). Tesseract mélange des lettres arabes dans un texte latin
# quand les trois sont actives : on lit aussi sans l'arabe et on garde la lecture la plus sûre.
OCR_LANG_SETS = ("fra+eng", "fra+ara+eng")
MIN_OCR_CHARS = 40
MIN_OCR_CONFIDENCE = 75
_ARABIC = re.compile(r"[\u0600-\u06FF]")
# Tesseract déforme les formules (x0 lu "20", exposants perdus) même avec une confiance élevée.
_FORMULA = re.compile(r"\w\s?[=<>≤≥≈]\s?[\w(\-+]|[\^√∑∫∂∇→]|\w\(\w+\)\s?=")
_LETTER = re.compile(r"[A-Za-zÀ-ÿ\u0600-\u06FF]")

def _preprocess_variants(path):
    """Construit une image lisible pour OCR sans modifier le fichier original."""
    image = Image.open(path).convert("RGB")
    image = ImageOps.exif_transpose(image)
    image.thumbnail((2600, 2600))
    gray = ImageOps.grayscale(image)
    gray = ImageOps.autocontrast(gray, cutoff=1)
    gray = ImageEnhance.Contrast(gray).enhance(1.7)
    gray = ImageEnhance.Sharpness(gray).enhance(1.4)
    return gray, gray.filter(ImageFilter.UnsharpMask(radius=1.5, percent=130, threshold=3))

def tesseract_path():
    """Chemin de Tesseract : TESSERACT_CMD, puis le PATH, puis l'emplacement habituel ; None s'il est absent."""
    import shutil
    for candidate in (os.getenv("TESSERACT_CMD", ""), shutil.which("tesseract"), r"C:\Program Files\Tesseract-OCR\tesseract.exe"):
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return None


def _extract_with_tesseract(path):
    try:
        import pytesseract
    except ImportError as exc:
        raise RuntimeError("Installez pytesseract et le moteur Tesseract OCR.") from exc

    command = tesseract_path()
    if not command:
        raise RuntimeError("Tesseract n’est pas installé")
    pytesseract.pytesseract.tesseract_cmd = command

    best_text, best_conf, best_score = "", 0.0, -1.0
    variants = _preprocess_variants(path)
    for langs, image in [(lang, img) for lang in OCR_LANG_SETS for img in variants]:
        data = pytesseract.image_to_data(image, lang=langs, config="--oem 3 --psm 6",
                                         output_type=pytesseract.Output.DICT)
        words = [(w, float(c)) for w, c in zip(data["text"], data["conf"]) if w.strip() and float(c) >= 0]
        if not words:
            continue
        # Reconstitue les lignes à partir des numéros de bloc/ligne de Tesseract.
        lines, key = [], None
        for i, word in enumerate(data["text"]):
            if not word.strip() or float(data["conf"][i]) < 0:
                continue
            k = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
            if k != key:
                lines.append([])
                key = k
            lines[-1].append(word)
        text = "\n".join(" ".join(line) for line in lines)
        conf = sum(c for _, c in words) / len(words)
        score = conf * min(len("".join(text.split())), 400)   # lecture sûre ET complète
        if score > best_score:
            best_text, best_conf, best_score = text, conf, score
    return best_text, best_conf


def _mixed_scripts(text):
    """Quelques lettres arabes isolées dans un texte latin (ou l'inverse) = lecture brouillée."""
    letters = len(_LETTER.findall(text))
    if not letters:
        return False
    share = len(_ARABIC.findall(text)) / letters
    return 0.01 < share < 0.7


def ocr_is_unusable(text, confidence):
    """Comme AI Accountant (pipeline/vision.py) : trop peu de texte ou une lecture peu fiable -> modèle vision."""
    return (len("".join(text.split())) < MIN_OCR_CHARS or confidence < MIN_OCR_CONFIDENCE
            or _mixed_scripts(text))


def read_board(path):
    """(texte, moteur). Tesseract d'abord (comme AI Accountant), le modèle vision seulement si l'OCR est inutilisable.
    Lève RuntimeError quand aucun texte n'a pu être lu."""
    ocr_text, ocr_conf, ocr_error = "", 0.0, None
    try:
        ocr_text, ocr_conf = _extract_with_tesseract(path)
        if ocr_text and not ocr_is_unusable(ocr_text, ocr_conf) and not _FORMULA.search(ocr_text):
            return ocr_text, f"Tesseract, confiance de {ocr_conf:.0f} %"
    except Exception as exc:
        ocr_error = str(exc)

    try:
        from .ai_client import analyze_image
        text = (analyze_image(path) or "").strip()
        if text:
            return text, "l’IA"
        ai_error = "réponse vide"
    except Exception as exc:
        ai_error = str(exc)

    if ocr_text and len("".join(ocr_text.split())) >= 8:
        return ocr_text, f"Tesseract, confiance de {ocr_conf:.0f} % (IA indisponible : {ai_error})"
    if ocr_error:
        raise RuntimeError(f"La lecture du texte a échoué. Tesseract : {ocr_error}. IA : {ai_error}")
    raise RuntimeError(f"Aucun texte reconnu. Vérifiez la netteté, le cadrage et la lumière. (IA : {ai_error})")


def extract_text(path):
    """Version texte seule, utilisée par le traitement par séance."""
    try:
        text, engine = read_board(path)
    except RuntimeError as exc:
        return f"Aucun texte reconnu. {exc}"
    return f"[Source : {engine} — à vérifier]\n{text}"
