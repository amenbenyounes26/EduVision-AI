// 3D Classroom Studio: classrooms, editor (library, hierarchy, properties), virtual camera and IoT recording.
import { html, useState, useEffect, useRef, useMemo, api, go, useData, device, settings, courses, uploadFile, fmtWhen, fmtSize, fmtDuration, plural, setLeaveGuard, clamp, ONLINE } from '../core.js';
import { Icon, Button, ActionButton, Load, Empty, Skeleton, Failed, Segmented, Select, SearchBox, Field, Input, Toggle, DropArea, openMenu, openModal, promptText, confirm, attempt, toast, pickFiles, useSubmit, hasDialog, cx } from '../ui.js';
import { isDark, useElapsed } from '../shell.js';
import { camera, startRecording, stopRecording, watchCamera, openCamera } from '../camera.js';
import { LiveVideo } from './capture.js';
import { TYPES, DEFAULT_CAMERA, newObject, newScene, newKit, uid } from '../studio/catalog.js';
import { TestPanel, devicesOf } from '../studio/test.js';
import { board, photoLight } from '../board.js';
import { Viewport, loadModel, picture } from '../studio/viewport.js';
import { letterPixels } from '../studio/coverage.js';

export const flush = true;
const deg = (r) => Math.round((r * 1800) / Math.PI) / 10, rad = (d) => (d * Math.PI) / 180;

// ------------------------------------------------------------ list of classrooms
function Classrooms() {
  const from = useData('classrooms', []);
  const create = () => openModal(({ close }) => {
    const [name, setName] = useState('Ma salle'), [kind, setKind] = useState('furnished');
    const [run, busy, error] = useSubmit(async () => { const { id } = await api.post('classrooms', { name, scene: newScene(kind) }); close(); go('studio/' + id); });
    return html`<form onSubmit=${run}><div class="modal-body"><${Field} label="Nom" error=${error}><${Input} autofocus value=${name} onValue=${setName} onFocus=${(e) => e.target.select()} /><//><${Field} label="Commencer avec"><${Segmented} label="Commencer avec" value=${kind} onChange=${setKind} options=${[{ value: 'furnished', label: 'Salle meublée' }, { value: 'empty', label: 'Salle vide' }]} /><//></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy}>Créer la salle<//></footer></form>`;
  }, { title: 'Nouvelle salle', size: 'narrow' });
  const actions = (e, c) => openMenu(e, [{ label: 'Ouvrir', icon: 'box', run: () => go('studio/' + c.id) }, { label: 'Renommer', icon: 'pencil', run: () => promptText({ title: 'Renommer la salle', label: 'Nom', value: c.name, save: async (name) => { await api.patch('classrooms/' + c.id, { name }); from.reload(); } }) },
    { label: 'Dupliquer', icon: 'copy', run: () => attempt(async () => { const full = await api.get('classrooms/' + c.id); const { id } = await api.post('classrooms', { name: `${c.name} copie`.slice(0, 120), scene: full.scene }); if (full.thumbnail) await api.patch('classrooms/' + id, { thumbnail: full.thumbnail }); from.reload(); }) }, null,
    { label: 'Supprimer', icon: 'trash-2', danger: true, run: async () => (await confirm({ title: `Supprimer “${c.name}” ?`, text: 'Vos modèles 3D importés sont conservés.' })) && attempt(async () => { await api.del('classrooms/' + c.id); from.reload(); }, 'Salle supprimée') }]);
  return html`<div class="studio-list"><${Load} from=${from} skeleton=${html`<${Skeleton} rows=${3} height=${240} grid />`}>${({ classrooms }) => (classrooms.length ? html`<div class="toolbar"><span class="muted">${plural(classrooms.length, 'salle')}</span><span class="grow" /><${Button} kind="primary" icon="plus" onClick=${create}>Nouvelle salle<//></div>
    <div class="card-grid">${classrooms.map((c) => html`<div class="card tile" key=${c.id} onContextMenu=${(e) => actions(e, c)}><a class="cover" href=${'#/studio/' + c.id}><div class="thumb">${c.thumbnail ? html`<img src=${c.thumbnail} alt="" />` : html`<${Icon} name="box" size=${34} />`}</div><div class="tile-body"><strong class="clip">${c.name}</strong><span class="small muted num">${plural(c.objects, 'objet')}, ${fmtWhen(c.updated_at)}</span></div></a><div class="row tile-test"><${Button} size="small" icon="flask-conical" onClick=${() => go(`studio/${c.id}?test=1`)}>Tester les appareils<//></div><${Button} class="more" size="small" icon="ellipsis" tip="Plus" onClick=${(e) => actions(e, c)} /></div>`)}</div>`
    : html`<div class="card"><${Empty} icon="box" title="Aucune salle pour l’instant" text="Construisez votre salle en 3D, trouvez la meilleure place pour la caméra du tableau et importez vos propres modèles."><${Button} kind="primary" icon="plus" onClick=${create}>Nouvelle salle<//><//></div>`)}<//></div>`;
}

