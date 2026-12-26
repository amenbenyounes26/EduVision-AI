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
  if (recording.state === 'recording') return ['rec', 'Recording'];
  if (recording.state === 'starting') return ['warn', 'Connecting'];
  if (recording.state === 'stopping' || cam.saving) return ['warn', 'Processing'];
  if (cam.state === 'error') return ['error', 'Error'];
  if (cam.state === 'connecting') return ['warn', 'Connecting'];
  if (last && isBusy(last)) return ['warn', 'Processing'];
  if (last === 'error') return ['error', 'Error'];
  if (last === 'completed' || last === 'review' || last === 'ready') return ['ok', 'Completed'];
  return cam.state === 'connected' ? ['ok', 'Connected'] : ['', 'Disconnected'];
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
  const shoot = async () => { setFlash(true); setTimeout(() => setFlash(false), 260); const { id } = await takePicture(); toast.ok('Picture taken. Reading the board.', { label: 'Open', run: () => go('capture/' + id) }); };
  return html`<section class="station"><div class="card station-view"><${LiveVideo}>
      ${!cam.stream && html`<div class="live-off">${cam.state === 'connecting' ? html`<span class="spinner big" /><p>Starting the camera</p>` : cam.state === 'error' ? html`<${Icon} name="camera-off" size=${32} /><p>${cam.error}</p><${ActionButton} run=${openCamera} icon="rotate-cw">Try again<//>`
        : html`<${Icon} name="camera" size=${32} /><p>The camera is off.</p><${ActionButton} kind="primary" run=${openCamera}>Turn on the camera<//>`}</div>`}
      ${flash && html`<div class="flash" />`}
      <div class="live-status"><span class=${'led ' + led} />${label}${recording.state === 'recording' && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//>
      <div class="station-controls"><${ActionButton} icon="camera" size="large" run=${shoot} disabled=${cam.state === 'connecting'}>Capture board<//>
        ${active ? html`<${ActionButton} kind="record" icon="square" run=${stopRecording} disabled=${recording.state === 'stopping'}>${recording.state === 'stopping' ? 'Saving' : 'Stop recording'}<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${() => startRecording(way)}>Start recording<//>`}
        <span class="grow" />${cam.stream && !active && html`<${Button} kind="ghost" icon="camera-off" tip="Turn off the camera" onClick=${closeCamera} />`}</div></div>
    <aside class="card pad station-side"><h3>Recording is started by</h3><${Segmented} label="Start with" value=${way} onChange=${setVia} options=${[{ value: 'local', icon: 'laptop', label: 'This computer' }, { value: 'iot', icon: 'cpu', label: 'IoT device' }]} />
      ${way === 'iot' && (!iot ? html`<div class="notice warn"><${Icon} name="unplug" /><span>${!d.enabled ? 'The IoT link is turned off.' : d.broker !== 'connected' ? d.broker_error || 'Connecting to the MQTT broker.' : 'The device is offline. Start the Wokwi simulation and wait for it to connect.'} <a href="#/settings/iot">IoT settings</a></span></div>`
        : html`<p class="small muted">The start order goes to the device. The recording begins when the device confirms it, and its buttons can also start and stop it.</p>`)}
      ${recording.error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${recording.error}</span></div>`}
      <dl class="facts"><dt>Camera</dt><dd>${cam.label || 'Not connected'}</dd><dt>Image</dt><dd class="num">${cam.size || '-'}</dd><dt>Microphone</dt><dd>${cam.stream ? (cam.mic ? 'On' : 'None') : '-'}</dd><dt>IoT device</dt><dd>${iot ? (d.device === 'recording' ? 'Recording' : 'Online') : d.enabled ? 'Offline' : 'Link off'}</dd></dl>
      <a href="#/settings/camera" class="small">Change camera or microphone</a></aside></section>`;
}

