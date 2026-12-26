// Settings. Every value is stored at once and used by the part of the application it names.
import { html, useState, useEffect, api, useData, settings, hasKey, loadSettings, saveSettings, device, fmtSize, plural, uploadFile, user, ONLINE } from '../core.js';
import { Icon, Button, ActionButton, Load, Skeleton, Segmented, Select, Toggle, Input, Field, attempt, toast, confirm, pickFiles, Badge, cx, download, openModal, useSubmit } from '../ui.js';
import { orderedPages, signOut } from '../shell.js';
import { camera, inputs, restartCamera, openCamera, watchCamera, refreshInputs } from '../camera.js';
import { LiveVideo } from './capture.js';

const SECTIONS = [['profile', 'Profile', 'user'], ['appearance', 'Appearance', 'palette'], ['camera', 'Camera', 'camera'], ['iot', 'IoT and Wokwi', 'cpu'], ['ai', 'AI', 'sparkles'], ['notifications', 'Notifications', 'bell'], ['storage', 'Storage', 'hard-drive']].filter(([k]) => !ONLINE || !['iot', 'ai', 'storage'].includes(k));
if (ONLINE) SECTIONS.push(['account', 'Account', 'user-round']);
const set = (key, value, message) => attempt(() => saveSettings({ [key]: value }), message);

const Group = ({ title, text, children }) => html`<section class="setting-group"><h2>${title}</h2>${text && html`<p class="muted">${text}</p>`}<div class="card" style=${text ? '' : 'margin-top:10px'}>${children}</div></section>`;
const Row = ({ label, hint, children, wide }) => html`<div class="setting"><div><strong>${label}</strong>${hint && html`<p class="small muted">${hint}</p>`}</div><div class=${cx('control', wide && 'wide')}>${children}</div></div>`;
const Switch = ({ k, label, hint, after }) => { const s = settings.use(); return html`<${Row} label=${label} hint=${hint}><${Toggle} label=${label} value=${s[k]} onChange=${async (v) => { await set(k, v); after?.(); }} /><//>`; };
/** Text or number stored when the user leaves the field; a refused value goes back to the previous one. */
function Text({ k, label, hint, type = 'text', placeholder, unit, scale }) {
  const s = settings.use(), [draft, setDraft] = useState(null), number = type === 'number';
  const commit = async () => { if (draft === null) return; const v = number ? Number(draft) : draft.trim(); if (v !== s[k] && !(number && (draft === '' || !isFinite(v)))) await set(k, v, 'Saved'); setDraft(null); };
  return html`<${Row} label=${label} hint=${hint}><${Input} type=${type} aria-label=${label} value=${draft ?? s[k]} placeholder=${placeholder} onValue=${setDraft} onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setDraft(null); }} />${unit && html`<span class="muted small">${unit}</span>`}<//>`;
}
const Choice = ({ k, label, hint, options, after }) => { const s = settings.use(); return html`<${Row} label=${label} hint=${hint}><${Select} label=${label} value=${s[k]} options=${options} onChange=${async (v) => { await set(k, v); after?.(); }} /><//>`; };

const Profile = () => html`<${Group} title="Profile" text="Shown in the application and used to greet you."><${Text} k="profile.name" label="Name" /><${Text} k="profile.program" label="Programme" placeholder="Computer engineering, year 2" /><${Text} k="profile.institution" label="School or university" /><//>`;

function Appearance() {
  const s = settings.use(), hidden = s['appearance.sidebar_hidden'] || [], pages = orderedPages(s);
  const move = (i, n) => { const ids = pages.map((p) => p.id), [x] = ids.splice(i, 1); ids.splice(i + n, 0, x); set('appearance.sidebar_order', ids); };
  return html`<${Group} title="Appearance"><${Row} label="Theme" wide><${Segmented} label="Theme" value=${s['appearance.theme']} onChange=${(v) => set('appearance.theme', v)} options=${[{ value: 'light', label: 'Light', icon: 'sun' }, { value: 'dark', label: 'Dark', icon: 'moon' }, { value: 'system', label: 'Same as Windows', icon: 'monitor' }]} /><//>
      <${Row} label="Accent colour" wide><div class="swatches">${['#6366f1', '#a855f7', '#4f8df5', '#2fa8c9', '#2fa88a', '#d97a4a', '#d65c8b'].map((c) => html`<button type="button" key=${c} style=${`background:${c}`} aria-label=${`Accent ${c}`} aria-pressed=${s['appearance.accent'] === c} onClick=${() => set('appearance.accent', c)} />`)}<input type="color" class="color-custom" aria-label="Another colour" data-tip="Another colour" value=${s['appearance.accent']} onChange=${(e) => set('appearance.accent', e.target.value)} /></div><//>
      <${Switch} k="appearance.reduce_motion" label="Reduce motion" hint="Removes transitions and animations" /><${Switch} k="appearance.sidebar_collapsed" label="Compact sidebar" hint="Shows icons only" /><//>
    <${Group} title="Sidebar" text="Choose the pages you see and their order. You can also drag them in the sidebar."><div class="setting-block list">${pages.map((p, i) => html`<div class="item" key=${p.id}><${Icon} name=${p.icon} /><span class="grow">${p.label}</span><${Button} size="small" kind="ghost" icon="arrow-up" tip="Move up" disabled=${!i} onClick=${() => move(i, -1)} /><${Button} size="small" kind="ghost" icon="arrow-down" tip="Move down" disabled=${i === pages.length - 1} onClick=${() => move(i, 1)} />
      <${Toggle} label=${`Show ${p.label}`} disabled=${['overview', 'settings'].includes(p.id)} value=${!hidden.includes(p.id)} onChange=${(on) => set('appearance.sidebar_hidden', on ? hidden.filter((h) => h !== p.id) : [...hidden, p.id])} /></div>`)}</div><//>`;
}

