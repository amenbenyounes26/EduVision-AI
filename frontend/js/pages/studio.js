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
    const [name, setName] = useState('My classroom'), [kind, setKind] = useState('furnished');
    const [run, busy, error] = useSubmit(async () => { const { id } = await api.post('classrooms', { name, scene: newScene(kind) }); close(); go('studio/' + id); });
    return html`<form onSubmit=${run}><div class="modal-body"><${Field} label="Name" error=${error}><${Input} autofocus value=${name} onValue=${setName} onFocus=${(e) => e.target.select()} /><//><${Field} label="Start with"><${Segmented} label="Start with" value=${kind} onChange=${setKind} options=${[{ value: 'furnished', label: 'Furnished room' }, { value: 'empty', label: 'Empty room' }]} /><//></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>Create classroom<//></footer></form>`;
  }, { title: 'New classroom', size: 'narrow' });
  const actions = (e, c) => openMenu(e, [{ label: 'Open', icon: 'box', run: () => go('studio/' + c.id) }, { label: 'Rename', icon: 'pencil', run: () => promptText({ title: 'Rename classroom', label: 'Name', value: c.name, save: async (name) => { await api.patch('classrooms/' + c.id, { name }); from.reload(); } }) },
    { label: 'Duplicate', icon: 'copy', run: () => attempt(async () => { const full = await api.get('classrooms/' + c.id); const { id } = await api.post('classrooms', { name: `${c.name} copy`.slice(0, 120), scene: full.scene }); if (full.thumbnail) await api.patch('classrooms/' + id, { thumbnail: full.thumbnail }); from.reload(); }) }, null,
    { label: 'Delete', icon: 'trash-2', danger: true, run: async () => (await confirm({ title: `Delete “${c.name}”?`, text: 'Your imported 3D models are kept.' })) && attempt(async () => { await api.del('classrooms/' + c.id); from.reload(); }, 'Classroom deleted') }]);
  return html`<div class="studio-list"><${Load} from=${from} skeleton=${html`<${Skeleton} rows=${3} height=${240} grid />`}>${({ classrooms }) => (classrooms.length ? html`<div class="toolbar"><span class="muted">${plural(classrooms.length, 'classroom')}</span><span class="grow" /><${Button} kind="primary" icon="plus" onClick=${create}>New classroom<//></div>
    <div class="card-grid">${classrooms.map((c) => html`<div class="card tile" key=${c.id} onContextMenu=${(e) => actions(e, c)}><a class="cover" href=${'#/studio/' + c.id}><div class="thumb">${c.thumbnail ? html`<img src=${c.thumbnail} alt="" />` : html`<${Icon} name="box" size=${34} />`}</div><div class="tile-body"><strong class="clip">${c.name}</strong><span class="small muted num">${plural(c.objects, 'object')}, ${fmtWhen(c.updated_at)}</span></div></a><div class="row tile-test"><${Button} size="small" icon="flask-conical" onClick=${() => go(`studio/${c.id}?test=1`)}>Test the devices<//></div><${Button} class="more" size="small" icon="ellipsis" tip="More" onClick=${(e) => actions(e, c)} /></div>`)}</div>`
    : html`<div class="card"><${Empty} icon="box" title="No classroom yet" text="Build your classroom in 3D, find the best place for the board camera, and import your own models."><${Button} kind="primary" icon="plus" onClick=${create}>New classroom<//><//></div>`)}<//></div>`;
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
      if (largest > TYPES[kind].size * 4 || largest < TYPES[kind].size / 4) { changes.scale = Number((TYPES[kind].size / largest).toPrecision(4)); toast.info(`Its size was adjusted to ${TYPES[kind].size} m. Change it in the model settings.`); }
      model = await api.patch('models/' + model.id, changes);
      close(); done?.(model);
    });
    return html`<form onSubmit=${run}><div class="modal-body"><${Field} label="Name" error=${error}><${Input} value=${name} onValue=${setName} /><//><${Field} label="This model is a"><${Select} value=${kind} onChange=${setKind} options=${Object.entries(TYPES).map(([value, t]) => ({ value, label: t.label, icon: t.icon }))} /><//>
      <div class="row between"><span>Use it for every ${TYPES[kind].label.toLowerCase()}</span><${Toggle} label="Use as default" value=${def} onChange=${setDef} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>Import model<//></footer></form>`;
  }, { title: 'Import a 3D model', size: 'narrow' });
}
function editModel(model) {
  openModal(({ close }) => {
    const [f, setF] = useState({ name: model.name, category: model.category, scale: model.scale, rotation_y: model.rotation_y, is_default: !!model.is_default }), [size, setSize] = useState(null), set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
    useEffect(() => { loadModel(model).then((m) => setSize(m.size), toast.error); }, []);
    const [run, busy, error] = useSubmit(async () => { await api.patch('models/' + model.id, { ...f, scale: Number(f.scale), rotation_y: Number(f.rotation_y) }); close(); });
    const metres = size && [size.x, size.y, size.z].map((v) => (v * (Number(f.scale) || 0)).toFixed(2)).join(' x ');
    return html`<form onSubmit=${run}><div class="modal-body"><div class="form-grid"><${Field} label="Name" wide><${Input} value=${f.name} onValue=${set('name')} /><//><${Field} label="Type"><${Select} value=${f.category} onChange=${set('category')} options=${Object.entries(TYPES).map(([value, t]) => ({ value, label: t.label }))} /><//><${Field} label="Turn (degrees)" hint="Its front must face the arrow of the blue axis"><${Input} type="number" step="15" value=${f.rotation_y} onValue=${set('rotation_y')} /><//>
      <${Field} label="Scale" wide hint=${metres ? `Real size: ${metres} m (width, height, depth)` : 'Reading the model'} error=${error}><div class="row"><${Input} type="number" step="any" min="0.0001" value=${f.scale} onValue=${set('scale')} /><${Button} disabled=${!size} onClick=${() => set('scale')(Number((TYPES[f.category].size / Math.max(size.x, size.y, size.z)).toPrecision(4)))}>Fit usual size<//></div><//></div>
      <div class="row between"><span>Use it for every ${TYPES[f.category].label.toLowerCase()}</span><${Toggle} label="Use as default" value=${f.is_default} onChange=${set('is_default')} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>Save<//></footer></form>`;
  }, { title: 'Model settings' });
}
const modelMenu = (e, m) => openMenu(e, [{ label: 'Settings', icon: 'settings-2', run: () => editModel(m) }, { label: m.is_default ? 'Stop using as default' : `Use for every ${TYPES[m.category].label.toLowerCase()}`, icon: 'replace-all', run: () => attempt(() => api.patch('models/' + m.id, { is_default: !m.is_default })) },
  { label: 'Replace the file', icon: 'file-up', run: async () => { const [file] = await pickFiles('.glb', false); if (file) attempt(() => uploadFile(`models/${m.id}/file`, file), 'Model replaced in every classroom'); } }, null,
  { label: 'Delete', icon: 'trash-2', danger: true, run: () => attempt(async () => { const { classrooms } = await api.get(`models/${m.id}/usage`); if (await confirm({ title: `Delete the model “${m.name}”?`, text: classrooms.length ? `It is used in ${classrooms.join(', ')}. The simple built-in shape will take its place.` : 'It is not used in any classroom.' })) await api.del('models/' + m.id); }) }]);