/** Online: pictures of the board are saved and read like on a computer. Videos are too large for the hosting: they stay in the page. */
function OnlineStation() {
  const cam = camera.use(), d = device.use(), [flash, setFlash] = useState(false), [shots, setShots] = useState([]), [started, setStarted] = useState(null), stop = useRef(null), mine = useRef([]);
  const elapsed = useElapsed({ state: started ? 'recording' : 'idle', started_at: started });
  useEffect(watchCamera, []);
  useEffect(() => () => { stop.current?.(); mine.current.forEach((x) => URL.revokeObjectURL(x.url)); }, []);
  const keep = (blob) => { const x = { url: URL.createObjectURL(blob), at: new Date(), name: `lecture.${blob.type.split('/')[1]}` }; mine.current.push(x); setShots((list) => [x, ...list]); };
  const shoot = async () => { setFlash(true); setTimeout(() => setFlash(false), 260); const { id } = await takePicture(); toast.ok('Picture saved. The AI is reading the board.', { label: 'Open', run: () => go('capture/' + id) }); };
  const record = async () => {
    const stream = await openCamera();
    stop.current = recordLocally(stream, (blob) => { stop.current = null; setStarted(null); keep(blob); });
    setStarted(Date.now() / 1000);
  };
  const wokwi = d.device !== 'offline', [led, label] = started ? ['rec', 'Recording'] : cam.state === 'connected' ? ['ok', 'Camera on'] : cam.state === 'connecting' ? ['warn', 'Starting'] : cam.state === 'error' ? ['error', 'Error'] : ['', 'Camera off'];
  return html`<section class="station"><div class="card station-view"><${LiveVideo}>
      ${!cam.stream && html`<div class="live-off">${cam.state === 'connecting' ? html`<span class="spinner big" /><p>Starting the camera</p>` : html`<${Icon} name=${cam.error ? 'camera-off' : 'camera'} size=${32} /><p>${cam.error || 'The camera is off.'}</p><${ActionButton} kind="primary" run=${openCamera}>${cam.error ? 'Try again' : 'Turn on the camera'}<//>`}</div>`}
      ${flash && html`<div class="flash" />`}
      <div class="live-status"><span class=${'led ' + led} />${label}${started && html`<b class="num">${fmtDuration(elapsed)}</b>`}</div><//>
      <div class="station-controls"><${ActionButton} icon="camera" size="large" run=${shoot} disabled=${cam.state === 'connecting'}>Capture board<//>
        ${started ? html`<${Button} kind="record" icon="square" onClick=${() => stop.current?.()}>Stop recording<//>` : html`<${ActionButton} kind="record" icon="circle-dot" run=${record} disabled=${cam.state === 'connecting'}>Record video<//>`}<${Button} icon="mic" disabled=${!!started} onClick=${() => openVoice()}>Voice message<//>
        <span class="grow" />${cam.stream && !started && html`<${Button} kind="ghost" icon="camera-off" tip="Turn off the camera" onClick=${closeCamera} />`}</div></div>
    <aside class="card pad station-side"><h3>Camera of this computer</h3>
      <p class="small muted">Pictures and voice messages are saved in your space and read by the AI. Videos stay in this page: download the ones you want to keep.</p>
      <dl class="facts"><dt>Wokwi</dt><dd><span class=${cx('led', wokwi && 'ok')} style="display:inline-block;margin-right:7px" />${wokwi ? 'Connected' : 'Offline'}</dd><dt>Camera</dt><dd>${cam.label || 'Not connected'}</dd><dt>Image</dt><dd class="num">${cam.size || '-'}</dd><dt>Microphone</dt><dd>${cam.stream ? (cam.mic ? 'On' : 'None') : '-'}</dd></dl>
      <a class="small" href=${settings.get()['wokwi.project_url']} target="_blank" rel="noopener">Open the Wokwi simulation</a></aside></section>
    ${shots.length > 0 && html`<div class="section"><div class="toolbar"><h2>Videos of this visit</h2></div><div class="card-grid">${shots.map((x) => html`<div class="card pad stack" key=${x.url}>
      <video src=${x.url} controls playsInline style="width:100%;border-radius:10px" />
      <div class="row between"><span class="small muted">${fmtWhen(x.at)}</span><a class="small" href=${x.url} download=${x.name}>Download</a></div></div>`)}</div></div>`}`;
}

const FILTERS = { all: () => true, review: (c) => c.status === 'review', busy: (c) => isBusy(c.status) || c.status === 'received', done: (c) => c.status === 'completed', error: (c) => c.status === 'error' };
function CapturePage({ query }) {
  const from = useData('captures', ['captures', 'courses']), [filter, setFilter] = useState(query.filter || 'all');
  useEffect(() => { if (query.filter) setFilter(query.filter); }, [query.filter]);
  const add = (files) => { const media = files.filter((f) => MEDIA_TYPES.includes('.' + f.name.split('.').pop().toLowerCase())), images = files.filter((f) => !media.includes(f)); if (images.length) uploadCaptures(images, { source: 'upload' }); if (media.length) uploadLectures(media); };
  const list = from.data?.captures || [], first = list[0], count = (k) => list.filter(FILTERS[k]).length;
  const latest = first && { status: first.status, recent: Date.now() - new Date(first.updated_at) < 90000 };
  return html`<${DropArea} onFiles=${add} label="Drop whiteboard pictures or lecture files">${ONLINE ? html`<${OnlineStation} />` : html`<${Station} latest=${latest} />`}
    <div class="section"><div class="toolbar"><h2>Captures</h2><${Segmented} label="Filter" value=${filter} onChange=${setFilter} options=${[{ value: 'all', label: 'All' }, { value: 'review', label: 'To review', count: count('review') }, { value: 'busy', label: 'In progress', count: count('busy') }, { value: 'done', label: 'PDF created' }, { value: 'error', label: 'Failed', count: count('error') }]} /><span class="grow" /><${Button} icon="image-plus" onClick=${async () => add(await pickFiles(IMAGE_TYPES))}>Add pictures<//></div>
      <${Load} from=${from} skeleton=${html`<${Skeleton} rows=${4} height=${230} grid />`}>${() => { const shown = list.filter(FILTERS[filter]); return shown.length ? html`<div class="card-grid">${shown.map((c) => html`<${CaptureCard} key=${c.id} cap=${c} />`)}</div>` : html`<div class="card"><${Empty} icon="scan-text" title=${list.length ? 'No capture in this list' : 'No whiteboard captured yet'} text=${list.length ? '' : 'Point the camera at the board and press “Capture board”, or drop a picture here. The board is straightened, read, and filed in the current class.'} /></div>`; }}<//></div><//>`;
}

