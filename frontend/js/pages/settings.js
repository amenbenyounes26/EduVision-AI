// Settings. Every value is stored at once and used by the part of the application it names.
import { html, useState, useEffect, api, useData, settings, hasKey, loadSettings, saveSettings, device, fmtSize, plural, uploadFile, user, ONLINE } from '../core.js';
import { Icon, Button, ActionButton, Load, Skeleton, Segmented, Select, Toggle, Input, Field, attempt, toast, confirm, pickFiles, Badge, cx, download, openModal, useSubmit } from '../ui.js';
import { orderedPages, signOut } from '../shell.js';
import { camera, inputs, restartCamera, openCamera, watchCamera, refreshInputs } from '../camera.js';
import { LiveVideo } from './capture.js';

const SECTIONS = [['profile', 'Profil', 'user'], ['appearance', 'Apparence', 'palette'], ['camera', 'Caméra', 'camera'], ['iot', 'IoT et Wokwi', 'cpu'], ['ai', 'AI', 'sparkles'], ['notifications', 'Notifications', 'bell'], ['storage', 'Stockage', 'hard-drive']].filter(([k]) => !ONLINE || !['iot', 'ai', 'storage'].includes(k));
if (ONLINE) SECTIONS.push(['account', 'Compte', 'user-round']);
const set = (key, value, message) => attempt(() => saveSettings({ [key]: value }), message);

const Group = ({ title, text, children }) => html`<section class="setting-group"><h2>${title}</h2>${text && html`<p class="muted">${text}</p>`}<div class="card" style=${text ? '' : 'margin-top:10px'}>${children}</div></section>`;
const Row = ({ label, hint, children, wide }) => html`<div class="setting"><div><strong>${label}</strong>${hint && html`<p class="small muted">${hint}</p>`}</div><div class=${cx('control', wide && 'wide')}>${children}</div></div>`;
const Switch = ({ k, label, hint, after }) => { const s = settings.use(); return html`<${Row} label=${label} hint=${hint}><${Toggle} label=${label} value=${s[k]} onChange=${async (v) => { await set(k, v); after?.(); }} /><//>`; };
/** Text or number stored when the user leaves the field; a refused value goes back to the previous one. */
function Text({ k, label, hint, type = 'text', placeholder, unit, scale }) {
  const s = settings.use(), [draft, setDraft] = useState(null), number = type === 'number';
  const commit = async () => { if (draft === null) return; const v = number ? Number(draft) : draft.trim(); if (v !== s[k] && !(number && (draft === '' || !isFinite(v)))) await set(k, v, 'Enregistré'); setDraft(null); };
  return html`<${Row} label=${label} hint=${hint}><${Input} type=${type} aria-label=${label} value=${draft ?? s[k]} placeholder=${placeholder} onValue=${setDraft} onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setDraft(null); }} />${unit && html`<span class="muted small">${unit}</span>`}<//>`;
}
const Choice = ({ k, label, hint, options, after }) => { const s = settings.use(); return html`<${Row} label=${label} hint=${hint}><${Select} label=${label} value=${s[k]} options=${options} onChange=${async (v) => { await set(k, v); after?.(); }} /><//>`; };

const Profile = () => html`<${Group} title="Profil" text="Affiché dans l’application et utilisé pour vous saluer."><${Text} k="profile.name" label="Nom" /><${Text} k="profile.program" label="Formation" placeholder="Génie informatique, 2e année" /><${Text} k="profile.institution" label="École ou université" /><//>`;

