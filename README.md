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

- **Smart Capture** : le test de la caméra, un tableau photographié et son texte reconnu
- **My Courses** et **Documents** : les cours et les PDF
- **3D Classroom Studio** : la salle de classe en 3D

**Tester la caméra** : dans [Smart Capture](https://eduvision-ai-delta.vercel.app/#/capture), cliquer sur **Turn on the camera** et autoriser la caméra de l'ordinateur, puis essayer **Capture board** et **Start recording**. Les photos et vidéos restent dans la page : elles ne sont envoyées nulle part et disparaissent en la quittant.

Les cours et documents du site sont des exemples en lecture seule, et l'assistant n'y répond pas.

### 2. La simulation de l'ESP32

Ouvrir le [projet Wokwi](https://wokwi.com/projects/483750437542796289), appuyer sur le bouton vert de lecture et attendre `MQTT... connected, ready`. Puis appuyer sur les boutons de la carte :

| Bouton dans Wokwi | Résultat dans Wokwi |
| --- | --- |
| Rouge | La LED rouge clignote : photo demandée |
| Vert, ou noir sur la caméra | La LED bleue s'allume : enregistrement simulé. Un second appui l'éteint |

La simulation et le test de la caméra sont indépendants : les boutons de Wokwi ne déclenchent rien sur le site. Le site indique seulement si la simulation est connectée.

## Fonctionnement

Dans la version complète (code source de ce dépôt) :

1. On appuie sur un bouton de l'ESP32. La carte publie un message MQTT.
2. L'application le reçoit et déclenche la caméra. La LED bleue reste allumée pendant l'enregistrement.
3. L'application lit le texte du tableau, transcrit l'enregistrement, range le tout dans le bon cours et crée un PDF.
4. L'étudiant relit, cherche et pose des questions à l'assistant, qui cite ses sources.

Wokwi ne simule pas de capteur d'image : l'ESP32 décide **quand** filmer. La webcam de l'ordinateur fournit l'image et le son.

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
| `<topic>/event` | carte vers application | appui sur un bouton |
| `<topic>/state` | carte vers application et site | `idle`, `recording` ou `offline` |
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
| `simulators/` | envoi de captures d'essai sans carte |
| `samples/` | image de tableau et 52 modèles 3D |
| `scripts/` | lancement, import des modèles, création des schémas et des données d'exemple |
| `tests/` | tests automatiques |
| `api/`, `demo/` | site en ligne (Vercel) et ses données d'exemple |
| `docs/` | schémas, images et [notes techniques](docs/SMART_CLASSROOM.md) |

## Données et sécurité

Le site ne contient que des données d'exemple. Aucune clé d'accès n'est publiée dans ce dépôt.
