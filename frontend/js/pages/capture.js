// Smart Capture: the live camera and recordings, then the review of one whiteboard before its PDF.
import { html, ONLINE, useState, useEffect, useRef, api, go, useData, device, settings, fmtWhen, fmtDuration, plural, debounce, clamp, onEvent } from '../core.js';
import { Icon, Button, ActionButton, Load, Empty, Skeleton, Segmented, CourseSelect, Field, Input, ClassHint, Status, Toggle, DropArea, pickFiles, attempt, toast, cx, isBusy, openModal, useSubmit } from '../ui.js';
import { CaptureCard, captureMenu, uploadCaptures, uploadLectures, openDocument, IMAGE_TYPES, MEDIA_TYPES } from '../library.js';
import { camera, openCamera, closeCamera, watchCamera, grabPicture, takePicture, startRecording, stopRecording } from '../camera.js';
import { useElapsed } from '../shell.js';
import { recordLocally } from '../online.js';
import { openVoice } from '../voice.js';

/** One state for the whole station, from the camera, the device and the last recording. */
export function stationState(cam, recording, last) {
  if (recording.state === 'recording') return ['rec', 'Enregistrement'];
  if (recording.state === 'starting') return ['warn', 'Connexion'];
  if (recording.state === 'stopping' || cam.saving) return ['warn', 'Traitement en cours'];
  if (cam.state === 'error') return ['error', 'Erreur'];
  if (cam.state === 'connecting') return ['warn', 'Connexion'];
  if (last && isBusy(last)) return ['warn', 'Traitement en cours'];
  if (last === 'error') return ['error', 'Erreur'];
  if (last === 'completed' || last === 'review' || last === 'ready') return ['ok', 'Terminé'];
  return cam.state === 'connected' ? ['ok', 'Connecté'] : ['', 'Déconnecté'];
}

export function LiveVideo({ children }) {
  const cam = camera.use(), video = useRef();
  useEffect(() => { if (video.current) { video.current.srcObject = cam.stream; if (cam.stream) video.current.play().catch(() => {}); } }, [cam.stream]);
  return html`<div class=${cx('live', cam.stream && 'on')}><video ref=${video} muted playsInline />${children}</div>`;
}