function Appearance() {
  const s = settings.use(), hidden = s['appearance.sidebar_hidden'] || [], pages = orderedPages(s);
  const move = (i, n) => { const ids = pages.map((p) => p.id), [x] = ids.splice(i, 1); ids.splice(i + n, 0, x); set('appearance.sidebar_order', ids); };
  return html`<${Group} title="Apparence"><${Row} label="Thème" wide><${Segmented} label="Thème" value=${s['appearance.theme']} onChange=${(v) => set('appearance.theme', v)} options=${[{ value: 'light', label: 'Clair', icon: 'sun' }, { value: 'dark', label: 'Sombre', icon: 'moon' }, { value: 'system', label: 'Comme Windows', icon: 'monitor' }]} /><//>
      <${Row} label="Couleur d’accent" wide><div class="swatches">${['#6366f1', '#a855f7', '#4f8df5', '#2fa8c9', '#2fa88a', '#d97a4a', '#d65c8b'].map((c) => html`<button type="button" key=${c} style=${`background:${c}`} aria-label=${`Accent ${c}`} aria-pressed=${s['appearance.accent'] === c} onClick=${() => set('appearance.accent', c)} />`)}<input type="color" class="color-custom" aria-label="Autre couleur" data-tip="Autre couleur" value=${s['appearance.accent']} onChange=${(e) => set('appearance.accent', e.target.value)} /></div><//>
      <${Switch} k="appearance.reduce_motion" label="Réduire les animations" hint="Supprime les transitions et les animations" /><${Switch} k="appearance.sidebar_collapsed" label="Barre latérale compacte" hint="Affiche seulement les icônes" /><//>
    <${Group} title="Barre latérale" text="Choisissez les pages visibles et leur ordre. Vous pouvez aussi les faire glisser dans la barre latérale."><div class="setting-block list">${pages.map((p, i) => html`<div class="item" key=${p.id}><${Icon} name=${p.icon} /><span class="grow">${p.label}</span><${Button} size="small" kind="ghost" icon="arrow-up" tip="Monter" disabled=${!i} onClick=${() => move(i, -1)} /><${Button} size="small" kind="ghost" icon="arrow-down" tip="Descendre" disabled=${i === pages.length - 1} onClick=${() => move(i, 1)} />
      <${Toggle} label=${`Afficher ${p.label}`} disabled=${['overview', 'settings'].includes(p.id)} value=${!hidden.includes(p.id)} onChange=${(on) => set('appearance.sidebar_hidden', on ? hidden.filter((h) => h !== p.id) : [...hidden, p.id])} /></div>`)}</div><//>`;
}

function CameraSettings() {
  const list = inputs.use(), cam = camera.use(), again = () => attempt(restartCamera), pick = (items, name) => [{ value: '', label: `Par défaut : ${name}` }, ...items.map((d) => ({ value: d.id, label: d.label }))];
  useEffect(watchCamera, []);
  useEffect(() => { refreshInputs().catch(() => {}); }, []);
  return html`<${Group} title="Caméra" text="La caméra de cet ordinateur fournit les photos et les vidéos, même quand un bouton de l’appareil IoT les demande."><div class="setting-block"><div class="record-video"><${LiveVideo}>${!cam.stream && html`<div class="live-off">${cam.error && html`<p class="small">${cam.error}</p>`}<${ActionButton} size="small" run=${openCamera}>Tester la caméra<//></div>`}<//></div></div>
      <${Choice} k="camera.device_id" label="Caméra" options=${pick(list.video, 'caméra')} after=${again} /><${Choice} k="camera.resolution" label="Taille de l’image" hint="Une image plus grande rend les petites écritures plus lisibles" options=${[['640x480', '640 x 480'], ['1280x720', '1280 x 720 (HD)'], ['1920x1080', '1920 x 1080 (Full HD)']].map(([value, label]) => ({ value, label }))} after=${again} />
      <${Switch} k="camera.record_audio" label="Enregistrer le son" hint="Nécessaire pour les transcriptions et les résumés" after=${again} /><${Choice} k="camera.microphone_id" label="Micro" options=${pick(list.audio, 'micro')} after=${again} /><//>
    <${Group} title="Photos du tableau"><${Switch} k="camera.auto_process" label="Lire les nouvelles photos immédiatement" hint="Sinon, elles attendent que vous lanciez la lecture" /><${Switch} k="camera.auto_perspective" label="Trouver et redresser le tableau" /><${Switch} k="camera.board_frames" label="Chercher les tableaux dans les vidéos" hint="Chaque tableau différent d’une vidéo devient une capture" /><//>`;
}