// ------------------------------------------------------------ models
function importModel(files, category, done) {
  const [file] = files;
  if (!file) return;
  openModal(({ close }) => {
    const [name, setName] = useState(file.name.replace(/\.glb$/i, '')), [kind, setKind] = useState(category || 'other'), [def, setDef] = useState(true);
    const [run, busy, error] = useSubmit(async () => {
      let model = await uploadFile('models', file, { name, category: kind });
      const { size } = await loadModel(model), largest = Math.max(size.x, size.y, size.z);
      const changes = { is_default: def };
      if (largest > TYPES[kind].size * 4 || largest < TYPES[kind].size / 4) { changes.scale = Number((TYPES[kind].size / largest).toPrecision(4)); toast.info(`Sa taille a été ajustée à ${TYPES[kind].size} m. Modifiez-la dans les paramètres du modèle.`); }
      model = await api.patch('models/' + model.id, changes);
      close(); done?.(model);
    });
    return html`<form onSubmit=${run}><div class="modal-body"><${Field} label="Nom" error=${error}><${Input} value=${name} onValue=${setName} /><//><${Field} label="Ce modèle est de type"><${Select} value=${kind} onChange=${setKind} options=${Object.entries(TYPES).map(([value, t]) => ({ value, label: t.label, icon: t.icon }))} /><//>
      <div class="row between"><span>L’utiliser partout pour : ${TYPES[kind].label.toLowerCase()}</span><${Toggle} label="Utiliser par défaut" value=${def} onChange=${setDef} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy}>Importer le modèle<//></footer></form>`;
  }, { title: 'Importer un modèle 3D', size: 'narrow' });
}
function editModel(model) {
  openModal(({ close }) => {
    const [f, setF] = useState({ name: model.name, category: model.category, scale: model.scale, rotation_y: model.rotation_y, is_default: !!model.is_default }), [size, setSize] = useState(null), set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
    useEffect(() => { loadModel(model).then((m) => setSize(m.size), toast.error); }, []);
    const [run, busy, error] = useSubmit(async () => { await api.patch('models/' + model.id, { ...f, scale: Number(f.scale), rotation_y: Number(f.rotation_y) }); close(); });
    const metres = size && [size.x, size.y, size.z].map((v) => (v * (Number(f.scale) || 0)).toFixed(2)).join(' x ');
    return html`<form onSubmit=${run}><div class="modal-body"><div class="form-grid"><${Field} label="Nom" wide><${Input} value=${f.name} onValue=${set('name')} /><//><${Field} label="Type"><${Select} value=${f.category} onChange=${set('category')} options=${Object.entries(TYPES).map(([value, t]) => ({ value, label: t.label }))} /><//><${Field} label="Rotation (degrés)" hint="Sa face avant doit suivre la flèche de l’axe bleu"><${Input} type="number" step="15" value=${f.rotation_y} onValue=${set('rotation_y')} /><//>
      <${Field} label="Échelle" wide hint=${metres ? `Taille réelle : ${metres} m (largeur, hauteur, profondeur)` : 'Lecture du modèle'} error=${error}><div class="row"><${Input} type="number" step="any" min="0.0001" value=${f.scale} onValue=${set('scale')} /><${Button} disabled=${!size} onClick=${() => set('scale')(Number((TYPES[f.category].size / Math.max(size.x, size.y, size.z)).toPrecision(4)))}>Taille habituelle<//></div><//></div>
      <div class="row between"><span>L’utiliser partout pour : ${TYPES[f.category].label.toLowerCase()}</span><${Toggle} label="Utiliser par défaut" value=${f.is_default} onChange=${set('is_default')} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy}>Enregistrer<//></footer></form>`;
  }, { title: 'Paramètres du modèle' });
}
const modelMenu = (e, m) => openMenu(e, [{ label: 'Paramètres', icon: 'settings-2', run: () => editModel(m) }, { label: m.is_default ? 'Ne plus utiliser par défaut' : `Utiliser partout pour : ${TYPES[m.category].label.toLowerCase()}`, icon: 'replace-all', run: () => attempt(() => api.patch('models/' + m.id, { is_default: !m.is_default })) },
  { label: 'Remplacer le fichier', icon: 'file-up', run: async () => { const [file] = await pickFiles('.glb', false); if (file) attempt(() => uploadFile(`models/${m.id}/file`, file), 'Modèle remplacé dans toutes les salles'); } }, null,
  { label: 'Supprimer', icon: 'trash-2', danger: true, run: () => attempt(async () => { const { classrooms } = await api.get(`models/${m.id}/usage`); if (await confirm({ title: `Supprimer le modèle “${m.name}” ?`, text: classrooms.length ? `Il est utilisé dans ${classrooms.join(', ')}. La forme simple intégrée prendra sa place.` : 'Il n’est utilisé dans aucune salle.' })) await api.del('models/' + m.id); }) }]);

function Picture({ model }) {
  const [src, setSrc] = useState(null);
  useEffect(() => { let alive = true; picture(model).then((url) => alive && setSrc(url), () => {}); return () => { alive = false; }; }, [model.path]);
  return src ? html`<img src=${src} alt="" draggable="false" />` : html`<span class="lib-wait"><${Icon} name=${TYPES[model.category].icon} size=${21} /></span>`;
}

