from .ai_client import ask_ai, fit_text

def structure_lesson(board_text, transcript):
    prompt = f"""
Tu es EduVision AI, assistant de structuration de cours. Tu dois produire un document
pédagogique fidèle aux deux sources fournies, et non un cours encyclopédique.

RÈGLES STRICTES DE FIABILITÉ :
- N'ajoute aucun fait, définition, exemple, formule, valeur ou étape qui ne figure pas dans les sources.
- Si une explication pédagogique manque, écris : [Information non présente dans les sources].
- Si deux sources se contredisent, conserve les deux versions et signale [Contradiction à vérifier].
- Ne complète jamais une formule illisible par supposition. Écris [Formule illisible à vérifier].
- Distingue explicitement ce qui vient du tableau et ce qui vient de l'explication orale.
- Corrige uniquement les erreurs de langue évidentes sans changer le sens.
- Ne présente pas une hypothèse comme un fait.
- Termine par une section « Éléments à vérifier » listant les passages ambigus ou manquants.
- Réponds dans la langue dominante des sources (français, anglais ou arabe). Si les sources sont multilingues, conserve les termes techniques d'origine.

FORMAT :
# Titre du cours (si identifiable)
## Objectifs / notions abordées (uniquement si présents)
## Contenu du tableau
## Explications de l'enseignant
## Cours organisé
## Résumé fidèle
## Éléments à vérifier

SOURCE A — TEXTE EXTRAIT DU TABLEAU :
{fit_text(board_text, 4000, 1500) or "[Aucun contenu de tableau reçu]"}

SOURCE B — TRANSCRIPTION AUDIO :
{fit_text(transcript, 4000, 1500) or "[Aucun enregistrement audio reçu]"}

Génère le document en respectant strictement ces règles. Ne prétends pas avoir entendu ou vu une information absente des sources.
"""
    try:
        result = ask_ai(prompt)
        if result and result.strip():
            return result
        reason = "réponse vide de l IA"
    except Exception as exc:
        reason = str(exc)
    return local_lesson(board_text, transcript, reason)


def local_lesson(board_text, transcript, reason=""):
    """Support de secours sans IA : reprend uniquement le texte extrait, sans rien inventer."""
    lines = [
        "# Support de cours (mode local, sans IA)",
        "## Contenu du tableau",
        board_text.strip() if board_text and board_text.strip() else "[Aucun contenu de tableau reçu]",
        "## Explications de l'enseignant",
        transcript.strip() if transcript and transcript.strip() else "[Aucun enregistrement audio reçu]",
        "## Éléments à vérifier",
        "- Ce support n'a pas été structuré par l'IA : le texte est reproduit tel qu'il a été extrait.",
    ]
    if reason:
        lines.append(f"- IA indisponible : {reason}")
    return "\n\n".join(lines)