function Iot() {
  const d = device.use(), s = settings.use();
  const [led, text] = !d.enabled ? ['', 'Désactivée'] : d.broker === 'connected' ? ['ok', 'Connecté au broker'] : d.broker === 'error' ? ['error', d.broker_error] : d.broker === 'disabled' ? ['warn', 'Saisissez un topic pour vous connecter'] : ['warn', 'Connexion'];
  return html`<${Group} title="Liaison IoT" text="L’application et l’appareil échangent les ordres de départ, d’arrêt et de photo par un broker MQTT."><${Row} label="État" hint=${d.device_legacy ? 'L’appareil utilise l’ancien programme : il peut demander des photos mais pas recevoir d’ordres.' : undefined} wide><div class="stack tight"><span class="row"><span class=${'led ' + led} />${text}</span><span class="row"><span class=${cx('led', d.device !== 'offline' && 'ok')} />${d.device === 'offline' ? 'Appareil hors ligne' : d.device === 'recording' ? 'Appareil en enregistrement' : 'Appareil en ligne'}</span></div><${ActionButton} size="small" disabled=${d.broker !== 'connected'} run=${async () => { const { milliseconds } = await api.post('device/test'); toast.ok(`L’appareil a répondu en ${milliseconds} ms`); }}>Tester<//><//>
      <${Switch} k="iot.enabled" label="Utiliser la liaison IoT" /><${Text} k="iot.broker" label="Broker MQTT" /><${Text} k="iot.port" label="Port" type="number" /><${Text} k="iot.topic" label="Topic" hint="Doit être identique à MQTT_TOPIC dans le programme. Sur un broker public, toute personne qui le connaît peut envoyer des ordres : gardez-le privé." />
      <${Switch} k="iot.allow_camera" label="Autoriser l’appareil à utiliser la caméra" hint="Ses boutons peuvent prendre des photos et lancer des enregistrements quand EduVision est ouvert" /><${Text} k="iot.ack_timeout" label="Délai de réponse" type="number" unit="secondes" hint="Une simulation lente peut en demander plus" /><//>
    <${Group} title="Wokwi" text="L’ESP32 simulé décide quand enregistrer. Son ov2640 n’a pas de capteur d’image : les photos viennent donc de la caméra de cet ordinateur."><${Text} k="wokwi.project_url" label="Adresse du projet" /><${Row} label="Simulation" hint="Appuyez sur lecture dans Wokwi, puis attendez “Appareil en ligne”" wide><${Button} size="small" icon="external-link" disabled=${!s['wokwi.project_url']} onClick=${() => window.open(s['wokwi.project_url'], '_blank', 'noopener')}>Ouvrir dans le navigateur<//><//><//>`;
}