function LibraryPanel({ models, add, drag }) {
  const [query, setQuery] = useState(''), match = (t) => t.toLowerCase().includes(query.toLowerCase());
  const tile = (key, icon, label, item, more) => html`<button type="button" class="lib-item" key=${key} draggable="true" onClick=${() => add(item)} onDragStart=${(e) => { drag.current = item; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', label); }} onDragEnd=${() => { drag.current = null; }} onContextMenu=${more}>${typeof icon === 'string' ? html`<${Icon} name=${icon} size=${21} />` : icon}<span class="clip" title=${label}>${label}</span></button>`;
  const own = models.filter((m) => match(m.name));
  return html`<${SearchBox} value=${query} onValue=${setQuery} placeholder="Rechercher un objet" /><div class="scroll"><div class="lib-grid">${Object.entries(TYPES).filter(([, t]) => match(t.label)).map(([type, t]) => tile(type, t.icon, t.label, { type }))}</div>
      <div class="row between panel-title"><h3>Vos modèles</h3><${Button} size="small" icon="plus" onClick=${async () => importModel(await pickFiles('.glb', false))}>Importer<//></div>
      ${own.length ? html`${Object.entries(TYPES).map(([type, t]) => [t, own.filter((m) => m.category === type)]).filter(([, list]) => list.length).map(([t, list]) => html`<h4 class="lib-kind" key=${t.label}>${t.label}</h4><div class="lib-grid">${list.map((m) => tile(m.id, html`<${Picture} model=${m} />`, m.name, { type: m.category, model_id: m.id, name: m.name }, (e) => modelMenu(e, m)))}</div>`)}<p class="small muted">Clic droit sur un modèle : taille, usage par défaut, remplacement et suppression.</p>` : html`<p class="small muted">${query ? 'Aucun modèle ne correspond.' : 'Importez ici des fichiers GLB. Un modèle peut remplacer partout la forme simple intégrée.'}</p>`}</div>`;
}

// ------------------------------------------------------------ properties
function Num({ label, value, onCommit, step = 0.1, min, max, unit }) {
  const [text, setText] = useState(null), shown = text ?? String(value);
  const commit = () => { if (text === null) return; const v = Number(text.replace(',', '.')); setText(null); if (text.trim() && isFinite(v)) onCommit(clamp(v, min ?? -1e4, max ?? 1e4)); };
  return html`<label class="num-field"><span>${label}</span><input inputmode="decimal" value=${shown} aria-label=${label} onFocus=${(e) => e.target.select()} onInput=${(e) => setText(e.target.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') commit(); if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setText(null); onCommit(clamp(Math.round((Number(shown) + (e.key === 'ArrowUp' ? step : -step)) * 1e4) / 1e4, min ?? -1e4, max ?? 1e4)); } }} />${unit && html`<i>${unit}</i>`}</label>`;
}
const Vec = ({ label, value, onCommit, step, min, unit }) => html`<div class="vec"><span>${label}</span>${['X', 'Y', 'Z'].map((a, i) => html`<${Num} key=${a} label=${a} value=${Math.round(value[i] * 1000) / 1000} step=${step} min=${min} unit=${unit} onCommit=${(v) => onCommit(value.map((x, j) => (j === i ? v : x)))} />`)}</div>`;