function Picture({ model }) {
  const [src, setSrc] = useState(null);
  useEffect(() => { let alive = true; picture(model).then((url) => alive && setSrc(url), () => {}); return () => { alive = false; }; }, [model.path]);
  return src ? html`<img src=${src} alt="" draggable="false" />` : html`<span class="lib-wait"><${Icon} name=${TYPES[model.category].icon} size=${21} /></span>`;
}

function LibraryPanel({ models, add, drag }) {
  const [query, setQuery] = useState(''), match = (t) => t.toLowerCase().includes(query.toLowerCase());
  const tile = (key, icon, label, item, more) => html`<button type="button" class="lib-item" key=${key} draggable="true" onClick=${() => add(item)} onDragStart=${(e) => { drag.current = item; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', label); }} onDragEnd=${() => { drag.current = null; }} onContextMenu=${more}>${typeof icon === 'string' ? html`<${Icon} name=${icon} size=${21} />` : icon}<span class="clip" title=${label}>${label}</span></button>`;
  const own = models.filter((m) => match(m.name));
  return html`<${SearchBox} value=${query} onValue=${setQuery} placeholder="Search objects" /><div class="scroll"><div class="lib-grid">${Object.entries(TYPES).filter(([, t]) => match(t.label)).map(([type, t]) => tile(type, t.icon, t.label, { type }))}</div>
      <div class="row between panel-title"><h3>Your models</h3><${Button} size="small" icon="plus" onClick=${async () => importModel(await pickFiles('.glb', false))}>Import<//></div>
      ${own.length ? html`${Object.entries(TYPES).map(([type, t]) => [t, own.filter((m) => m.category === type)]).filter(([, list]) => list.length).map(([t, list]) => html`<h4 class="lib-kind" key=${t.label}>${t.label}</h4><div class="lib-grid">${list.map((m) => tile(m.id, html`<${Picture} model=${m} />`, m.name, { type: m.category, model_id: m.id, name: m.name }, (e) => modelMenu(e, m)))}</div>`)}<p class="small muted">Right-click a model for its size, default use, replacement and removal.</p>` : html`<p class="small muted">${query ? 'No model matches.' : 'Import GLB files here. A model can take the place of the simple built-in shape everywhere at once.'}</p>`}</div>`;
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
  return html`${recording.state !== 'idle' ? html`<${ActionButton} kind="record" icon="square" run=${stopRecording} disabled=${recording.state === 'stopping'}>${recording.state === 'starting' ? 'Cancel' : 'Stop recording'}<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${() => startRecording(online ? 'iot' : 'local')}>Start recording<//>`}
    <p class="small muted">${recording.state !== 'idle' ? (recording.via === 'iot' ? 'The Wokwi device and this computer are recording together.' : 'Recording with the camera of this computer.') : online ? 'Films with the camera of this computer. The Wokwi device is told to record too.' : 'Films with the camera of this computer. Wokwi is not connected, so only the computer records.'}</p>`;
}
function CameraPanel({ o, patch, coverage, objects, view }) {
  const c = { ...DEFAULT_CAMERA, ...o.camera }, set = (k) => (v) => patch({ camera: { ...c, [k]: v } }), boards = objects.filter((x) => x.type === 'whiteboard'), best = coverage?.[0];
  const aim = (board) => { const rotation = view.current.aimAt(o.id, board.id); if (rotation) patch({ rotation }); };
  return html`${!ONLINE && html`<div class="panel-title"><h3>Record</h3></div><${RecordControls} />`}<div class="panel-title"><h3>Camera view</h3></div><${Num} label="Field of view" value=${c.fov} step=${1} min=${10} max=${120} unit="°" onCommit=${set('fov')} /><input type="range" aria-label="Field of view" min="10" max="120" value=${c.fov} onInput=${(e) => set('fov')(Number(e.target.value))} />
    <div class="row between"><span class="small">Image shape</span><${Segmented} label="Image shape" value=${ASPECTS.find((a) => Math.abs(a.value - c.aspect) < 0.01)?.value} options=${ASPECTS} onChange=${set('aspect')} /></div><div class="vec two"><${Num} label="Range" value=${c.range} step=${0.5} min=${0.5} max=${50} unit="m" onCommit=${set('range')} /><${Num} label="Width" value=${c.width} step=${160} min=${160} max=${7680} unit="px" onCommit=${set('width')} /></div>
    <${Button} icon="crosshair" disabled=${!boards.length} onClick=${(e) => (boards.length === 1 ? aim(boards[0]) : openMenu(e, boards.map((b) => ({ label: b.name, icon: 'presentation', run: () => aim(b) }))))}>Aim at whiteboard<//>
    ${!boards.length ? html`<p class="small muted">Add a whiteboard to see which part of it is captured.</p>` : best && html`<div class="coverage"><div class="row between"><strong>${best.name}</strong><b class="num">${Math.round(best.fraction * 100)}%</b></div><div class="progress"><i style=${`width:${best.fraction * 100}%`} /></div>
      <p class="small">${best.fraction ? (best.cut.length ? `Not captured: ${best.cut.map((x) => (x === 'corner' ? 'a corner' : `the ${x} edge`)).join(', ')}.` : 'The whole board is in the picture.') : `${best.reason}.`}${best.hidden > 0.02 ? ` About ${Math.round(best.hidden * 100)}% of it is hidden by objects.` : ''}${best.fraction && best.reason ? ` ${best.reason}.` : ''}</p>
      <p class="small muted num">${best.distance.toFixed(1)} m away, ${Math.round(best.angle)}° from the front. Letters of 3 cm are ${Math.round(letterPixels(0.03, best.distance, c))} px tall${letterPixels(0.03, best.distance, c) < 14 ? ', too small to read well' : ''}.</p></div>`}
    <div class="row between"><span class="small" data-tip="Its light and field of view turn red while recording">Represents the IoT camera</span><${Toggle} label="Represents the IoT camera" value=${!!c.iot} onChange=${set('iot')} /></div>`;
}

function Properties({ o, objects, models, patch, room, setRoom, coverage, view, act }) {
  if (!o) return html`<div class="scroll props"><div class="panel-title"><h3>Room</h3></div><div class="vec"><span>Size</span><${Num} label="W" value=${room.width} step=${0.5} min=${2} max=${40} unit="m" onCommit=${(width) => setRoom({ width })} /><${Num} label="D" value=${room.depth} step=${0.5} min=${2} max=${40} unit="m" onCommit=${(depth) => setRoom({ depth })} /><${Num} label="H" value=${room.height} step=${0.1} min=${2} max=${10} unit="m" onCommit=${(height) => setRoom({ height })} /></div>
    <div class="row between"><span class="small">Walls</span><${Toggle} label="Walls" value=${room.walls} onChange=${(walls) => setRoom({ walls })} /></div><label class="field"><span class="small">Light</span><input type="range" min="0.2" max="2" step="0.05" value=${room.light ?? 1} onInput=${(e) => setRoom({ light: Number(e.target.value) })} /></label><p class="small muted">Select an object to edit it. Drag to look around, right-drag to move the view, scroll to zoom.</p></div>`;
  const size = view.current?.size(o.id), fits = models.filter((m) => m.category === o.type), missing = o.model_id && !models.some((m) => m.id === o.model_id);
  return html`<div class="scroll props"><${Field} label="Name"><${Input} value=${o.name} onChange=${(e) => patch({ name: e.target.value.trim() || TYPES[o.type]?.label || o.type })} onValue=${() => {}} /><//>
    <${Vec} label="Position" unit="m" value=${o.position} onCommit=${(position) => patch({ position })} /><${Vec} label="Rotation" unit="°" step=${15} value=${o.rotation.map(deg)} onCommit=${(r) => patch({ rotation: r.map(rad) })} /><${Vec} label="Scale" step=${0.1} min=${0.01} value=${o.scale} onCommit=${(scale) => patch({ scale })} />
    ${size && html`<p class="small muted num">Takes ${size.map((v) => v.toFixed(2)).join(' x ')} m</p>`}
    <div class="row wrap"><${Button} size="small" icon="arrow-down-to-line" onClick=${() => patch({ position: [o.position[0], 0, o.position[2]] })}>On the floor<//><${Button} size="small" icon="grid-3x3" onClick=${act.repeat}>Repeat<//><${Button} size="small" icon="scan-search" onClick=${() => view.current.focus(o.id)}>Focus<//></div>
    <${Field} label="3D model" hint=${missing ? 'The model of this object was deleted. A simple shape is shown.' : undefined}><${Select} value=${missing ? null : o.model_id ?? null} options=${[{ value: null, label: fits.some((m) => m.is_default) ? `Default: ${fits.find((m) => m.is_default).name}` : 'Default for this type' }, { value: 0, label: 'Simple shape' }, ...fits.map((m) => ({ value: m.id, label: m.name })), ...models.filter((m) => m.category !== o.type).map((m) => ({ value: m.id, label: m.name, hint: TYPES[m.category].label }))]} onChange=${(v) => patch({ model_id: v ?? undefined })} /><//>
    <${Button} size="small" icon="file-up" onClick=${async () => importModel(await pickFiles('.glb', false), o.type, (m) => patch({ model_id: m.id }))}>Import a model for it<//>
    ${o.type === 'camera' && html`<${CameraPanel} o=${o} patch=${patch} coverage=${coverage} objects=${objects} view=${view} />`}</div>`;
}

function Hierarchy({ objects, selected, select, patchOf, act }) {
  const [query, setQuery] = useState(''), [editing, setEditing] = useState(null), box = useRef();
  useEffect(() => { box.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  const shown = objects.filter((o) => o.name.toLowerCase().includes(query.toLowerCase()));
  return html`<${SearchBox} value=${query} onValue=${setQuery} placeholder="Search in the room" /><div class="scroll tree" ref=${box} role="listbox" aria-label="Objects">${shown.map((o) => html`<div key=${o.id} role="option" aria-selected=${o.id === selected} class=${cx('tree-row', o.id === selected && 'on', o.hidden && 'dim')} onContextMenu=${(e) => { select(o.id); act.menu(e, o.id); }}>
    ${editing === o.id ? html`<input class="input" autofocus ref=${(el) => el && document.activeElement !== el && el.focus()} value=${o.name} onBlur=${(e) => { setEditing(null); if (e.target.value.trim()) patchOf(o.id, { name: e.target.value.trim().slice(0, 80) }); }} onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setEditing(null); }} />`
      : html`<button type="button" class="row grow" onClick=${() => select(o.id)} onDblClick=${() => setEditing(o.id)}><${Icon} name=${TYPES[o.type]?.icon || 'box'} size=${16} /><span class="clip">${o.name}</span></button>`}
    <button type="button" class="plain" aria-label=${o.hidden ? `Show ${o.name}` : `Hide ${o.name}`} onClick=${() => patchOf(o.id, { hidden: !o.hidden })}><${Icon} name=${o.hidden ? 'eye-off' : 'eye'} size=${15} /></button></div>`)}${!shown.length && html`<p class="small muted pad-text">${query ? 'No object matches.' : 'The room is empty. Add objects from the library.'}</p>`}</div>`;
}

// ------------------------------------------------------------ IoT recording
function RecordPanel({ close }) {
  const d = device.use(), cam = camera.use(), { recording } = d, elapsed = useElapsed(recording), s = settings.use();
  useEffect(watchCamera, []);
  const online = d.enabled && d.broker === 'connected' && d.device !== 'offline', active = recording.state !== 'idle';
  const step = { idle: 'Ready', starting: recording.via === 'local' ? 'Starting the camera' : recording.device_ok ? 'Device ready, starting the camera' : 'Waiting for the device', recording: 'Recording', stopping: 'Saving' }[recording.state];
  const steps = [['MQTT broker', d.broker === 'connected', d.broker === 'error' ? d.broker_error : d.enabled ? '' : 'Turned off in Settings'], ['Wokwi device', online, d.device_legacy ? 'Old sketch' : online ? '' : 'Optional'], ['Camera of this computer', cam.state === 'connected', cam.error || '']];
  return html`<aside class="card record-panel"><header class="row"><h3 class="grow">Record</h3><${Button} size="small" kind="ghost" icon="x" tip="Close" onClick=${close} /></header>
    <div class="record-video"><${LiveVideo}>${!cam.stream && html`<${Button} size="small" busy=${cam.state === 'connecting'} onClick=${() => attempt(openCamera)}>Turn on the camera<//>`}<div class="live-status"><span class=${cx('led', recording.state === 'recording' ? 'rec' : active ? 'warn' : online && 'ok')} />${step}${recording.state === 'recording' && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//></div>
    ${steps.map(([name, ok, note]) => html`<div class="row small" key=${name}><${Icon} name=${ok ? 'circle-check' : 'circle-dashed'} size=${15} class=${ok ? 'good' : 'muted'} /><span class="grow">${name}</span><span class="muted clip">${note}</span></div>`)}
    ${recording.error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${recording.error}</span></div>`}
    <${RecordControls} />
    ${!online && html`<div class="row"><${Button} size="small" icon="external-link" onClick=${() => window.open(s['wokwi.project_url'], '_blank', 'noopener')}>Open Wokwi<//><${Button} size="small" kind="ghost" onClick=${() => go('settings/iot')}>IoT settings<//></div>`}
    <p class="small muted">You can also click the camera on the board in Wokwi to start and stop. The picture always comes from this computer's camera: Wokwi's camera has no image sensor, and the one in the 3D room only plans where to place it.</p></aside>`;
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
    const objects = state.current.objects.some((o) => o.camera?.iot) ? state.current.objects : state.current.objects.map((o, i, all) => (o === all.find((c) => c.type === 'camera') ? { ...o, camera: { ...DEFAULT_CAMERA, ...o.camera, iot: true }, pins: 'OV2640, 11 pins' } : o));
    change({ ...state.current, objects: [...objects, ...newKit([x, top, z])] });
  };
  const copyOf = (o, shift) => { const twin = JSON.parse(JSON.stringify(o)); return { ...twin, id: uid(), name: unique(o.name), position: twin.position.map((v, i) => v + shift[i]) }; };
  const duplicate = () => chosen && insert([copyOf(chosen, [0.5, 0, 0.5])]);
  const remove = () => { if (!chosen) return; change({ ...state.current, objects: state.current.objects.filter((o) => o.id !== selected) }); setSelected(null); };
  const repeat = () => chosen && openModal(({ close }) => {
    const [f, setF] = useState({ columns: 3, rows: 2, dx: 2.2, dz: 1.6 }), set = (k) => (v) => setF((x) => ({ ...x, [k]: v })), total = f.columns * f.rows - 1;
    const run = () => { const list = [], base = chosen.name.replace(/ \d+$/, ''); let n = 2; for (let r = 0; r < f.rows; r += 1) for (let c = 0; c < f.columns; c += 1) if (r || c) list.push({ ...copyOf(chosen, [c * f.dx, 0, r * f.dz]), name: `${base} ${n++}` }); close(); if (list.length) insert(list); };
    return html`<div class="modal-body"><p>Copies are placed to the right and towards the back.</p><div class="vec two"><${Num} label="Columns" value=${f.columns} step=${1} min=${1} max=${20} onCommit=${(v) => set('columns')(Math.round(v))} /><${Num} label="Rows" value=${f.rows} step=${1} min=${1} max=${20} onCommit=${(v) => set('rows')(Math.round(v))} /></div><div class="vec two"><${Num} label="Between columns" value=${f.dx} min=${0} unit="m" onCommit=${set('dx')} /><${Num} label="Between rows" value=${f.dz} min=${0} unit="m" onCommit=${set('dz')} /></div></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" disabled=${total < 1} onClick=${run}>Add ${plural(Math.max(total, 0), 'copy', 'copies')}<//></footer>`;
  }, { title: `Repeat ${chosen.name}`, size: 'narrow' });
  const act = { repeat, menu: (e, oid) => { const o = state.current.objects.find((x) => x.id === oid); openMenu(e, o ? [{ label: 'Focus', icon: 'scan-search', hint: 'F', run: () => view.current.focus(oid) }, { label: 'Duplicate', icon: 'copy', hint: 'Ctrl D', run: () => insert([copyOf(o, [0.5, 0, 0.5])]) }, { label: o.hidden ? 'Show' : 'Hide', icon: o.hidden ? 'eye' : 'eye-off', hint: 'H', run: () => patchOf(oid, { hidden: !o.hidden }) }, null, { label: 'Delete', icon: 'trash-2', danger: true, hint: 'Del', run: () => { change({ ...state.current, objects: state.current.objects.filter((x) => x.id !== oid) }); setSelected(null); } }] : Object.entries(TYPES).map(([type, t]) => ({ label: `Add ${t.label.toLowerCase()}`, icon: t.icon, run: () => add({ type }) }))); } };
  const save = async () => { const now = state.current; await api.patch('classrooms/' + id, { scene: now, thumbnail: view.current?.thumbnail() }); if (state.current === now) setSaved(true); toast.ok('Classroom saved'); };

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
      openModal(({ close }) => html`<div class="modal-body"><p>“${name}” has changes that are not saved.</p></div><footer class="modal-foot"><${Button} kind="ghost" onClick=${() => { answer = true; close(); }}>Leave without saving<//><span class="grow" /><${Button} onClick=${close}>Stay<//><${ActionButton} kind="primary" run=${async () => { await save(); answer = true; close(); }}>Save and leave<//></footer>`, { title: 'Save the classroom?', onClose: () => resolve(answer) });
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
  return html`<div class=${cx('studio', testing && 'testing')}><header class="card studio-bar"><${Button} kind="ghost" icon="arrow-left" tip="All classrooms" onClick=${() => go('studio')} /><button type="button" class="studio-name clip" data-tip="Rename" onClick=${() => promptText({ title: 'Rename classroom', label: 'Name', value: name, save: async (n) => { await api.patch('classrooms/' + id, { name: n }); setName(n); } })}>${name}</button><span class="small muted">${saved ? 'Saved' : 'Not saved'}</span><span class="grow" />
      <${Segmented} label="Tool" value=${tool} onChange=${setTool} options=${[{ value: null, icon: 'mouse-pointer-2', tip: 'Select (Q)' }, { value: 'translate', icon: 'move-3d', tip: 'Move (W)' }, { value: 'rotate', icon: 'rotate-3d', tip: 'Rotate (E)' }, { value: 'scale', icon: 'scale-3d', tip: 'Scale (R)' }]} />
      <${Button} kind=${cx('ghost', snap && 'on')} icon="magnet" tip="Snap to 10 cm and 15 degrees" onClick=${() => setSnap(!snap)} /><${Button} kind=${cx('ghost', grid && 'on')} icon="grid-3x3" tip="Grid (G)" onClick=${() => setGrid(!grid)} /><${Button} kind="ghost" icon="undo-2" tip="Undo (Ctrl Z)" disabled=${!past.current.length} onClick=${undo} /><${Button} kind="ghost" icon="redo-2" tip="Redo (Ctrl Y)" disabled=${!future.current.length} onClick=${redo} />
      <${Button} kind="ghost" icon="video" tip="View" onClick=${(e) => openMenu(e, [['home', 'Whole room', 'house'], ['top', 'From above', 'square'], ['front', 'From the back of the room', 'presentation'], ['side', 'From the side', 'panel-left']].map(([v, label, icon]) => ({ label, icon, run: () => view.current.view(v) })))} /><span class="grow" />
      <${Button} icon="flask-conical" class=${testing && 'on'} tip="Runs the Wokwi simulation of the devices in this room" onClick=${() => { setTesting(!testing); setRecord(false); }}>Test<//>${!ONLINE && html`<${Button} icon="cctv" class=${record && 'on'} onClick=${() => setRecord(!record)}>${d.recording.state === 'recording' ? html`<span class="led rec inline" /> Recording` : 'Record'}<//>`}<${ActionButton} kind="primary" icon="save" disabled=${saved} run=${save}>Save<//></header>
    <aside class="card studio-side"><${Segmented} label="Panel" value=${left} onChange=${setLeft} options=${[{ value: 'library', label: 'Library' }, { value: 'tree', label: 'Objects', count: scene.objects.length }]} />${left === 'library' ? html`<${LibraryPanel} models=${models} add=${add} drag=${drag} />` : html`<${Hierarchy} objects=${scene.objects} selected=${selected} select=${setSelected} patchOf=${patchOf} act=${act} />`}</aside>
    <div class="card studio-view" onDragOver=${(e) => e.preventDefault()} onDrop=${drop}><div class="canvas" ref=${host} />${failed && html`<${Empty} icon="monitor-x" title="3D is not available" text=${`The graphics driver refused to start: ${failed.message}`} />`}
      ${chosen?.type === 'camera' && !chosen.hidden && html`<div class=${cx('camera-view', large && 'large')} ref=${frame} style=${`aspect-ratio:${chosen.camera?.aspect || DEFAULT_CAMERA.aspect}`}><span>What ${chosen.name} sees</span><button type="button" aria-label=${large ? 'Smaller' : 'Larger'} onClick=${() => setLarge(!large)}><${Icon} name=${large ? 'minimize-2' : 'maximize-2'} size=${14} /></button></div>`}
      ${record && !testing && html`<${RecordPanel} close=${() => setRecord(false)} />`}${testing && html`<${TestPanel} objects=${scene.objects} select=${(oid) => { setSelected(oid); view.current.focus(oid); }} addKit=${addKit} close=${() => setTesting(false)} />`}</div>
    <aside class="card studio-side"><${Properties} key=${selected} o=${chosen} objects=${scene.objects} models=${models} patch=${(data) => patchOf(selected, data)} room=${scene.room} setRoom=${setRoom} coverage=${coverage} view=${view} act=${act} />
      ${chosen && html`<div class="row studio-actions"><${Button} size="small" icon="copy" onClick=${duplicate}>Duplicate<//><${Button} size="small" icon=${chosen.hidden ? 'eye' : 'eye-off'} tip=${chosen.hidden ? 'Show' : 'Hide'} onClick=${() => patchOf(selected, { hidden: !chosen.hidden })} /><span class="grow" /><${Button} size="small" kind="danger" icon="trash-2" onClick=${remove}>Delete<//></div>`}</aside></div>`;
}

function Open({ id, test }) {
  const [first, setFirst] = useState(null), [error, setError] = useState(null), models = useData('models', ['models']);
  useEffect(() => { api.get('classrooms/' + id).then((c) => { c.scene.room = { width: 8, depth: 9, height: 3, walls: true, light: 1, ...c.scene.room }; setFirst(c); }, setError); }, [id]);
  if (error || models.error) return html`<div class="card"><${Failed} error=${error || models.error} retry=${() => go('studio')} /></div>`;
  if (!first || !models.data) return html`<${Skeleton} rows=${1} height=${600} />`;
  return html`<${Editor} id=${id} first=${first} models=${models.data.models} test=${test} />`;
}
export default ({ id, query }) => (id ? html`<${Open} id=${id} key=${id} test=${query?.test} />` : html`<${Classrooms} />`);