function Station({ latest }) {
  const cam = camera.use(), d = device.use(), { recording } = d, elapsed = useElapsed(recording), [flash, setFlash] = useState(false);
  useEffect(watchCamera, []);
  const iot = d.enabled && d.broker === 'connected' && d.device !== 'offline', active = recording.state !== 'idle';
  const [via, setVia] = useState(null), way = via || (iot ? 'iot' : 'local'), [led, label] = stationState(cam, recording, latest?.recent && latest.status);
  const shoot = async () => { setFlash(true); setTimeout(() => setFlash(false), 260); const { id } = await takePicture(); toast.ok('Photo prise. Lecture du tableau en cours.', { label: 'Ouvrir', run: () => go('capture/' + id) }); };
  return html`<section class="station"><div class="card station-view"><${LiveVideo}>
      ${!cam.stream && html`<div class="live-off">${cam.state === 'connecting' ? html`<span class="spinner big" /><p>Démarrage de la caméra</p>` : cam.state === 'error' ? html`<${Icon} name="camera-off" size=${32} /><p>${cam.error}</p><${ActionButton} run=${openCamera} icon="rotate-cw">Réessayer<//>`
        : html`<${Icon} name="camera" size=${32} /><p>La caméra est éteinte.</p><${ActionButton} kind="primary" run=${openCamera}>Allumer la caméra<//>`}</div>`}
      ${flash && html`<div class="flash" />`}
      <div class="live-status"><span class=${'led ' + led} />${label}${recording.state === 'recording' && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//>
      <div class="station-controls"><${ActionButton} icon="camera" size="large" run=${shoot} disabled=${cam.state === 'connecting'}>Capturer le tableau<//>
        ${active ? html`<${ActionButton} kind="record" icon="square" run=${stopRecording} disabled=${recording.state === 'stopping'}>${recording.state === 'stopping' ? 'Enregistrement' : 'Arrêter l’enregistrement'}<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${() => startRecording(way)}>Démarrer l’enregistrement<//>`}
        <span class="grow" />${cam.stream && !active && html`<${Button} kind="ghost" icon="camera-off" tip="Éteindre la caméra" onClick=${closeCamera} />`}</div></div>
    <aside class="card pad station-side"><h3>L’enregistrement est lancé par</h3><${Segmented} label="Commencer avec" value=${way} onChange=${setVia} options=${[{ value: 'local', icon: 'laptop', label: 'Cet ordinateur' }, { value: 'iot', icon: 'cpu', label: 'Appareil IoT' }]} />
      ${way === 'iot' && (!iot ? html`<div class="notice warn"><${Icon} name="unplug" /><span>${!d.enabled ? 'La liaison IoT est désactivée.' : d.broker !== 'connected' ? d.broker_error || 'Connexion au broker MQTT.' : 'L’appareil est hors ligne. Démarrez la simulation Wokwi et attendez la connexion.'} <a href="#/settings/iot">Paramètres IoT</a></span></div>`
        : html`<p class="small muted">L’ordre de départ est envoyé à l’appareil. L’enregistrement commence quand il le confirme, et ses boutons peuvent aussi le démarrer et l’arrêter.</p>`)}
      ${recording.error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${recording.error}</span></div>`}
      <dl class="facts"><dt>Caméra</dt><dd>${cam.label || 'Non connectée'}</dd><dt>Image</dt><dd class="num">${cam.size || '-'}</dd><dt>Micro</dt><dd>${cam.stream ? (cam.mic ? 'Activé' : 'Aucun') : '-'}</dd><dt>Appareil IoT</dt><dd>${iot ? (d.device === 'recording' ? 'Enregistrement' : 'En ligne') : d.enabled ? 'Hors ligne' : 'Liaison désactivée'}</dd></dl>
      <a href="#/settings/camera" class="small">Changer de caméra ou de micro</a></aside></section>`;
}

/** Online: pictures of the board are saved and read like on a computer. Videos are too large for the hosting: they stay in the page. */
function OnlineStation() {
  const cam = camera.use(), d = device.use(), [flash, setFlash] = useState(false), [shots, setShots] = useState([]), [started, setStarted] = useState(null), stop = useRef(null), mine = useRef([]);
  const elapsed = useElapsed({ state: started ? 'recording' : 'idle', started_at: started });
  useEffect(watchCamera, []);
  useEffect(() => () => { stop.current?.(); mine.current.forEach((x) => URL.revokeObjectURL(x.url)); }, []);
  const keep = (blob) => { const x = { url: URL.createObjectURL(blob), at: new Date(), name: `lecture.${blob.type.split('/')[1]}` }; mine.current.push(x); setShots((list) => [x, ...list]); };
  const shoot = async () => { setFlash(true); setTimeout(() => setFlash(false), 260); const { id } = await takePicture(); toast.ok('Photo enregistrée. L’IA lit le tableau.', { label: 'Ouvrir', run: () => go('capture/' + id) }); };
  const record = async () => {
    const stream = await openCamera();
    stop.current = recordLocally(stream, (blob) => { stop.current = null; setStarted(null); keep(blob); });
    setStarted(Date.now() / 1000);
  };
  const wokwi = d.device !== 'offline', [led, label] = started ? ['rec', 'Enregistrement'] : cam.state === 'connected' ? ['ok', 'Caméra activée'] : cam.state === 'connecting' ? ['warn', 'Démarrage'] : cam.state === 'error' ? ['error', 'Erreur'] : ['', 'Caméra éteinte'];
  return html`<section class="station"><div class="card station-view"><${LiveVideo}>
      ${!cam.stream && html`<div class="live-off">${cam.state === 'connecting' ? html`<span class="spinner big" /><p>Démarrage de la caméra</p>` : html`<${Icon} name=${cam.error ? 'camera-off' : 'camera'} size=${32} /><p>${cam.error || 'La caméra est éteinte.'}</p><${ActionButton} kind="primary" run=${openCamera}>${cam.error ? 'Réessayer' : 'Allumer la caméra'}<//>`}</div>`}
      ${flash && html`<div class="flash" />`}
      <div class="live-status"><span class=${'led ' + led} />${label}${started && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//>
      <div class="station-controls"><${ActionButton} icon="camera" size="large" run=${shoot} disabled=${cam.state === 'connecting'}>Capturer le tableau<//>
        ${started ? html`<${Button} kind="record" icon="square" onClick=${() => stop.current?.()}>Arrêter l’enregistrement<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${record} disabled=${cam.state === 'connecting'}>Filmer une vidéo<//>`}<${Button} icon="mic" disabled=${!!started} onClick=${() => openVoice()}>Message vocal<//>
        <span class="grow" />${cam.stream && !started && html`<${Button} kind="ghost" icon="camera-off" tip="Éteindre la caméra" onClick=${closeCamera} />`}</div></div>
    <aside class="card pad station-side"><h3>Caméra de cet ordinateur</h3>
      <p class="small muted">Les photos et les messages vocaux sont enregistrés dans votre espace et lus par l’IA. Les vidéos restent dans cette page : téléchargez celles que vous voulez garder.</p>
      <dl class="facts"><dt>Wokwi</dt><dd><span class=${cx('led', wokwi && 'ok')} style="display:inline-block;margin-right:7px" />${wokwi ? 'Connecté' : 'Hors ligne'}</dd><dt>Caméra</dt><dd>${cam.label || 'Non connectée'}</dd><dt>Image</dt><dd class="num">${cam.size || '-'}</dd><dt>Micro</dt><dd>${cam.stream ? (cam.mic ? 'Activé' : 'Aucun') : '-'}</dd></dl>
      <a class="small" href=${settings.get()['wokwi.project_url']} target="_blank" rel="noopener">Ouvrir la simulation Wokwi</a></aside></section>
    ${shots.length > 0 && html`<div class="section"><div class="toolbar"><h2>Vidéos de cette visite</h2></div><div class="card-grid">${shots.map((x) => html`<div class="card pad stack" key=${x.url}>
      <video src=${x.url} controls playsInline style="width:100%;border-radius:10px" />
      <div class="row between"><span class="small muted">${fmtWhen(x.at)}</span><a class="small" href=${x.url} download=${x.name}>Télécharger</a></div></div>`)}</div></div>`}`;
}

const FILTERS = { all: () => true, review: (c) => c.status === 'review', busy: (c) => isBusy(c.status) || c.status === 'received', done: (c) => c.status === 'completed', error: (c) => c.status === 'error' };
function CapturePage({ query }) {
  const from = useData('captures', ['captures', 'courses']), [filter, setFilter] = useState(query.filter || 'all');
  useEffect(() => { if (query.filter) setFilter(query.filter); }, [query.filter]);
  const add = (files) => { const media = files.filter((f) => MEDIA_TYPES.includes('.' + f.name.split('.').pop().toLowerCase())), images = files.filter((f) => !media.includes(f)); if (images.length) uploadCaptures(images, { source: 'upload' }); if (media.length) uploadLectures(media); };
  const list = from.data?.captures || [], first = list[0], count = (k) => list.filter(FILTERS[k]).length;
  const latest = first && { status: first.status, recent: Date.now() - new Date(first.updated_at) < 90000 };
  return html`<${DropArea} onFiles=${add} label="Déposez des photos de tableau ou des enregistrements">${ONLINE ? html`<${OnlineStation} />` : html`<${Station} latest=${latest} />`}
    <div class="section"><div class="toolbar"><h2>Captures</h2><${Segmented} label="Filtrer" value=${filter} onChange=${setFilter} options=${[{ value: 'all', label: 'Tout' }, { value: 'review', label: 'À vérifier', count: count('review') }, { value: 'busy', label: 'En cours', count: count('busy') }, { value: 'done', label: 'PDF créé' }, { value: 'error', label: 'Échec', count: count('error') }]} /><span class="grow" /><${Button} icon="image-plus" onClick=${async () => add(await pickFiles(IMAGE_TYPES))}>Ajouter des photos<//></div>
      <${Load} from=${from} skeleton=${html`<${Skeleton} rows=${4} height=${230} grid />`}>${() => { const shown = list.filter(FILTERS[filter]); return shown.length ? html`<div class="card-grid">${shown.map((c) => html`<${CaptureCard} key=${c.id} cap=${c} />`)}</div>` : html`<div class="card"><${Empty} icon="scan-text" title=${list.length ? 'Aucune capture dans cette liste' : 'Aucun tableau capturé pour l’instant'} text=${list.length ? '' : 'Dirigez la caméra vers le tableau et appuyez sur “Capturer le tableau”, ou déposez une photo ici. Le tableau est redressé, lu et classé dans la séance en cours.'} /></div>`; }}<//></div><//>`;
}

// ------------------------------------------------------------ corners
function Corners({ cap, close }) {
  const box = useRef(), [size, setSize] = useState(null), [points, setPoints] = useState(null), names = ['En haut à gauche', 'En haut à droite', 'En bas à droite', 'En bas à gauche'];
  const [run, busy, error] = useSubmit(async () => { await api.post(`captures/${cap.id}/corners`, { corners: points }); close(); });
  const loaded = (e) => { const w = e.target.naturalWidth, h = e.target.naturalHeight; setSize([w, h]); setPoints(cap.corners || [[w * 0.08, h * 0.08], [w * 0.92, h * 0.08], [w * 0.92, h * 0.92], [w * 0.08, h * 0.92]]); };
  const set = (i, x, y) => setPoints((p) => p.map((q, j) => (j === i ? [clamp(x, 0, size[0]), clamp(y, 0, size[1])] : q)));
  const drag = (i) => (e) => { e.preventDefault(); e.target.setPointerCapture(e.pointerId); const r = box.current.getBoundingClientRect(); e.target.onpointermove = (m) => set(i, ((m.clientX - r.left) / r.width) * size[0], ((m.clientY - r.top) / r.height) * size[1]); e.target.onpointerup = () => { e.target.onpointermove = null; }; };
  const keys = (i) => (e) => { const s = size[0] / (e.shiftKey ? 40 : 250), to = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key]; if (to) { e.preventDefault(); set(i, points[i][0] + to[0], points[i][1] + to[1]); } };
  return html`<div class="fill"><div class="modal-body"><p>Faites glisser les quatre coins sur les coins du tableau.</p><div class="corners"><div ref=${box}><img src=${api.url(`captures/${cap.id}/original`)} alt="Photo d’origine" onLoad=${loaded} draggable=${false} />
      ${points && html`<svg viewBox=${`0 0 ${size[0]} ${size[1]}`} preserveAspectRatio="none"><path d=${`M0 0H${size[0]}V${size[1]}H0ZM${points.map((p) => p.join(' ')).join('L')}Z`} fill-rule="evenodd" /><polygon points=${points.map((p) => p.join(',')).join(' ')} /></svg>${points.map((p, i) => html`<button type="button" key=${i} class="handle" aria-label=${names[i]} onPointerDown=${drag(i)} onKeyDown=${keys(i)} style=${`left:${(p[0] / size[0]) * 100}%;top:${(p[1] / size[1]) * 100}%`} />`)}`}</div></div>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
    <footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" busy=${busy} disabled=${!points} onClick=${run}>Redresser et relire<//></footer></div>`;
}