function CameraSettings() {
  const list = inputs.use(), cam = camera.use(), again = () => attempt(restartCamera), pick = (items, name) => [{ value: '', label: `Default ${name}` }, ...items.map((d) => ({ value: d.id, label: d.label }))];
  useEffect(watchCamera, []);
  useEffect(() => { refreshInputs().catch(() => {}); }, []);
  return html`<${Group} title="Camera" text="The camera of this computer supplies the pictures and videos, also when a button of the IoT device asks for them."><div class="setting-block"><div class="record-video"><${LiveVideo}>${!cam.stream && html`<div class="live-off">${cam.error && html`<p class="small">${cam.error}</p>`}<${ActionButton} size="small" run=${openCamera}>Test the camera<//></div>`}<//></div></div>
      <${Choice} k="camera.device_id" label="Camera" options=${pick(list.video, 'camera')} after=${again} /><${Choice} k="camera.resolution" label="Picture size" hint="A larger picture makes small writing easier to read" options=${[['640x480', '640 x 480'], ['1280x720', '1280 x 720 (HD)'], ['1920x1080', '1920 x 1080 (Full HD)']].map(([value, label]) => ({ value, label }))} after=${again} />
      <${Switch} k="camera.record_audio" label="Record sound" hint="Needed for transcripts and summaries" after=${again} /><${Choice} k="camera.microphone_id" label="Microphone" options=${pick(list.audio, 'microphone')} after=${again} /><//>
    <${Group} title="Whiteboard pictures"><${Switch} k="camera.auto_process" label="Read new pictures at once" hint="Otherwise they wait until you start the reading" /><${Switch} k="camera.auto_perspective" label="Find and straighten the board" /><${Switch} k="camera.board_frames" label="Look for boards in lecture videos" hint="Each different board of a video becomes a capture" /><//>`;
}

function Iot() {
  const d = device.use(), s = settings.use();
  const [led, text] = !d.enabled ? ['', 'Turned off'] : d.broker === 'connected' ? ['ok', 'Connected to the broker'] : d.broker === 'error' ? ['error', d.broker_error] : d.broker === 'disabled' ? ['warn', 'Enter a topic to connect'] : ['warn', 'Connecting'];
  return html`<${Group} title="IoT link" text="The application and the device exchange start, stop and photo orders through an MQTT broker."><${Row} label="Status" hint=${d.device_legacy ? 'The device runs the old sketch: it can send pictures requests but cannot receive orders.' : undefined} wide><div class="stack tight"><span class="row"><span class=${'led ' + led} />${text}</span><span class="row"><span class=${cx('led', d.device !== 'offline' && 'ok')} />${d.device === 'offline' ? 'Device offline' : d.device === 'recording' ? 'Device recording' : 'Device online'}</span></div><${ActionButton} size="small" disabled=${d.broker !== 'connected'} run=${async () => { const { milliseconds } = await api.post('device/test'); toast.ok(`The device answered in ${milliseconds} ms`); }}>Test<//><//>
      <${Switch} k="iot.enabled" label="Use the IoT link" /><${Text} k="iot.broker" label="MQTT broker" /><${Text} k="iot.port" label="Port" type="number" /><${Text} k="iot.topic" label="Topic" hint="Must be the same as MQTT_TOPIC in the sketch. On a public broker, anyone who knows it can send orders: keep it private." />
      <${Switch} k="iot.allow_camera" label="Let the device use the camera" hint="Its buttons may take pictures and start recordings while EduVision is open" /><${Text} k="iot.ack_timeout" label="Time allowed to answer" type="number" unit="seconds" hint="A slow simulation may need more" /><//>
    <${Group} title="Wokwi" text="The simulated ESP32 decides when to record. Its ov2640 has no image sensor, so the pictures come from this computer's camera."><${Text} k="wokwi.project_url" label="Project address" /><${Row} label="Simulation" hint="Press play in Wokwi, then wait for “Device online”" wide><${Button} size="small" icon="external-link" disabled=${!s['wokwi.project_url']} onClick=${() => window.open(s['wokwi.project_url'], '_blank', 'noopener')}>Open in the browser<//><//><//>`;
}