// ------------------------------------------------------------ corners
function Corners({ cap, close }) {
  const box = useRef(), [size, setSize] = useState(null), [points, setPoints] = useState(null), names = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
  const [run, busy, error] = useSubmit(async () => { await api.post(`captures/${cap.id}/corners`, { corners: points }); close(); });
  const loaded = (e) => { const w = e.target.naturalWidth, h = e.target.naturalHeight; setSize([w, h]); setPoints(cap.corners || [[w * 0.08, h * 0.08], [w * 0.92, h * 0.08], [w * 0.92, h * 0.92], [w * 0.08, h * 0.92]]); };
  const set = (i, x, y) => setPoints((p) => p.map((q, j) => (j === i ? [clamp(x, 0, size[0]), clamp(y, 0, size[1])] : q)));
  const drag = (i) => (e) => { e.preventDefault(); e.target.setPointerCapture(e.pointerId); const r = box.current.getBoundingClientRect(); e.target.onpointermove = (m) => set(i, ((m.clientX - r.left) / r.width) * size[0], ((m.clientY - r.top) / r.height) * size[1]); e.target.onpointerup = () => { e.target.onpointermove = null; }; };
  const keys = (i) => (e) => { const s = size[0] / (e.shiftKey ? 40 : 250), to = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key]; if (to) { e.preventDefault(); set(i, points[i][0] + to[0], points[i][1] + to[1]); } };
  return html`<div class="fill"><div class="modal-body"><p>Drag the four corners onto the corners of the board.</p><div class="corners"><div ref=${box}><img src=${api.url(`captures/${cap.id}/original`)} alt="Original picture" onLoad=${loaded} draggable=${false} />
      ${points && html`<svg viewBox=${`0 0 ${size[0]} ${size[1]}`} preserveAspectRatio="none"><path d=${`M0 0H${size[0]}V${size[1]}H0ZM${points.map((p) => p.join(' ')).join('L')}Z`} fill-rule="evenodd" /><polygon points=${points.map((p) => p.join(',')).join(' ')} /></svg>${points.map((p, i) => html`<button type="button" key=${i} class="handle" aria-label=${names[i]} onPointerDown=${drag(i)} onKeyDown=${keys(i)} style=${`left:${(p[0] / size[0]) * 100}%;top:${(p[1] / size[1]) * 100}%`} />`)}`}</div></div>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
    <footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" busy=${busy} disabled=${!points} onClick=${run}>Straighten and read again<//></footer></div>`;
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
  if (from.error?.status === 404) return html`<div class="card"><${Empty} icon="scan-text" title="This capture no longer exists"><${Button} onClick=${() => go('capture')}>Back to Smart Capture<//><//></div>`;
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${560} />`}>${() => {
    const busy = isBusy(cap.status), pdf = async () => { await flush(); const { document_id } = await api.post(`captures/${id}/pdf`, { include_image: image }); toast.ok('PDF created', { label: 'Open', run: () => openDocument(document_id) }); openDocument(document_id); };
    return html`<div class="toolbar"><${Button} kind="ghost" icon="arrow-left" onClick=${() => go('capture')}>Captures<//><${Status} value=${cap.status} /><span class="muted small num">${fmtWhen(cap.captured_at)}</span><span class="grow" /><span class="small muted" role="status">${{ saved: '', editing: 'Editing', saving: 'Saving', failed: 'Not saved' }[saved]}</span>
        ${cap.document_id && html`<${Button} icon="file-text" onClick=${() => openDocument(cap.document_id)}>View PDF<//>`}<${ActionButton} kind="primary" icon="file-check-2" run=${pdf} disabled=${busy || !(text || '').trim()}>${cap.document_id ? 'Update PDF' : 'Create PDF'}<//><${Button} kind="ghost" icon="ellipsis" tip="More" onClick=${(e) => captureMenu(e, cap, (gone) => (gone ? go('capture') : from.reload()))} /></div>
      ${cap.status === 'error' && html`<div class="notice error" style="margin-bottom:14px"><${Icon} name="circle-alert" /><span class="grow">${cap.error}</span><${ActionButton} size="small" icon="rotate-cw" run=${() => api.post(`captures/${id}/process`)}>Read again<//></div>`}
      <div class="review"><section class="card review-image"><header class="row"><${Segmented} label="Picture" value=${view} onChange=${setView} options=${[{ value: 'board', label: 'Board' }, { value: 'original', label: 'Original' }]} /><span class="grow" /><${Button} size="small" icon="scan" disabled=${busy} onClick=${() => openModal(({ close }) => html`<${Corners} cap=${cap} close=${close} />`, { title: 'Board corners', size: 'wide' })}>Adjust corners<//></header>
          <div class="picture-box"><img src=${api.url(`captures/${id}/${view}?v=${encodeURIComponent(cap.corrected_path || '')}`)} alt="Captured whiteboard" /></div>
          <p class="small muted">${busy ? 'The board is being read.' : cap.board_found === 1 ? 'The board was found and straightened.' : cap.board_found === 2 ? 'Straightened from your corners.' : 'No board edge was found, so the full picture is used. Adjust the corners if needed.'}</p></section>
        <section class="card pad stack"><${Field} label="Title"><${Input} value=${title} onValue=${(v) => edit('title', v)} /><//>
          <div class="field"><span class="field-label">Course</span><${CourseSelect} value=${cap.subject_id} onChange=${(subject_id) => attempt(async () => { await api.patch(`captures/${id}`, { subject_id }); await from.reload(); })} />
            <div class="row"><${ClassHint} item=${cap} />${cap.class_method === 'manual' && cap.class_locked ? html`<span class="small muted">Chosen by you</span>` : null}<span class="grow" /><${ActionButton} size="small" kind="ghost" icon="sparkles" run=${() => api.post(`captures/${id}/classify`)} tip="Use the timetable and the text">File automatically<//></div></div>
          <${Field} label="Text of the board" hint=${cap.ocr_engine ? `Read by ${cap.ocr_engine}. Correct it before creating the PDF.` : 'Markdown and formulas between $ signs are supported.'}>${busy ? html`<div class="skeleton" style="height:320px" />` : html`<textarea class="input board-text" dir="auto" value=${text ?? ''} onInput=${(e) => edit('text', e.target.value)} placeholder="No text was read. Write it here, or read the board again." />`}<//>
          <div class="row between"><div class="row"><${Toggle} label="Add the board picture to the PDF" value=${image} onChange=${setImage} /><span class="small">Add the board picture to the PDF</span></div><${ActionButton} size="small" kind="ghost" icon="scan-text" disabled=${busy} run=${async () => { await flush(); await api.post(`captures/${id}/process`); }}>Read again<//></div></section></div>`;
  }}<//>`;
}
export default ({ id, query }) => (id ? html`<${Review} id=${id} key=${id} />` : html`<${CapturePage} query=${query} />`);