// ------------------------------------------------------------ review
function Review({ id }) {
  const from = useData(`captures/${id}`, ['captures']), cap = from.data, [text, setText] = useState(null), [title, setTitle] = useState(''), [saved, setSaved] = useState('saved'), [view, setView] = useState('board'), [image, setImage] = useState(true), base = useRef(null);
  const pending = useRef({}), saver = useRef();
  saver.current ||= debounce(() => flush(), 700);
  async function flush() {
    saver.current.cancel();
    const data = pending.current;
    if (!Object.keys(data).length) return;
    pending.current = {};
    setSaved('saving');
    try { await api.patch(`captures/${id}`, data); setSaved(Object.keys(pending.current).length ? 'editing' : 'saved'); } catch (error) { pending.current = { ...data, ...pending.current }; setSaved('failed'); throw error; }
  }
  const edit = (key, value) => { (key === 'text' ? setText : setTitle)(value); pending.current[key] = value; setSaved('editing'); saver.current(); };
  useEffect(() => () => { flush().catch(toast.error); }, []);
  useEffect(() => {                                  // new text from the server, unless the user is typing
    if (!cap || Object.keys(pending.current).length) return;
    if (base.current !== cap.updated_at) { base.current = cap.updated_at; setText(cap.text || ''); setTitle(cap.title); }
  }, [cap?.updated_at]);
  if (from.error?.status === 404) return html`<div class="card"><${Empty} icon="scan-text" title="Cette capture n’existe plus"><${Button} onClick=${() => go('capture')}>Retour à la capture intelligente<//><//></div>`;
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${560} />`}>${() => {
    const busy = isBusy(cap.status), pdf = async () => { await flush(); const { document_id } = await api.post(`captures/${id}/pdf`, { include_image: image }); toast.ok('PDF créé', { label: 'Ouvrir', run: () => openDocument(document_id) }); openDocument(document_id); };
    return html`<div class="toolbar"><${Button} kind="ghost" icon="arrow-left" onClick=${() => go('capture')}>Captures<//><${Status} value=${cap.status} /><span class="muted small num">${fmtWhen(cap.captured_at)}</span><span class="grow" /><span class="small muted" role="status">${{ saved: '', editing: 'Modification', saving: 'Enregistrement', failed: 'Non enregistré' }[saved]}</span>
        ${cap.document_id && html`<${Button} icon="file-text" onClick=${() => openDocument(cap.document_id)}>Voir le PDF<//>`}<${ActionButton} kind="primary" icon="file-check-2" run=${pdf} disabled=${busy || !(text || '').trim()}>${cap.document_id ? 'Mettre à jour le PDF' : 'Créer le PDF'}<//><${Button} kind="ghost" icon="ellipsis" tip="Plus" onClick=${(e) => captureMenu(e, cap, (gone) => (gone ? go('capture') : from.reload()))} /></div>
      ${cap.status === 'error' && html`<div class="notice error" style="margin-bottom:14px"><${Icon} name="circle-alert" /><span class="grow">${cap.error}</span><${ActionButton} size="small" icon="rotate-cw" run=${() => api.post(`captures/${id}/process`)}>Relire<//></div>`}
      <div class="review"><section class="card review-image"><header class="row"><${Segmented} label="Image" value=${view} onChange=${setView} options=${[{ value: 'board', label: 'Tableau' }, { value: 'original', label: 'Original' }]} /><span class="grow" /><${Button} size="small" icon="scan" disabled=${busy} onClick=${() => openModal(({ close }) => html`<${Corners} cap=${cap} close=${close} />`, { title: 'Coins du tableau', size: 'wide' })}>Ajuster les coins<//></header>
          <div class="picture-box"><img src=${api.url(`captures/${id}/${view}?v=${encodeURIComponent(cap.corrected_path || '')}`)} alt="Tableau capturé" /></div>
          <p class="small muted">${busy ? 'Lecture du tableau en cours.' : cap.board_found === 1 ? 'Le tableau a été trouvé et redressé.' : cap.board_found === 2 ? 'Redressé d’après vos coins.' : 'Aucun bord de tableau trouvé : la photo entière est utilisée. Ajustez les coins si besoin.'}</p></section>
        <section class="card pad stack"><${Field} label="Titre"><${Input} value=${title} onValue=${(v) => edit('title', v)} /><//>
          <div class="field"><span class="field-label">Cours</span><${CourseSelect} value=${cap.subject_id} onChange=${(subject_id) => attempt(async () => { await api.patch(`captures/${id}`, { subject_id }); await from.reload(); })} />
            <div class="row"><${ClassHint} item=${cap} />${cap.class_method === 'manual' && cap.class_locked ? html`<span class="small muted">Choisi par vous</span>` : null}<span class="grow" /><${ActionButton} size="small" kind="ghost" icon="sparkles" run=${() => api.post(`captures/${id}/classify`)} tip="D’après l’emploi du temps et le texte">Classer automatiquement<//></div></div>
          <${Field} label="Texte du tableau" hint=${cap.ocr_engine ? `Lu par ${cap.ocr_engine}. Corrigez-le avant de créer le PDF.` : 'Markdown et formules entre signes $ acceptés.'}>${busy ? html`<div class="skeleton" style="height:320px" />` : html`<textarea class="input board-text" dir="auto" value=${text ?? ''} onInput=${(e) => edit('text', e.target.value)} placeholder="Aucun texte lu. Écrivez-le ici, ou relancez la lecture." />`}<//>
          <div class="row between"><div class="row"><${Toggle} label="Ajouter la photo du tableau au PDF" value=${image} onChange=${setImage} /><span class="small">Ajouter la photo du tableau au PDF</span></div><${ActionButton} size="small" kind="ghost" icon="scan-text" disabled=${busy} run=${async () => { await flush(); await api.post(`captures/${id}/process`); }}>Relire<//></div></section></div>`;
  }}<//>`;
}
export default ({ id, query }) => (id ? html`<${Review} id=${id} key=${id} />` : html`<${CapturePage} query=${query} />`);
