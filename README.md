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

Ouvrir https://eduvision-ai-delta.vercel.app, cliquer sur **Entrer dans ma salle**, puis se connecter avec un compte ou choisir **Continuer en invité**. Chaque compte et chaque invité a son propre espace : cours, documents et réglages y sont enregistrés. L'espace d'un invité est supprimé après 14 jours sans visite.

Le site s'ouvre directement sur la **salle 3D connectée** : la salle meublée à gauche, la simulation Wokwi et l'état de chaque appareil à droite. Le bouton **Tester** ferme ou rouvre la simulation.

![Salle 3D et simulation Wokwi à l'ouverture](docs/images/studio-3d.jpg)

À la première visite, une **visite guidée** s'affiche en petites fenêtres et montre où cliquer, étape par étape :

1. la salle connectée et ses appareils ;
2. le démarrage de la simulation Wokwi ;
3. les boutons de la carte : la visite confirme quand la carte répond ;
4. le message vocal ;
5. l'ajout d'un document ;
6. une question à l'assistant ;
7. la lecture d'un tableau ;
8. le menu du profil.

On peut la passer avec **Passer**, et la relancer à tout moment : menu du profil (en haut à droite), puis **Visite guidée**.

- **Vue d'ensemble** : **Enregistrer un message vocal** enregistre un message vocal avec le micro. Il est transcrit et résumé dans **Enregistrements**
- **Mes cours**, **Emploi du temps** et **Documents** : créer des cours, remplir l'emploi du temps, ajouter des fichiers (4 Mo au plus par fichier)
- **Assistant pédagogique IA** : poser une question sur un document ajouté. La réponse cite ses sources
- **Capture intelligente** : photographier un tableau avec la caméra de l'ordinateur. L'IA en lit le texte. Les vidéos filmées ici restent dans la page
- **Studio de salle 3D** : la salle connectée, que l'on peut réaménager. **Tester les appareils** ouvre la simulation Wokwi à côté de la salle
- **Paramètres** : apparence, profil et compte

### 2. La simulation de l'ESP32

Dans la salle 3D (**Tester les appareils**) ou directement dans le [projet Wokwi](https://wokwi.com/projects/483750437542796289), appuyer sur le bouton vert de lecture et attendre `MQTT... connected, ready`. Puis appuyer sur les boutons de la carte :

| Bouton dans Wokwi | Résultat dans Wokwi |
| --- | --- |
| Rouge | La LED rouge clignote : photo demandée |
| Vert, ou noir sur la caméra | La LED bleue s'allume : enregistrement simulé. Un second appui l'éteint |

Les boutons de Wokwi ne déclenchent ni la caméra ni le micro du visiteur. Le site montre seulement l'état de la carte et de ses composants.

## Fonctionnement

Avec l'application installée sur un ordinateur (code source de ce dépôt) :

1. On appuie sur un bouton de l'ESP32. La carte publie un message MQTT.
2. L'application le reçoit et déclenche la caméra. La LED bleue reste allumée pendant l'enregistrement.
3. L'application lit le texte du tableau, transcrit l'enregistrement, range le tout dans le bon cours et crée un PDF.
4. L'étudiant relit, cherche et pose des questions à l'assistant, qui cite ses sources.

Wokwi ne simule pas de capteur d'image : l'ESP32 décide **quand** filmer. La webcam de l'ordinateur fournit l'image et le son.

| Tableau et texte reconnu | Salle de classe 3D |
| --- | --- |
| ![Capture du tableau](docs/images/capture.jpg) | ![Test des appareils dans la salle 3D](docs/images/studio-3d.jpg) |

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
| `<topic>/cmd` | application installée vers carte | `start`, `stop` ou `ping` |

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
| `online/` | script de la base de données des comptes et des espaces en ligne |
| `docs/` | schémas, images et [notes techniques](docs/SMART_CLASSROOM.md) |

## Données et sécurité

Aucune clé d'accès n'est publiée dans ce dépôt ni envoyée au navigateur : la clé de l'IA reste sur le serveur. Les espaces en ligne sont dans une base privée, que seul le serveur peut lire. Les textes, images et sons ajoutés sont envoyés au service d'IA (Groq) pour être lus.
