from .ai_client import ask_ai
def summarize_lesson(text):
    return ask_ai('Résume ce cours en français sans ajouter de faits absents du texte:\n' + text)