const ASPECTS = [{ value: 16 / 9, label: '16:9' }, { value: 4 / 3, label: '4:3' }, { value: 1, label: '1:1' }];
/** The computer's camera films in every case; the Wokwi device takes part when it is connected. */
function RecordControls() {
  const d = device.use(), { recording } = d, online = d.enabled && d.broker === 'connected' && d.device !== 'offline' && !d.device_legacy;
  return html`${recording.state !== 'idle' ? html`<${ActionButton} kind="record" icon="square" run=${stopRecording} disabled=${recording.state === 'stopping'}>${recording.state === 'starting' ? 'Annuler' : 'Arrêter l’enregistrement'}<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${() => startRecording(online ? 'iot' : 'local')}>Démarrer l’enregistrement<//>`}
    <p class="small muted">${recording.state !== 'idle' ? (recording.via === 'iot' ? 'L’appareil Wokwi et cet ordinateur enregistrent ensemble.' : 'Enregistrement avec la caméra de cet ordinateur.') : online ? 'Filme avec la caméra de cet ordinateur. L’appareil Wokwi reçoit aussi l’ordre d’enregistrer.' : 'Filme avec la caméra de cet ordinateur. Wokwi n’est pas connecté : seul l’ordinateur enregistre.'}</p>`;
}
function CameraPanel({ o, patch, coverage, objects, view }) {
  const c = { ...DEFAULT_CAMERA, ...o.camera }, set = (k) => (v) => patch({ camera: { ...c, [k]: v } }), boards = objects.filter((x) => x.type === 'whiteboard'), best = coverage?.[0];
  const aim = (board) => { const rotation = view.current.aimAt(o.id, board.id); if (rotation) patch({ rotation }); };
  return html`${!ONLINE && html`<div class="panel-title"><h3>Filmer</h3></div><${RecordControls} />`}<div class="panel-title"><h3>Vue de la caméra</h3></div><${Num} label="Champ de vision" value=${c.fov} step=${1} min=${10} max=${120} unit="°" onCommit=${set('fov')} /><input type="range" aria-label="Champ de vision" min="10" max="120" value=${c.fov} onInput=${(e) => set('fov')(Number(e.target.value))} />
    <div class="row between"><span class="small">Format de l’image</span><${Segmented} label="Format de l’image" value=${ASPECTS.find((a) => Math.abs(a.value - c.aspect) < 0.01)?.value} options=${ASPECTS} onChange=${set('aspect')} /></div><div class="vec two"><${Num} label="Portée" value=${c.range} step=${0.5} min=${0.5} max=${50} unit="m" onCommit=${set('range')} /><${Num} label="Largeur" value=${c.width} step=${160} min=${160} max=${7680} unit="px" onCommit=${set('width')} /></div>
    <${Button} icon="crosshair" disabled=${!boards.length} onClick=${(e) => (boards.length === 1 ? aim(boards[0]) : openMenu(e, boards.map((b) => ({ label: b.name, icon: 'presentation', run: () => aim(b) }))))}>Viser le tableau<//>
    ${!boards.length ? html`<p class="small muted">Ajoutez un tableau pour voir quelle partie est captée.</p>` : best && html`<div class="coverage"><div class="row between"><strong>${best.name}</strong><b class="num">${Math.round(best.fraction * 100)}%</b></div><div class="progress"><i style=${`width:${best.fraction * 100}%`} /></div>
      <p class="small">${best.fraction ? (best.cut.length ? `Non capté : ${best.cut.map((x) => ({ corner: 'un coin', left: 'le bord gauche', right: 'le bord droit', top: 'le bord haut', bottom: 'le bord bas' }[x])).join(', ')}.` : 'Tout le tableau est dans l’image.') : `${best.reason}.`}${best.hidden > 0.02 ? ` Environ ${Math.round(best.hidden * 100)} % du tableau est caché par des objets.` : ''}${best.fraction && best.reason ? ` ${best.reason}.` : ''}</p>
      <p class="small muted num">${best.distance.toFixed(1).replace('.', ',')} m de distance, ${Math.round(best.angle)}° par rapport à la face. Des lettres de 3 cm font ${Math.round(letterPixels(0.03, best.distance, c))} px de haut${letterPixels(0.03, best.distance, c) < 14 ? ', trop petit pour bien lire' : ''}.</p></div>`}
    <div class="row between"><span class="small" data-tip="Son voyant et son champ de vision deviennent rouges pendant l’enregistrement">Représente la caméra IoT</span><${Toggle} label="Représente la caméra IoT" value=${!!c.iot} onChange=${set('iot')} /></div>`;
}

function Properties({ o, objects, models, patch, room, setRoom, coverage, view, act }) {
  if (!o) return html`<div class="scroll props"><div class="panel-title"><h3>Salle</h3></div><div class="vec"><span>Taille</span><${Num} label="W" value=${room.width} step=${0.5} min=${2} max=${40} unit="m" onCommit=${(width) => setRoom({ width })} /><${Num} label="D" value=${room.depth} step=${0.5} min=${2} max=${40} unit="m" onCommit=${(depth) => setRoom({ depth })} /><${Num} label="H" value=${room.height} step=${0.1} min=${2} max=${10} unit="m" onCommit=${(height) => setRoom({ height })} /></div>
    <div class="row between"><span class="small">Murs</span><${Toggle} label="Murs" value=${room.walls} onChange=${(walls) => setRoom({ walls })} /></div><label class="field"><span class="small">Lumière</span><input type="range" min="0.2" max="2" step="0.05" value=${room.light ?? 1} onInput=${(e) => setRoom({ light: Number(e.target.value) })} /></label><p class="small muted">Sélectionnez un objet pour le modifier. Faites glisser pour tourner, clic droit pour déplacer la vue, molette pour zoomer.</p></div>`;
  const size = view.current?.size(o.id), fits = models.filter((m) => m.category === o.type), missing = o.model_id && !models.some((m) => m.id === o.model_id);
  return html`<div class="scroll props"><${Field} label="Nom"><${Input} value=${o.name} onChange=${(e) => patch({ name: e.target.value.trim() || TYPES[o.type]?.label || o.type })} onValue=${() => {}} /><//>
    <${Vec} label="Position" unit="m" value=${o.position} onCommit=${(position) => patch({ position })} /><${Vec} label="Rotation" unit="°" step=${15} value=${o.rotation.map(deg)} onCommit=${(r) => patch({ rotation: r.map(rad) })} /><${Vec} label="Échelle" step=${0.1} min=${0.01} value=${o.scale} onCommit=${(scale) => patch({ scale })} />
    ${size && html`<p class="small muted num">Occupe ${size.map((v) => v.toFixed(2)).join(' x ')} m</p>`}
    <div class="row wrap"><${Button} size="small" icon="arrow-down-to-line" onClick=${() => patch({ position: [o.position[0], 0, o.position[2]] })}>Au sol<//><${Button} size="small" icon="grid-3x3" onClick=${act.repeat}>Répéter<//><${Button} size="small" icon="scan-search" onClick=${() => view.current.focus(o.id)}>Centrer<//></div>
    <${Field} label="Modèle 3D" hint=${missing ? 'Le modèle de cet objet a été supprimé. Une forme simple est affichée.' : undefined}><${Select} value=${missing ? null : o.model_id ?? null} options=${[{ value: null, label: fits.some((m) => m.is_default) ? `Par défaut : ${fits.find((m) => m.is_default).name}` : 'Par défaut pour ce type' }, { value: 0, label: 'Forme simple' }, ...fits.map((m) => ({ value: m.id, label: m.name })), ...models.filter((m) => m.category !== o.type).map((m) => ({ value: m.id, label: m.name, hint: TYPES[m.category].label }))]} onChange=${(v) => patch({ model_id: v ?? undefined })} /><//>
    <${Button} size="small" icon="file-up" onClick=${async () => importModel(await pickFiles('.glb', false), o.type, (m) => patch({ model_id: m.id }))}>Importer un modèle<//>
    ${o.type === 'camera' && html`<${CameraPanel} o=${o} patch=${patch} coverage=${coverage} objects=${objects} view=${view} />`}</div>`;
}

function Hierarchy({ objects, selected, select, patchOf, act }) {
  const [query, setQuery] = useState(''), [editing, setEditing] = useState(null), box = useRef();
  useEffect(() => { box.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  const shown = objects.filter((o) => o.name.toLowerCase().includes(query.toLowerCase()));
  return html`<${SearchBox} value=${query} onValue=${setQuery} placeholder="Rechercher dans la salle" /><div class="scroll tree" ref=${box} role="listbox" aria-label="Objets">${shown.map((o) => html`<div key=${o.id} role="option" aria-selected=${o.id === selected} class=${cx('tree-row', o.id === selected && 'on', o.hidden && 'dim')} onContextMenu=${(e) => { select(o.id); act.menu(e, o.id); }}>
    ${editing === o.id ? html`<input class="input" autofocus ref=${(el) => el && document.activeElement !== el && el.focus()} value=${o.name} onBlur=${(e) => { setEditing(null); if (e.target.value.trim()) patchOf(o.id, { name: e.target.value.trim().slice(0, 80) }); }} onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setEditing(null); }} />`
      : html`<button type="button" class="row grow" onClick=${() => select(o.id)} onDblClick=${() => setEditing(o.id)}><${Icon} name=${TYPES[o.type]?.icon || 'box'} size=${16} /><span class="clip">${o.name}</span></button>`}
    <button type="button" class="plain" aria-label=${o.hidden ? `Afficher ${o.name}` : `Masquer ${o.name}`} onClick=${() => patchOf(o.id, { hidden: !o.hidden })}><${Icon} name=${o.hidden ? 'eye-off' : 'eye'} size=${15} /></button></div>`)}${!shown.length && html`<p class="small muted pad-text">${query ? 'Aucun objet ne correspond.' : 'La salle est vide. Ajoutez des objets depuis la bibliothèque.'}</p>`}</div>`;
}

// ------------------------------------------------------------ IoT recording
function RecordPanel({ close }) {
  const d = device.use(), cam = camera.use(), { recording } = d, elapsed = useElapsed(recording), s = settings.use();
  useEffect(watchCamera, []);
  const online = d.enabled && d.broker === 'connected' && d.device !== 'offline', active = recording.state !== 'idle';
  const step = { idle: 'Prêt', starting: recording.via === 'local' ? 'Démarrage de la caméra' : recording.device_ok ? 'Appareil prêt, démarrage de la caméra' : 'En attente de l’appareil', recording: 'Enregistrement', stopping: 'Enregistrement' }[recording.state];
  const steps = [['Broker MQTT', d.broker === 'connected', d.broker === 'error' ? d.broker_error : d.enabled ? '' : 'Désactivé dans les paramètres'], ['Appareil Wokwi', online, d.device_legacy ? 'Ancien programme' : online ? '' : 'Facultatif'], ['Caméra de cet ordinateur', cam.state === 'connected', cam.error || '']];
  return html`<aside class="card record-panel"><header class="row"><h3 class="grow">Filmer</h3><${Button} size="small" kind="ghost" icon="x" tip="Fermer" onClick=${close} /></header>
    <div class="record-video"><${LiveVideo}>${!cam.stream && html`<${Button} size="small" busy=${cam.state === 'connecting'} onClick=${() => attempt(openCamera)}>Allumer la caméra<//>`}<div class="live-status"><span class=${cx('led', recording.state === 'recording' ? 'rec' : active ? 'warn' : online && 'ok')} />${step}${recording.state === 'recording' && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//></div>
    ${steps.map(([name, ok, note]) => html`<div class="row small" key=${name}><${Icon} name=${ok ? 'circle-check' : 'circle-dashed'} size=${15} class=${ok ? 'good' : 'muted'} /><span class="grow">${name}</span><span class="muted clip">${note}</span></div>`)}
    ${recording.error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${recording.error}</span></div>`}
    <${RecordControls} />
    ${!online && html`<div class="row"><${Button} size="small" icon="external-link" onClick=${() => window.open(s['wokwi.project_url'], '_blank', 'noopener')}>Ouvrir Wokwi<//><${Button} size="small" kind="ghost" onClick=${() => go('settings/iot')}>Paramètres IoT<//></div>`}
    <p class="small muted">Vous pouvez aussi cliquer sur la caméra de la carte dans Wokwi pour démarrer et arrêter. L’image vient toujours de la caméra de cet ordinateur : celle de Wokwi n’a pas de capteur, et celle de la salle 3D sert seulement à choisir son emplacement.</p></aside>`;
}

// ------------------------------------------------------------ editor
function Editor({ id, first, models, test }) {
  const [name, setName] = useState(first.name), [scene, setScene] = useState(first.scene), [selected, setSelected] = useState(null), [saved, setSaved] = useState(true), [tool, setTool] = useState('translate'), [snap, setSnap] = useState(true), [grid, setGrid] = useState(true), [left, setLeft] = useState('library'), [record, setRecord] = useState(false), [testing, setTesting] = useState(!!test || (ONLINE && devicesOf(first.scene.objects).length > 0)), [coverage, setCoverage] = useState(null), [large, setLarge] = useState(false), [failed, setFailed] = useState(null), [, redraw] = useState(0);
  const host = useRef(), view = useRef(), drag = useRef(), state = useRef(scene), past = useRef([]), future = useRef([]), copied = useRef(), frame = useRef(), lastKey = useRef([]), s = settings.use(), d = device.use(), b = board.use();
  const chosen = scene.objects.find((o) => o.id === selected);

  /** Every change goes through here. Rapid changes of the same value (a slider) make one undo step. */
  const change = (next, key) => {
    const [k, t] = lastKey.current;
    if (!key || k !== key || Date.now() - t > 800) { past.current.push(state.current); if (past.current.length > 100) past.current.shift(); }
    lastKey.current = [key, Date.now()]; future.current = [];
    state.current = next; setScene(next); setSaved(false);
  };
  const travel = (from, to) => { const next = from.current.pop(); if (!next) return; to.current.push(state.current); lastKey.current = []; state.current = next; setScene(next); setSaved(false); };
  const undo = () => travel(past, future), redo = () => travel(future, past);
  const patchOf = (oid, data) => change({ ...state.current, objects: state.current.objects.map((o) => (o.id === oid ? { ...o, ...data } : o)) }, oid + Object.keys(data).join());
  const setRoom = (data) => change({ ...state.current, room: { ...state.current.room, ...data } }, 'room' + Object.keys(data).join());
  const unique = (base) => { const names = new Set(state.current.objects.map((o) => o.name)); if (!names.has(base)) return base; const stem = base.replace(/ \d+$/, ''); let n = 2; while (names.has(`${stem} ${n}`)) n += 1; return `${stem} ${n}`; };
  const insert = (list) => { change({ ...state.current, objects: [...state.current.objects, ...list] }); setSelected(list.at(-1).id); };
  const add = async (item, at) => {
    const model = item.model_id && models.find((m) => m.id === item.model_id), known = model && await loadModel(model).catch(() => null), { room, objects } = state.current;
    const o = newObject(item.type, item.model_id && { model_id: item.model_id }); o.name = unique(item.name || o.name); if (item.type === 'whiteboard' && !at) o.position = [0, 0.9, -room.depth / 2 + 0.06]; else if (at) o.position = [at[0], o.position[1], at[1]]; else { let x = 0; while (objects.some((q) => Math.hypot(q.position[0] - x, q.position[2]) < 0.4) && x < room.width / 2 - 0.5) x += 0.7; o.position = [Math.round(x * 10) / 10, o.position[1], 0]; }
    if (known?.mount === 'wall') { o.position[1] = known.elevation; if (!at && item.type !== 'whiteboard') o.position[2] = -room.depth / 2 + (known.size.z * model.scale) / 2 + 0.01; }
    else if (known?.mount === 'ceiling') o.position[1] = Math.max(0, room.height - known.size.y * model.scale);
    else if (known?.mount === 'surface') o.position[1] = 0.74;                       // height of the tables
    else if (known && known.size.y > 1) o.position[1] = 0;                           // stands on the floor, tripods and boards on wheels included
    insert([o]);
  };
  const addKit = () => {                                          // on the teacher's desk, or in the middle of the room
    const desk = state.current.objects.find((o) => o.type === 'teacher_desk'), [x, , z] = desk?.position || [0, 0, 0], top = desk ? view.current.size(desk.id)?.[1] || 0.75 : 0.75;
    const objects = state.current.objects.some((o) => o.camera?.iot) ? state.current.objects : state.current.objects.map((o, i, all) => (o === all.find((c) => c.type === 'camera') ? { ...o, camera: { ...DEFAULT_CAMERA, ...o.camera, iot: true }, pins: 'OV2640, 11 broches' } : o));
    change({ ...state.current, objects: [...objects, ...newKit([x, top, z])] });
  };
  const copyOf = (o, shift) => { const twin = JSON.parse(JSON.stringify(o)); return { ...twin, id: uid(), name: unique(o.name), position: twin.position.map((v, i) => v + shift[i]) }; };
  const duplicate = () => chosen && insert([copyOf(chosen, [0.5, 0, 0.5])]);
  const remove = () => { if (!chosen) return; change({ ...state.current, objects: state.current.objects.filter((o) => o.id !== selected) }); setSelected(null); };
  const repeat = () => chosen && openModal(({ close }) => {
    const [f, setF] = useState({ columns: 3, rows: 2, dx: 2.2, dz: 1.6 }), set = (k) => (v) => setF((x) => ({ ...x, [k]: v })), total = f.columns * f.rows - 1;
    const run = () => { const list = [], base = chosen.name.replace(/ \d+$/, ''); let n = 2; for (let r = 0; r < f.rows; r += 1) for (let c = 0; c < f.columns; c += 1) if (r || c) list.push({ ...copyOf(chosen, [c * f.dx, 0, r * f.dz]), name: `${base} ${n++}` }); close(); if (list.length) insert(list); };
    return html`<div class="modal-body"><p>Les copies sont placées vers la droite et vers le fond.</p><div class="vec two"><${Num} label="Colonnes" value=${f.columns} step=${1} min=${1} max=${20} onCommit=${(v) => set('columns')(Math.round(v))} /><${Num} label="Rangées" value=${f.rows} step=${1} min=${1} max=${20} onCommit=${(v) => set('rows')(Math.round(v))} /></div><div class="vec two"><${Num} label="Entre les colonnes" value=${f.dx} min=${0} unit="m" onCommit=${set('dx')} /><${Num} label="Entre les rangées" value=${f.dz} min=${0} unit="m" onCommit=${set('dz')} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" disabled=${total < 1} onClick=${run}>Ajouter ${plural(Math.max(total, 0), 'copie', 'copies')}<//></footer>`;
  }, { title: `Répéter ${chosen.name}`, size: 'narrow' });
  const act = { repeat, menu: (e, oid) => { const o = state.current.objects.find((x) => x.id === oid); openMenu(e, o ? [{ label: 'Centrer', icon: 'scan-search', hint: 'F', run: () => view.current.focus(oid) }, { label: 'Dupliquer', icon: 'copy', hint: 'Ctrl D', run: () => insert([copyOf(o, [0.5, 0, 0.5])]) }, { label: o.hidden ? 'Afficher' : 'Masquer', icon: o.hidden ? 'eye' : 'eye-off', hint: 'H', run: () => patchOf(oid, { hidden: !o.hidden }) }, null, { label: 'Supprimer', icon: 'trash-2', danger: true, hint: 'Suppr', run: () => { change({ ...state.current, objects: state.current.objects.filter((x) => x.id !== oid) }); setSelected(null); } }] : Object.entries(TYPES).map(([type, t]) => ({ label: `Ajouter ${t.label.toLowerCase()}`, icon: t.icon, run: () => add({ type }) }))); } };
  const save = async () => { const now = state.current; await api.patch('classrooms/' + id, { scene: now, thumbnail: view.current?.thumbnail() }); if (state.current === now) setSaved(true); toast.ok('Salle enregistrée'); };

  useEffect(() => {
    try {
      view.current = new Viewport(host.current, { onSelect: setSelected, onTransform: (oid, data) => patchOf(oid, data), onCoverage: setCoverage, onProblem: (m) => toast.error(new Error(m)), onMenu: (e, oid) => act.menu({ type: 'contextmenu', clientX: e.clientX, clientY: e.clientY }, oid) });
      view.current.sync(state.current, models); view.current.view('home'); view.current.tool('translate', true); redraw(1);
    } catch (error) { console.error(error); setFailed(error); }
    return () => { view.current?.dispose(); view.current = null; };
  }, []);
  useEffect(() => { view.current?.sync(scene, models); }, [scene, models]);
  useEffect(() => { view.current?.select(selected); }, [selected]);
  useEffect(() => { view.current?.tool(tool, snap); }, [tool, snap]);
  useEffect(() => { view.current?.toggleGrid(grid); }, [grid]);
  useEffect(() => { view.current?.colors(isDark(s), s['appearance.accent']); }, [s['appearance.theme'], s['appearance.accent']]);
  useEffect(() => { if (d.recording.state !== 'idle') setRecord(true); }, [d.recording.state]);
  useEffect(() => { view.current?.setRecording(d.recording.state === 'recording' || b.recording); view.current?.setBoard({ power: b.online, blue: b.recording, red: photoLight(b) }); }, [d.recording.state, b]);
  useEffect(() => {                                              // the corner picture follows its frame
    const place = () => { if (!view.current) return; if (chosen?.type !== 'camera' || chosen.hidden || !frame.current) { view.current.showView(null); return; } const a = host.current.getBoundingClientRect(), b = frame.current.getBoundingClientRect(); view.current.showView(selected, { x: b.left - a.left, y: b.top - a.top, width: b.width, height: b.height }); };
    place();
    const o = new ResizeObserver(place); o.observe(host.current); if (frame.current) o.observe(frame.current);
    return () => o.disconnect();
  }, [selected, chosen?.type, chosen?.hidden, chosen?.camera?.aspect, large]);
  useEffect(() => {
    setLeaveGuard(saved ? null : () => new Promise((resolve) => {
      let answer = false;
      openModal(({ close }) => html`<div class="modal-body"><p>“${name}” contient des modifications non enregistrées.</p></div><footer class="modal-foot"><${Button} kind="ghost" onClick=${() => { answer = true; close(); }}>Quitter sans enregistrer<//><span class="grow" /><${Button} onClick=${close}>Rester<//><${ActionButton} kind="primary" run=${async () => { await save(); answer = true; close(); }}>Enregistrer et quitter<//></footer>`, { title: 'Enregistrer la salle ?', onClose: () => resolve(answer) });
    }));
    const unload = (e) => { if (!saved) e.preventDefault(); };
    window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('beforeunload', unload); };
  }, [saved, name]);
  useEffect(() => () => setLeaveGuard(null), []);
  useEffect(() => {
    const keys = (e) => {
      if (hasDialog() || e.target.closest?.('input, textarea')) return;
      const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      const run = ctrl ? { z: e.shiftKey ? redo : undo, y: redo, s: () => attempt(save), d: duplicate, c: () => { copied.current = chosen; }, v: () => copied.current && insert([copyOf(copied.current, [0.5, 0, 0.5])]) }[k]
        : { q: () => setTool(null), w: () => setTool('translate'), e: () => setTool('rotate'), r: () => setTool('scale'), f: () => (chosen ? view.current.focus(selected) : view.current.view('home')), h: () => chosen && patchOf(selected, { hidden: !chosen.hidden }), g: () => setGrid((x) => !x), delete: remove, backspace: remove, escape: () => setSelected(null) }[k];
      if (run) { e.preventDefault(); run(); }
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  });
  const drop = (e) => { const files = [...e.dataTransfer.files]; if (files.length) { e.preventDefault(); e.stopPropagation(); const at = view.current.floorPoint(e); importModel(files, null, (m) => add({ type: m.category, model_id: m.id, name: m.name }, at)); } else if (drag.current) { e.preventDefault(); add(drag.current, view.current.floorPoint(e)); drag.current = null; } };
  return html`<div class=${cx('studio', testing && 'testing')}><header class="card studio-bar"><${Button} kind="ghost" icon="arrow-left" tip="Toutes les salles" onClick=${() => go('studio')} /><button type="button" class="studio-name clip" data-tip="Renommer" onClick=${() => promptText({ title: 'Renommer la salle', label: 'Nom', value: name, save: async (n) => { await api.patch('classrooms/' + id, { name: n }); setName(n); } })}>${name}</button><span class="small muted">${saved ? 'Enregistrée' : 'Non enregistrée'}</span><span class="grow" />
      <${Segmented} label="Outil" value=${tool} onChange=${setTool} options=${[{ value: null, icon: 'mouse-pointer-2', tip: 'Sélectionner (Q)' }, { value: 'translate', icon: 'move-3d', tip: 'Déplacer (W)' }, { value: 'rotate', icon: 'rotate-3d', tip: 'Tourner (E)' }, { value: 'scale', icon: 'scale-3d', tip: 'Redimensionner (R)' }]} />
      <${Button} kind=${cx('ghost', snap && 'on')} icon="magnet" tip="Aligner sur 10 cm et 15 degrés" onClick=${() => setSnap(!snap)} /><${Button} kind=${cx('ghost', grid && 'on')} icon="grid-3x3" tip="Grille (G)" onClick=${() => setGrid(!grid)} /><${Button} kind="ghost" icon="undo-2" tip="Annuler (Ctrl Z)" disabled=${!past.current.length} onClick=${undo} /><${Button} kind="ghost" icon="redo-2" tip="Rétablir (Ctrl Y)" disabled=${!future.current.length} onClick=${redo} />
      <${Button} kind="ghost" icon="video" tip="Vue" onClick=${(e) => openMenu(e, [['home', 'Toute la salle', 'house'], ['top', 'Vue de dessus', 'square'], ['front', 'Depuis le fond de la salle', 'presentation'], ['side', 'Vue de côté', 'panel-left']].map(([v, label, icon]) => ({ label, icon, run: () => view.current.view(v) })))} /><span class="grow" />
      <${Button} icon="flask-conical" class=${testing && 'on'} tip="Lance la simulation Wokwi des appareils de cette salle" onClick=${() => { setTesting(!testing); setRecord(false); }}>Tester<//>${!ONLINE && html`<${Button} icon="cctv" class=${record && 'on'} onClick=${() => setRecord(!record)}>${d.recording.state === 'recording' ? html`<span class="led rec inline" /> Enregistrement` : 'Filmer'}<//>`}<${ActionButton} kind="primary" icon="save" disabled=${saved} run=${save}>Enregistrer<//></header>
    <aside class="card studio-side"><${Segmented} label="Panneau" value=${left} onChange=${setLeft} options=${[{ value: 'library', label: 'Bibliothèque' }, { value: 'tree', label: 'Objets', count: scene.objects.length }]} />${left === 'library' ? html`<${LibraryPanel} models=${models} add=${add} drag=${drag} />` : html`<${Hierarchy} objects=${scene.objects} selected=${selected} select=${setSelected} patchOf=${patchOf} act=${act} />`}</aside>
    <div class="card studio-view" onDragOver=${(e) => e.preventDefault()} onDrop=${drop}><div class="canvas" ref=${host} />${failed && html`<${Empty} icon="monitor-x" title="La 3D n’est pas disponible" text=${`Le pilote graphique n’a pas pu démarrer : ${failed.message}`} />`}
      ${chosen?.type === 'camera' && !chosen.hidden && html`<div class=${cx('camera-view', large && 'large')} ref=${frame} style=${`aspect-ratio:${chosen.camera?.aspect || DEFAULT_CAMERA.aspect}`}><span>Vue de : ${chosen.name}</span><button type="button" aria-label=${large ? 'Réduire' : 'Agrandir'} onClick=${() => setLarge(!large)}><${Icon} name=${large ? 'minimize-2' : 'maximize-2'} size=${14} /></button></div>`}
      ${record && !testing && html`<${RecordPanel} close=${() => setRecord(false)} />`}${testing && html`<${TestPanel} objects=${scene.objects} select=${(oid) => { setSelected(oid); view.current.focus(oid); }} addKit=${addKit} close=${() => setTesting(false)} />`}</div>
    <aside class="card studio-side"><${Properties} key=${selected} o=${chosen} objects=${scene.objects} models=${models} patch=${(data) => patchOf(selected, data)} room=${scene.room} setRoom=${setRoom} coverage=${coverage} view=${view} act=${act} />
      ${chosen && html`<div class="row studio-actions"><${Button} size="small" icon="copy" onClick=${duplicate}>Dupliquer<//><${Button} size="small" icon=${chosen.hidden ? 'eye' : 'eye-off'} tip=${chosen.hidden ? 'Afficher' : 'Masquer'} onClick=${() => patchOf(selected, { hidden: !chosen.hidden })} /><span class="grow" /><${Button} size="small" kind="danger" icon="trash-2" onClick=${remove}>Supprimer<//></div>`}</aside></div>`;
}

function Open({ id, test }) {
  const [first, setFirst] = useState(null), [error, setError] = useState(null), models = useData('models', ['models']);
  useEffect(() => { api.get('classrooms/' + id).then((c) => { c.scene.room = { width: 8, depth: 9, height: 3, walls: true, light: 1, ...c.scene.room }; setFirst(c); }, setError); }, [id]);
  if (error || models.error) return html`<div class="card"><${Failed} error=${error || models.error} retry=${() => go('studio')} /></div>`;
  if (!first || !models.data) return html`<${Skeleton} rows=${1} height=${600} />`;
  return html`<${Editor} id=${id} first=${first} models=${models.data.models} test=${test} />`;
}
export default ({ id, query }) => (id ? html`<${Open} id=${id} key=${id} test=${query?.test} />` : html`<${Classrooms} />`);
