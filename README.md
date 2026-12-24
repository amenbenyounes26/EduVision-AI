# EduVision AI

Salle de classe connectée : un ESP32 commande la capture du tableau et l'enregistrement du cours, puis l'application transforme le tout en cours lisibles et consultables.

**Projet IoT ESP32 réalisé par Amenallah Benyounes et Montassar Dahmen.**

| | |
| --- | --- |
| Site web | https://eduvision-ai-delta.vercel.app |
| Simulation Wokwi | https://wokwi.com/projects/483750437542796289 |
| Schéma de câblage | [docs/schemas/cablage.png](docs/schemas/cablage.png) |
| Architecture du système | [docs/schemas/architecture.png](docs/schemas/architecture.png) |

![Page d'accueil de l'application](docs/images/accueil.jpg)

## Voir le projet

Rien à installer : deux liens à ouvrir dans le navigateur.

### 1. Le site web

Ouvrir https://eduvision-ai-delta.vercel.app, puis parcourir :

- **Smart Capture** : un tableau photographié et son texte reconnu
- **My Courses** et **Documents** : les cours et les PDF
- **3D Classroom Studio** : la salle de classe en 3D
- **Settings, IoT and Wokwi** : l'état de la liaison avec l'ESP32

Le site contient des données d'exemple et ne modifie rien : il ne filme pas et l'assistant n'y répond pas.

### 2. La simulation de l'ESP32, reliée au site

1. Ouvrir le [projet Wokwi](https://wokwi.com/projects/483750437542796289), appuyer sur le bouton vert de lecture et attendre `MQTT... connected, ready`.
2. Ouvrir [Smart Capture](https://eduvision-ai-delta.vercel.app/#/capture) dans une autre fenêtre et garder **les deux fenêtres visibles côte à côte** : le navigateur met en pause une simulation cachée.
3. Appuyer sur les boutons dans Wokwi :

| Bouton dans Wokwi | Sur la carte | Sur le site |
| --- | --- | --- |
| Rouge | La LED rouge clignote | La photo d'exemple du tableau s'affiche |
| Vert, ou noir sur la caméra | La LED bleue s'allume, puis s'éteint au second appui | L'enregistrement simulé démarre, puis s'arrête |

Le bouton **Start on the board** du site commande aussi la carte. L'enregistrement est simulé : aucune caméra n'est utilisée et rien n'est sauvegardé. La réponse peut prendre quelques secondes.

> Tous les visiteurs partagent la même liaison MQTT : si plusieurs simulations tournent en même temps, leurs boutons agissent sur toutes les pages ouvertes.

## Fonctionnement

1. On appuie sur un bouton de l'ESP32. La carte publie un message MQTT.
2. L'application le reçoit et déclenche la caméra. La LED bleue reste allumée pendant l'enregistrement.
3. L'application lit le texte du tableau, transcrit l'enregistrement, range le tout dans le bon cours et crée un PDF.
4. L'étudiant relit, cherche et pose des questions à l'assistant, qui cite ses sources.

Wokwi ne simule pas de capteur d'image : l'ESP32 décide **quand** filmer. Dans la version complète, la webcam fournit l'image et le son ; sur le site en ligne, une photo d'exemple la remplace.

| Tableau et texte reconnu | Salle de classe 3D |
| --- | --- |
| ![Capture du tableau](docs/images/capture.jpg) | ![Studio 3D](docs/images/studio-3d.jpg) |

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
| `<topic>/event` | carte vers application et site | appui sur un bouton |
| `<topic>/state` | carte vers application et site | `idle`, `recording` ou `offline` |
| `<topic>/cmd` | application ou site vers carte | `start`, `stop` ou `ping` |

## Organisation du code

| Dossier | Contenu |
| --- | --- |
| `hardware/wokwi/` | code de l'ESP32 simulé (`sketch.ino`), montage (`diagram.json`), composants caméra et microphone |
| `hardware/esp32_cam/`, `hardware/esp32_audio/` | bases de code pour de vraies cartes |
| `backend/` | serveur Flask : API, liaison MQTT, base SQLite, traitements |
| `artificial_intelligence/` | détection du tableau, lecture du texte, transcription, résumés |
| `pdf/` | création des PDF |
| `frontend/` | interface web (Preact, Three.js) |
| `simulators/` | envoi de captures d'essai sans carte |
| `samples/` | image de tableau et 52 modèles 3D |
| `scripts/` | lancement, import des modèles, création des schémas et des données d'exemple |
| `tests/` | tests automatiques |
| `api/`, `demo/` | site en ligne (Vercel) et ses données d'exemple |
| `docs/` | schémas, images et [notes techniques](docs/SMART_CLASSROOM.md) |

## Données et sécurité

Le site ne contient que des données d'exemple. Aucune clé d'accès n'est publiée dans ce dépôt.