function Ai() {
  const ready = hasKey.use(), s = settings.use(), system = useData('system', []), [models, setModels] = useState(null);
  const check = async () => { const { models: list } = await api.get('ai/models'); setModels(list); return list; };
  useEffect(() => { if (ready) check().catch(() => {}); }, [ready]);
  const choose = (key) => [...new Set([s[key], ...(models || [])])].map((m) => ({ value: m, label: m }));
  const editKey = () => openModal(({ close }) => { const [value, setValue] = useState(''); const [run, busy, error] = useSubmit(async () => { await api.put('settings/api-key', { value }); await loadSettings(); close(); toast.ok('Key saved'); });
    return html`<form onSubmit=${run}><div class="modal-body"><p>The key is written in the .env file of this computer. It is never shown again or sent anywhere except to the AI provider.</p><${Field} label="API key" error=${error}><${Input} type="password" autocomplete="off" autofocus value=${value} onValue=${setValue} /><//></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy} disabled=${!value}>Save key<//></footer></form>`; }, { title: 'AI provider key', size: 'narrow' });
  const semantic = system.data?.search;
  return html`<${Group} title="AI provider" text="Any service compatible with the OpenAI interface. Groq is set by default. Questions, passages of your documents and unread pictures are sent to it."><${Row} label="API key" hint=${ready ? 'A key is saved in .env' : 'No key yet: the assistant, summaries and AI reading are unavailable'} wide><${Button} size="small" icon="key-round" onClick=${editKey}>${ready ? 'Replace' : 'Add key'}<//><${ActionButton} size="small" disabled=${!ready} run=${async () => toast.ok(`Connected: ${plural((await check()).length, 'model')} available`)}>Test<//><//>
      <${Text} k="ai.base_url" label="Address" /><${Choice} k="ai.model" label="Text model" hint="Assistant, summaries" options=${choose('ai.model')} /><${Choice} k="ai.vision_model" label="Vision model" hint="Reads whiteboards and timetables" options=${choose('ai.vision_model')} />
      <${Row} label="Creativity" hint="Low values stay closer to your documents"><input type="range" aria-label="Creativity" min="0" max="1" step="0.1" value=${s['ai.temperature']} onChange=${(e) => set('ai.temperature', Number(e.target.value))} /><span class="num small">${s['ai.temperature']}</span><//>
      <${Switch} k="ai.semantic_search" label="Search by meaning" hint=${`Finds passages that use other words, on this computer. The first use downloads a 120 MB model.${semantic ? ` ${semantic.embedded} of ${semantic.passages} passages are ready.` : ''}${semantic?.error ? ` Last problem: ${semantic.error}` : ''}`} after=${system.reload} /><//>
    <${Group} title="Transcription"><${Choice} k="speech.engine" label="Where" options=${[{ value: 'local', label: 'On this computer (private)' }, { value: 'cloud', label: 'AI provider (faster)' }]} />
      ${s['speech.engine'] === 'local' ? html`<${Choice} k="speech.local_model" label="Local model" hint="Larger models are more accurate and slower" options=${[['tiny', 'Tiny, fastest'], ['base', 'Base'], ['small', 'Small'], ['medium', 'Medium, most accurate']].map(([value, label]) => ({ value, label }))} />` : html`<${Text} k="speech.cloud_model" label="Cloud model" />`}<//>
    <${Load} from=${system} skeleton=${html`<${Skeleton} rows=${1} />`}>${(x) => html`<${Group} title="Tools on this computer"><${Row} label="FFmpeg" hint="Audio and video conversion"><${Badge} tone=${x.ffmpeg ? 'ok' : 'error'}>${x.ffmpeg ? 'Installed' : 'Missing'}<//><//><${Row} label="Tesseract" hint="Reads text when the AI is not available"><${Badge} tone=${x.tesseract ? 'ok' : 'warn'}>${x.tesseract ? 'Installed' : 'Missing'}<//><//><//>`}<//>`;
}

function Notifications() {
  const s = settings.use(), [allowed, setAllowed] = useState('Notification' in window ? Notification.permission : 'denied');
  return html`<${Group} title="Notifications" text="They appear under the bell and as Windows notifications when EduVision AI is open in another tab.">${allowed !== 'granted' && html`<${Row} label="Windows notifications" hint=${allowed === 'denied' ? 'Blocked for this window. They still appear under the bell.' : 'Permission is needed once'} wide>${allowed === 'default' && html`<${ActionButton} size="small" run=${async () => setAllowed(await Notification.requestPermission())}>Allow<//>`}<//>`}<${Switch} k="notifications.upcoming" label="Before a class" />${s['notifications.upcoming'] && html`<${Text} k="notifications.lead_minutes" label="How long before" type="number" unit="minutes" />`}<${Switch} k="notifications.processing" label="When a capture or a lecture is ready" /><${Switch} k="notifications.devices" label="When the IoT device connects or disconnects" /><//>`;
}

