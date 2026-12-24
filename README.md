# EduVision AI

Salle de classe connectée : un ESP32 commande la capture du tableau et l'enregistrement du cours, puis l'application transforme le tout en cours lisibles et consultables.

**Projet IoT ESP32 réalisé par Amenallah Benyounes et Montassar Dahmen.**

| | |
| --- | --- |
| Démonstration en ligne (lecture seule) | https://eduvision-ai-delta.vercel.app |
| Simulation Wokwi | https://wokwi.com/projects/483750437542796289 |
| Schéma de câblage | [docs/schemas/cablage.png](docs/schemas/cablage.png) |
| Architecture du système | [docs/schemas/architecture.png](docs/schemas/architecture.png) |

![Page d'accueil de l'application](docs/images/accueil.jpg)

## Fonctionnement

1. On appuie sur un bouton de l'ESP32. La carte publie un message MQTT.
2. L'application le reçoit et déclenche la caméra. La LED bleue reste allumée pendant l'enregistrement.
3. L'application lit le texte du tableau, transcrit l'enregistrement, range le tout dans le bon cours et crée un PDF.
4. L'étudiant relit, cherche et pose des questions à l'assistant, qui cite ses sources.

Wokwi ne simule pas de capteur d'image : l'ESP32 décide **quand** filmer, et la webcam de l'ordinateur fournit l'image et le son.

| Tableau et texte reconnu | Salle de classe 3D |
| --- | --- |
| ![Capture du tableau](docs/images/capture.jpg) | ![Studio 3D](docs/images/studio-3d.jpg) |

## Voir le projet sans rien installer

- **Démonstration en ligne** : ouvrir https://eduvision-ai-delta.vercel.app. Elle contient des données d'exemple et ne permet ni d'enregistrer ni de modifier.
- **Simulation** : ouvrir le [projet Wokwi](https://wokwi.com/projects/483750437542796289), appuyer sur le bouton vert de lecture et attendre `MQTT... connected, ready`. La démonstration affiche alors « Device online » dans Settings, IoT and Wokwi.

## Lancer l'application complète (Windows 10 ou 11)

### Installation, une seule fois

1. Installer [Python 3.12 ou 3.13](https://www.python.org/downloads/) en cochant **Add Python to PATH**.
2. Télécharger le projet : bouton **Code**, **Download ZIP**, puis extraire le dossier.
3. Double-cliquer sur `INSTALLER.bat` et attendre « Installation complete ».
4. Facultatif : [FFmpeg](https://ffmpeg.org) pour les vidéos et [Tesseract](https://github.com/UB-Mannheim/tesseract/wiki) pour lire du texte sans internet.
5. Facultatif : pour l'assistant, les résumés et la lecture des formules, créer une clé gratuite sur https://console.groq.com/keys et la coller dans **Settings, AI**.

### Utilisation

1. Double-cliquer sur `LANCER_EDUVISION.bat`. L'application s'ouvre dans le navigateur à l'adresse http://127.0.0.1:5000.
2. Ouvrir **Smart Capture**, cliquer sur **Turn on the camera** et autoriser la caméra.
3. Ouvrir la [simulation Wokwi](https://wokwi.com/projects/483750437542796289), la lancer et garder les deux fenêtres visibles.
4. Appuyer sur les boutons :

| Dans Wokwi | Dans l'application |
| --- | --- |
| Bouton noir sur la caméra, ou bouton vert | Démarre ou arrête l'enregistrement (LED bleue) |
| Bouton rouge | Prend une photo du tableau (LED rouge) |

Pour arrêter : bouton de profil en haut à droite, **Stop EduVision AI**.

La simulation est plus lente que le temps réel : une commande peut prendre quelques secondes. En cas de problème, voir [hardware/wokwi/README.md](hardware/wokwi/README.md).

> Le broker MQTT est public et toutes les copies du projet utilisent le même topic. Si plusieurs personnes ouvrent l'application en même temps, les boutons agissent chez chacune. Pour s'isoler, choisir un autre topic dans `sketch.ino` et dans **Settings, IoT and Wokwi**.

## Schémas

### Câblage

![Schéma de câblage](docs/schemas/cablage.png)

![Montage dans Wokwi](docs/images/wokwi.jpg)

| Composant | Broches de l'ESP32 |
| --- | --- |
| Bouton caméra (noir) et bouton vert | GPIO 4 |
| Bouton rouge | GPIO 16 |
| LED bleue, résistance 220 Ω | GPIO 2 |
| LED rouge, résistance 220 Ω | GPIO 17 |
| Microphone INMP441 | SCK 14, WS 15, SD 32 |
| Caméra OV2640 | SIOC 27, SIOD 26, XCLK 0, PCLK 13, VSYNC 34, HREF 35, D0 à D7 : 5, 18, 19, 21, 22, 23, 25, 33 |

### Architecture

![Architecture du système](docs/schemas/architecture.png)

| Topic MQTT | Sens | Contenu |
| --- | --- | --- |
| `<topic>/event` | carte vers application | appui sur un bouton |
| `<topic>/state` | carte vers application | `idle`, `recording` ou `offline` |
| `<topic>/cmd` | application vers carte | `start`, `stop` ou `ping` |

## Organisation du code

| Dossier | Contenu |
| --- | --- |
| `hardware/wokwi/` | code de l'ESP32 simulé (`sketch.ino`), montage (`diagram.json`), composants caméra et microphone |
| `hardware/esp32_cam/`, `hardware/esp32_audio/` | bases de code pour de vraies cartes |
| `backend/` | serveur Flask : API, liaison MQTT, base SQLite, traitements |
| `artificial_intelligence/` | détection du tableau, lecture du texte, transcription, résumés |
| `pdf/` | création des PDF |
| `frontend/` | interface web (Preact, Three.js) |
| `desktop/` | ancienne interface de bureau |
| `simulators/` | envoi de captures d'essai sans carte |
| `samples/` | image de tableau et 52 modèles 3D |
| `scripts/` | lancement, import des modèles, création des schémas et des données d'exemple |
| `tests/` | tests automatiques |
| `api/`, `demo/` | démonstration en ligne (Vercel) et ses données d'exemple |
| `docs/` | schémas, images et [notes techniques](docs/SMART_CLASSROOM.md) |

Lancer les tests :

```powershell
venv\Scripts\python.exe -m pytest -q tests
```

## Données et sécurité

La base et les fichiers restent sur l'ordinateur (`data_base/`, `storage/`) et la clé Groq reste dans `.env`. Rien de cela n'est publié. Le texte et les images à analyser sont envoyés à Groq seulement si une clé est renseignée.