function Ai() {
  const ready = hasKey.use(), s = settings.use(), system = useData('system', []), [models, setModels] = useState(null);
  const check = async () => { const { models: list } = await api.get('ai/models'); setModels(list); return list; };
  useEffect(() => { if (ready) check().catch(() => {}); }, [ready]);
  const choose = (key) => [...new Set([s[key], ...(models || [])])].map((m) => ({ value: m, label: m }));
  const editKey = () => openModal(({ close }) => { const [value, setValue] = useState(''); const [run, busy, error] = useSubmit(async () => { await api.put('settings/api-key', { value }); await loadSettings(); close(); toast.ok('Clé enregistrée'); });
    return html`<form onSubmit=${run}><div class="modal-body"><p>La clé est écrite dans le fichier .env de cet ordinateur. Elle n’est plus jamais affichée, ni envoyée ailleurs qu’au fournisseur d’IA.</p><${Field} label="Clé d’API" error=${error}><${Input} type="password" autocomplete="off" autofocus value=${value} onValue=${setValue} /><//></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy} disabled=${!value}>Enregistrer la clé<//></footer></form>`; }, { title: 'Clé du fournisseur d’IA', size: 'narrow' });
  const semantic = system.data?.search;
  return html`<${Group} title="Fournisseur d’IA" text="Tout service compatible avec l’interface d’OpenAI. Groq est choisi par défaut. Les questions, des passages de vos documents et les photos à lire lui sont envoyés."><${Row} label="Clé d’API" hint=${ready ? 'Une clé est enregistrée dans .env' : 'Pas encore de clé : l’assistant, les résumés et la lecture par IA sont indisponibles'} wide><${Button} size="small" icon="key-round" onClick=${editKey}>${ready ? 'Remplacer' : 'Ajouter une clé'}<//><${ActionButton} size="small" disabled=${!ready} run=${async () => toast.ok(`Connecté : ${plural((await check()).length, 'modèle disponible', 'modèles disponibles')}`)}>Tester<//><//>
      <${Text} k="ai.base_url" label="Adresse" /><${Choice} k="ai.model" label="Modèle de texte" hint="Assistant, résumés" options=${choose('ai.model')} /><${Choice} k="ai.vision_model" label="Modèle de vision" hint="Lit les tableaux et les emplois du temps" options=${choose('ai.vision_model')} />
      <${Row} label="Créativité" hint="Une valeur basse reste plus proche de vos documents"><input type="range" aria-label="Créativité" min="0" max="1" step="0.1" value=${s['ai.temperature']} onChange=${(e) => set('ai.temperature', Number(e.target.value))} /><span class="num small">${s['ai.temperature']}</span><//>
      <${Switch} k="ai.semantic_search" label="Recherche par le sens" hint=${`Trouve les passages qui utilisent d’autres mots, sur cet ordinateur. La première utilisation télécharge un modèle de 120 Mo.${semantic ? ` ${semantic.embedded} sur ${semantic.passages} passages sont prêts.` : ''}${semantic?.error ? ` Dernier problème : ${semantic.error}` : ''}`} after=${system.reload} /><//>
    <${Group} title="Transcription"><${Choice} k="speech.engine" label="Où" options=${[{ value: 'local', label: 'Sur cet ordinateur (privé)' }, { value: 'cloud', label: 'Fournisseur d’IA (plus rapide)' }]} />
      ${s['speech.engine'] === 'local' ? html`<${Choice} k="speech.local_model" label="Modèle local" hint="Les grands modèles sont plus précis et plus lents" options=${[['tiny', 'Minuscule, le plus rapide'], ['base', 'De base'], ['small', 'Petit'], ['medium', 'Moyen, le plus précis']].map(([value, label]) => ({ value, label }))} />` : html`<${Text} k="speech.cloud_model" label="Modèle en ligne" />`}<//>
    <${Load} from=${system} skeleton=${html`<${Skeleton} rows=${1} />`}>${(x) => html`<${Group} title="Outils de cet ordinateur"><${Row} label="FFmpeg" hint="Conversion audio et vidéo"><${Badge} tone=${x.ffmpeg ? 'ok' : 'error'}>${x.ffmpeg ? 'Installé' : 'Absent'}<//><//><${Row} label="Tesseract" hint="Lit le texte quand l’IA n’est pas disponible"><${Badge} tone=${x.tesseract ? 'ok' : 'warn'}>${x.tesseract ? 'Installé' : 'Absent'}<//><//><//>`}<//>`;
}

function Notifications() {
  const s = settings.use(), [allowed, setAllowed] = useState('Notification' in window ? Notification.permission : 'denied');
  return html`<${Group} title="Notifications" text="Elles s’affichent sous la cloche, et comme notifications Windows quand EduVision AI est ouvert dans un autre onglet.">${allowed !== 'granted' && html`<${Row} label="Notifications Windows" hint=${allowed === 'denied' ? 'Bloquées pour cette fenêtre. Elles s’affichent toujours sous la cloche.' : 'L’autorisation est demandée une seule fois'} wide>${allowed === 'default' && html`<${ActionButton} size="small" run=${async () => setAllowed(await Notification.requestPermission())}>Autoriser<//>`}<//>`}<${Switch} k="notifications.upcoming" label="Avant une séance" />${s['notifications.upcoming'] && html`<${Text} k="notifications.lead_minutes" label="Combien de temps avant" type="number" unit="minutes" />`}<${Switch} k="notifications.processing" label="Quand une capture ou un enregistrement est prêt" /><${Switch} k="notifications.devices" label="Quand l’appareil IoT se connecte ou se déconnecte" /><//>`;
}