const FOLDER_NAMES = { audio: 'Audio', images: 'Pictures', videos: 'Videos', video: 'Videos', pdf: 'Created PDFs', pdfs: 'Created PDFs', documents: 'Added documents', models3d: '3D models' };
function Storage() {
  const from = useData('system', []);
  const restore = async () => { const [file] = await pickFiles('.zip', false); if (!file || !(await confirm({ title: 'Restore this backup?', text: 'It replaces the current courses, documents, recordings and settings. A safety copy of the current data is made first.', action: 'Restore' }))) return; const r = await attempt(() => uploadFile('storage/restore', file)); if (r) { toast.ok('Backup restored'); setTimeout(() => location.reload(), 900); } };
  return html`<${Load} from=${from}>${({ storage: u }) => { const total = Object.values(u.folders).reduce((a, b) => a + b, 0) + u.database + u.cache + u.backups;
    return html`<${Group} title="Space used" text=${`Everything is kept in ${u.path}`}>${Object.entries(u.folders).map(([k, v]) => html`<${Row} key=${k} label=${FOLDER_NAMES[k] || k}><span class="num muted">${fmtSize(v)}</span><//>`)}<${Row} label="Database"><span class="num muted">${fmtSize(u.database)}</span><//><${Row} label="Temporary files"><span class="num muted">${fmtSize(u.cache)}</span><${ActionButton} size="small" disabled=${!u.cache} run=${async () => { await api.post('storage/clear-cache'); await from.reload(); }}>Clear<//><//><${Row} label="Backups"><span class="num muted">${fmtSize(u.backups)}</span><//><${Row} label="Total"><strong class="num">${fmtSize(total)}</strong><span class="muted small num">${fmtSize(u.free)} free</span><//><//>
    <${Group} title="Backup" text="One ZIP file with your courses, documents, recordings and 3D classrooms. The AI key is not included."><${Row} label="Create a backup" wide><${ActionButton} size="small" icon="archive" run=${async () => { const b = await api.post('storage/backup'); toast.ok(`Backup ready (${fmtSize(b.size)})`); download(api.url('storage/backup/' + encodeURIComponent(b.name))); from.reload(); }}>Create and download<//><//><${Row} label="Restore a backup" wide><${Button} size="small" icon="archive-restore" onClick=${restore}>Choose a file<//><//><${Row} label="Search index" hint="Rebuild it if search or the assistant misses a document" wide><${ActionButton} size="small" run=${async () => { await api.post('storage/reindex'); toast.ok('The index is being rebuilt'); }}>Rebuild<//><//><//>
    <${Group} title="Largest accepted files"><${Text} k="storage.max_image_mb" label="Pictures" type="number" unit="MB" /><${Text} k="storage.max_audio_mb" label="Audio" type="number" unit="MB" /><${Text} k="storage.max_video_mb" label="Video" type="number" unit="MB" /><${Text} k="storage.max_document_mb" label="Documents" type="number" unit="MB" /><//>`; }}<//>`;
}

function Account() {
  const u = user.use();
  return html`<${Group} title="Account" text=${u.guest ? 'You are in a private guest space. It is deleted after 14 days without a visit.' : 'Your courses, documents and settings are saved in this account.'}><${Row} label=${u.guest ? 'Guest' : u.name} hint=${u.email} wide><${Button} size="small" icon="log-out" onClick=${signOut}>Sign out<//><//>
    <${Row} label="Largest file" hint="Documents, pictures and audio"><span class="num muted">4 MB</span><//><${Row} label="AI requests" hint="Reading, transcripts, summaries and the assistant"><span class="num muted">${u.guest ? 15 : 300} a day</span><//><//>`;
}

const VIEWS = { ...(ONLINE && { account: Account }), profile: Profile, appearance: Appearance, camera: CameraSettings, iot: Iot, ai: Ai, notifications: Notifications, storage: Storage };
export default function Settings({ id }) {
  const section = SECTIONS.some(([k]) => k === id) ? id : 'profile', View = VIEWS[section];
  return html`<div class="settings"><nav class="settings-nav" aria-label="Settings">${SECTIONS.map(([k, label, icon]) => html`<a key=${k} href=${'#/settings/' + k} class=${k === section ? 'on' : ''}><${Icon} name=${icon} size=${17} />${label}</a>`)}</nav><div key=${section}><${View} /></div></div>`;
}