const FOLDER_NAMES = { audio: 'Audio', images: 'Photos', videos: 'Vidéos', video: 'Vidéos', pdf: 'PDF créés', pdfs: 'PDF créés', documents: 'Documents ajoutés', models3d: '3D models' };
function Storage() {
  const from = useData('system', []);
  const restore = async () => { const [file] = await pickFiles('.zip', false); if (!file || !(await confirm({ title: 'Restaurer cette sauvegarde ?', text: 'Elle remplace les cours, documents, enregistrements et paramètres actuels. Une copie de sécurité est faite avant.', action: 'Restaurer' }))) return; const r = await attempt(() => uploadFile('storage/restore', file)); if (r) { toast.ok('Sauvegarde restaurée'); setTimeout(() => location.reload(), 900); } };
  return html`<${Load} from=${from}>${({ storage: u }) => { const total = Object.values(u.folders).reduce((a, b) => a + b, 0) + u.database + u.cache + u.backups;
    return html`<${Group} title="Espace utilisé" text=${`Tout est conservé dans ${u.path}`}>${Object.entries(u.folders).map(([k, v]) => html`<${Row} key=${k} label=${FOLDER_NAMES[k] || k}><span class="num muted">${fmtSize(v)}</span><//>`)}<${Row} label="Base de données"><span class="num muted">${fmtSize(u.database)}</span><//><${Row} label="Fichiers temporaires"><span class="num muted">${fmtSize(u.cache)}</span><${ActionButton} size="small" disabled=${!u.cache} run=${async () => { await api.post('storage/clear-cache'); await from.reload(); }}>Vider<//><//><${Row} label="Sauvegardes"><span class="num muted">${fmtSize(u.backups)}</span><//><${Row} label="Total"><strong class="num">${fmtSize(total)}</strong><span class="muted small num">${fmtSize(u.free)} libres</span><//><//>
    <${Group} title="Sauvegarde" text="Un fichier ZIP avec vos cours, documents, enregistrements et salles 3D. La clé d’IA n’est pas incluse."><${Row} label="Créer une sauvegarde" wide><${ActionButton} size="small" icon="archive" run=${async () => { const b = await api.post('storage/backup'); toast.ok(`Sauvegarde prête (${fmtSize(b.size)})`); download(api.url('storage/backup/' + encodeURIComponent(b.name))); from.reload(); }}>Créer et télécharger<//><//><${Row} label="Restaurer une sauvegarde" wide><${Button} size="small" icon="archive-restore" onClick=${restore}>Choisir un fichier<//><//><${Row} label="Index de recherche" hint="Reconstruisez-le si la recherche ou l’assistant oublie un document" wide><${ActionButton} size="small" run=${async () => { await api.post('storage/reindex'); toast.ok('Reconstruction de l’index en cours'); }}>Reconstruire<//><//><//>
    <${Group} title="Taille maximale des fichiers"><${Text} k="storage.max_image_mb" label="Photos" type="number" unit="Mo" /><${Text} k="storage.max_audio_mb" label="Audio" type="number" unit="Mo" /><${Text} k="storage.max_video_mb" label="Vidéo" type="number" unit="Mo" /><${Text} k="storage.max_document_mb" label="Documents" type="number" unit="Mo" /><//>`; }}<//>`;
}

function Account() {
  const u = user.use();
  return html`<${Group} title="Compte" text=${u.guest ? 'Vous êtes dans un espace invité privé. Il est supprimé après 14 jours sans visite.' : 'Vos cours, documents et paramètres sont enregistrés dans ce compte.'}><${Row} label=${u.guest ? 'Invité' : u.name} hint=${u.email} wide><${Button} size="small" icon="log-out" onClick=${signOut}>Se déconnecter<//><//>
    <${Row} label="Taille maximale d’un fichier" hint="Documents, photos et audio"><span class="num muted">4 Mo</span><//><${Row} label="Requêtes à l’IA" hint="Lecture, transcriptions, résumés et assistant"><span class="num muted">${u.guest ? 15 : 300} par jour</span><//><//>`;
}

const VIEWS = { ...(ONLINE && { account: Account }), profile: Profile, appearance: Appearance, camera: CameraSettings, iot: Iot, ai: Ai, notifications: Notifications, storage: Storage };
export default function Settings({ id }) {
  const section = SECTIONS.some(([k]) => k === id) ? id : 'profile', View = VIEWS[section];
  return html`<div class="settings"><nav class="settings-nav" aria-label="Paramètres">${SECTIONS.map(([k, label, icon]) => html`<a key=${k} href=${'#/settings/' + k} class=${k === section ? 'on' : ''}><${Icon} name=${icon} size=${17} />${label}</a>`)}</nav><div key=${section}><${View} /></div></div>`;
}
