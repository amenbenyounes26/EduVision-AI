// Overview: the day at a glance, then widgets the user can add, move, resize and remove.
import { html, useState, useEffect, useRef, useData, go, settings, saveSettings, device, courses, fmtDay, fmtWhen, fmtDuration, isoDay, addDays, toDate, minutes, plural, DAYS, clamp } from '../core.js';
import { Icon, Button, Load, Skeleton, Empty, CourseTag, Dot, Status, openMenu, attempt, toast, cx } from '../ui.js';
import { DocRow, openDocument } from '../library.js';
import { camera, takePicture } from '../camera.js';
import { openVoice } from '../voice.js';

const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
function useMinute() {
  const [value, set] = useState(nowMinutes());
  useEffect(() => { const t = setInterval(() => set(nowMinutes()), 15000); return () => clearInterval(t); }, []);
  return value;
}
const until = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

/** Today's classes on a time axis, with the current time. */
function DayRibbon({ classes, slots }) {
  const now = useMinute(), active = classes.filter((c) => c.change !== 'cancelled');
  if (!classes.length) {
    return html`<div class="ribbon-empty">${slots ? html`<${Icon} name="coffee" /><span>No class today.</span><a href="#/timetable">See the week</a>`
      : html`<${Icon} name="calendar-plus" /><span>Add your timetable and today's classes appear here. New whiteboards are then filed in the right course by themselves.</span><${Button} kind="primary" onClick=${() => go('timetable?import=1')}>Import timetable<//>`}</div>`;
  }
  const from = Math.floor((Math.min(...classes.map((c) => minutes(c.start_time))) - 20) / 60) * 60, to = Math.ceil((Math.max(...classes.map((c) => minutes(c.end_time))) + 20) / 60) * 60;
  const x = (m) => ((m - from) / (to - from)) * 100, lanes = [];
  const placed = classes.map((c) => { let lane = lanes.findIndex((end) => end <= minutes(c.start_time)); if (lane < 0) lane = lanes.length; lanes[lane] = minutes(c.end_time); return { ...c, lane }; });
  const hours = Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from + i * 60), step = hours.length > 12 ? 2 : 1;
  const current = active.find((c) => minutes(c.start_time) <= now && now < minutes(c.end_time)), next = active.find((c) => minutes(c.start_time) > now);
  return html`<div class="ribbon"><p class="ribbon-now">${current ? html`<b>${current.subject_name}</b> until ${current.end_time}${current.room ? `, ${current.room}` : ''}` : next ? html`<b>${next.subject_name}</b> in ${until(minutes(next.start_time) - now)}${next.room ? `, ${next.room}` : ''}` : 'Classes are over for today.'}</p>
    <div class="ribbon-axis" style=${`--lanes:${lanes.length}`}>${hours.map((h, i) => (i % step ? null : html`<span class="tick num" style=${`left:${x(h)}%`}>${String(h / 60).padStart(2, '0')}</span>`))}
      ${placed.map((c) => html`<a href="#/timetable" key=${c.id + c.start_time} class=${cx('block', c.change === 'cancelled' && 'cancelled', c === current && 'current', minutes(c.end_time) <= now && 'past')} style=${`--c:${c.color};left:${x(minutes(c.start_time))}%;width:${x(minutes(c.end_time)) - x(minutes(c.start_time))}%;top:${c.lane * 54}px`}
        data-tip=${`${c.start_time} to ${c.end_time}${c.room ? `, ${c.room}` : ''}${c.change ? `, ${c.change}` : ''}`}><strong class="clip">${c.subject_name}</strong><span class="clip num">${c.start_time}${c.room ? `  ${c.room}` : ''}</span></a>`)}
      ${now >= from && now <= to && html`<i class="now" style=${`left:${x(now)}%`} />`}</div></div>`;
}

// ------------------------------------------------------------ widgets
const None = ({ text, to, label }) => html`<div class="widget-none"><p>${text}</p>${to && html`<a href=${'#/' + to}>${label}</a>`}</div>`;
const dayLabel = (d) => (d === isoDay(new Date()) ? 'Today' : d === isoDay(addDays(new Date(), 1)) ? 'Tomorrow' : DAYS[(toDate(d).getDay() + 6) % 7]);

function Week() {
  const from = useData('timetable', ['timetable', 'courses']);
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${140} />`}>${({ start, classes }) => {
    if (!classes.length) return html`<${None} text="No class this week." to="timetable" label="Open the timetable" />`;
    const lo = Math.min(...classes.map((c) => minutes(c.start_time))), hi = Math.max(...classes.map((c) => minutes(c.end_time)));
    const days = classes.some((c) => toDate(c.date).getDay() === 0) ? 7 : classes.some((c) => toDate(c.date).getDay() === 6) ? 6 : 5;
    return html`<a class="mini-week" href="#/timetable" aria-label="Open the timetable">${Array.from({ length: days }, (_, i) => { const day = isoDay(addDays(toDate(start), i)); return html`<div class=${cx('mini-day', day === isoDay(new Date()) && 'today')} key=${day}><span>${DAYS[i].slice(0, 3)}</span><div>
      ${classes.filter((c) => c.date === day && c.change !== 'cancelled').map((c) => html`<i data-tip=${`${c.subject_name}, ${c.start_time} to ${c.end_time}`} style=${`--c:${c.color};top:${((minutes(c.start_time) - lo) / (hi - lo)) * 100}%;height:${((minutes(c.end_time) - minutes(c.start_time)) / (hi - lo)) * 100}%`} />`)}</div></div>`; })}</a>`;
  }}<//>`;
}

function Devices() {
  const cam = camera.use(), d = device.use();
  const rows = [['webcam', 'Camera', cam.state === 'connected' ? ['ok', cam.label || 'Connected'] : cam.state === 'error' ? ['error', cam.error] : ['', 'Off until you open Smart Capture']],
    ['cloud', 'IoT link', !d.enabled ? ['', 'Turned off'] : d.broker === 'connected' ? ['ok', 'Connected'] : d.broker === 'error' ? ['error', d.broker_error] : ['warn', 'Connecting']],
    ['cpu', 'Wokwi / ESP32', d.device !== 'offline' ? ['ok', d.device === 'recording' ? 'Recording' : d.device_legacy ? 'Online, old sketch' : 'Online'] : ['', 'Offline']]];
  return html`<div class="list">${rows.map(([icon, name, [led, text]]) => html`<a class="item" href=${name === 'Camera' ? '#/capture' : '#/settings/iot'} key=${name}><span class="item-icon"><${Icon} name=${icon} /></span><span class="grow"><strong>${name}</strong><span class="sub clip" style="display:block">${text}</span></span><span class=${'led ' + led} /></a>`)}</div>`;
}

function Progression({ data }) {
  const list = data.courses.filter((c) => c.documents);
  if (!data.courses.length) return html`<${None} text="No course yet." to="courses" label="Create a course" />`;
  if (!list.length) return html`<${None} text="Your courses have no document yet. Progress is the share of documents you marked as reviewed." />`;
  return html`<div class="stack">${list.slice(0, 7).map((c) => html`<a class="progression" href=${'#/courses/' + c.id} key=${c.id}><span class="clip">${c.name}</span><span class="small muted num">${c.reviewed} of ${c.documents} reviewed</span><div class="progress"><i style=${`width:${(c.reviewed / c.documents) * 100}%;background:${c.color}`} /></div></a>`)}</div>`;
}

const Quick = () => html`<div class="quick">${[
  ['camera', 'Capture whiteboard', () => attempt(async () => { const { id } = await takePicture(); go('capture/' + id); })], ['mic', 'Record a voice message', () => openVoice()],
  ['message-circle-more', 'Ask the assistant', () => go('assistant')], ['upload', 'Add a lecture file', () => go('recordings?add=1')]].map(([icon, label, run]) => html`<button type="button" key=${label} onClick=${run}><${Icon} name=${icon} size=${21} /><span>${label}</span></button>`)}</div>`;

const WIDGETS = {
  quick: { title: 'Quick access', icon: 'zap', size: 4, view: Quick },
  upcoming: { title: 'Upcoming classes', icon: 'clock', size: 4, to: 'timetable', view: ({ data }) => (data.upcoming.length ? html`<div class="list">${data.upcoming.slice(0, 5).map((c) => html`<a class="item" href="#/timetable" key=${c.id + c.date}><${Dot} color=${c.color} /><span class="grow"><strong class="clip">${c.subject_name}</strong><span class="sub">${[c.room, c.teacher_name].filter(Boolean).join(', ') || 'No room given'}</span></span><span class="small muted num">${dayLabel(c.date)}, ${c.start_time}</span></a>`)}</div>` : html`<${None} text="Nothing in the next seven days." to="timetable" label="Edit the timetable" />`) },
  week: { title: 'This week', icon: 'calendar-days', size: 4, to: 'timetable', view: Week },
  boards: { title: 'Recent whiteboards', icon: 'scan-text', size: 8, to: 'capture', view: ({ data }) => (data.captures.length ? html`<div class="strip">${data.captures.map((c) => html`<a href=${'#/capture/' + c.id} key=${c.id}><div class="thumb"><img loading="lazy" src=${`/api/v2/captures/${c.id}/thumb?v=${c.status}`} alt="" /></div><strong class="clip">${c.title}</strong><div class="row between"><${CourseTag} id=${c.subject_id} />${c.status !== 'completed' && html`<${Status} value=${c.status} />`}</div></a>`)}</div>` : html`<${None} text="Pictures of the board appear here, straightened and readable." to="capture" label="Open Smart Capture" />`) },
  lectures: { title: 'Recent lectures', icon: 'audio-lines', size: 4, to: 'recordings', view: ({ data }) => (data.recordings.length ? html`<div class="list">${data.recordings.slice(0, 5).map((r) => html`<a class="item" href=${'#/recordings/' + r.id} key=${r.id}><span class="item-icon"><${Icon} name=${r.kind === 'video' ? 'video' : 'audio-lines'} /></span><span class="grow"><strong class="clip">${r.title}</strong><span class="sub num">${fmtWhen(r.recorded_at)}${r.duration ? `, ${fmtDuration(r.duration)}` : ''}</span></span>${r.status !== 'ready' && html`<${Status} value=${r.status} />`}</a>`)}</div>` : html`<${None} text="No lecture yet." to="recordings" label="Add a recording" />`) },
  documents: { title: 'Recent documents', icon: 'file-text', size: 4, to: 'documents', view: ({ data }) => (data.documents.length ? html`<div class="list">${data.documents.slice(0, 5).map((d) => html`<button type="button" class="item" key=${d.id} onClick=${() => openDocument(d.id)}><span class="item-icon"><${Icon} name="file-text" /></span><span class="grow"><strong class="clip">${d.title}</strong><span class="sub num">${fmtWhen(d.created_at)}</span></span></button>`)}</div>` : html`<${None} text="PDFs made from your whiteboards appear here." />`) },
  summaries: { title: 'AI summaries', icon: 'sparkles', size: 4, view: ({ data }) => (data.summaries.length ? html`<div class="list">${data.summaries.map((s) => html`<a class="item" href=${`#/recordings/${s.id}?tab=summary`} key=${s.id}><span class="grow"><strong class="clip">${s.title}</strong><span class="sub two-lines">${s.summary.replace(/[#*_`$|>-]+/g, ' ').replace(/\s+/g, ' ')}</span></span></a>`)}</div>` : html`<${None} text="A summary is written after each recorded lecture." />`) },
  progress: { title: 'Course progress', icon: 'chart-no-axes-column', size: 4, to: 'courses', view: Progression },
  devices: { title: 'Devices', icon: 'plug-zap', size: 4, view: Devices },
};
const DEFAULT = ['quick', 'upcoming', 'week', 'boards', 'devices', 'lectures', 'progress', 'summaries'].map((id) => ({ id, size: WIDGETS[id].size }));
const SIZES = [4, 6, 8, 12], SIZE_NAMES = { 4: 'Small', 6: 'Medium', 8: 'Large', 12: 'Full width' };

function Widget({ item, data, editing, change, remove, drag }) {
  const def = WIDGETS[item.id], View = def.view, box = useRef();
  const resize = (e) => {
    e.preventDefault();
    const start = e.clientX, col = box.current.parentElement.clientWidth / 12, from = item.size;
    let size = from;
    const move = (m) => { const want = from + (m.clientX - start) / col; size = SIZES.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a)); change({ ...item, size }, false); };
    const up = () => { removeEventListener('pointermove', move); change({ ...item, size }, true); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up, { once: true });
  };
  return html`<section ref=${box} class=${cx('card widget', editing && 'editing', drag.over === item.id && 'over')} style=${`--span:${item.size}`} draggable=${editing} aria-label=${def.title}
    onDragStart=${(e) => { drag.start(item.id); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd=${drag.end} onDragOver=${(e) => { if (drag.active()) { e.preventDefault(); drag.hover(item.id); } }} onDrop=${(e) => { e.preventDefault(); drag.drop(item.id); }}
    onContextMenu=${(e) => openMenu(e, [...SIZES.map((s) => ({ label: SIZE_NAMES[s], icon: 'scaling', checked: s === item.size, run: () => change({ ...item, size: s }, true) })), null, { label: 'Remove', icon: 'x', run: remove }])}>
    <header>${editing ? html`<${Icon} name="grip-vertical" size=${16} />` : null}<h3 class="grow">${def.title}</h3>
      ${editing ? html`<${Button} size="small" kind="ghost" icon="x" tip="Remove" onClick=${remove} />` : def.to && html`<a class="plain" href=${'#/' + def.to} aria-label=${`Open ${def.title}`} data-tip="Open"><${Icon} name="chevron-right" /></a>`}</header>
    <div class="widget-body" inert=${editing}><${View} data=${data} /></div>${editing && html`<span class="resize" onPointerDown=${resize} data-tip="Drag to resize" />`}</section>`;
}

function Widgets({ data }) {
  const s = settings.use(), saved = (s['dashboard.layout'] || DEFAULT).filter((w) => WIDGETS[w.id]), [draft, setDraft] = useState(null), [editing, setEditing] = useState(false), [over, setOver] = useState(null), dragged = useRef();
  const layout = draft || saved;
  const store = (next) => { setDraft(next); attempt(() => saveSettings({ 'dashboard.layout': next })).then(() => setDraft(null)); };
  const missing = Object.keys(WIDGETS).filter((id) => !layout.some((w) => w.id === id));
  const drag = { over, active: () => !!dragged.current, start: (id) => { dragged.current = id; }, end: () => { dragged.current = null; setOver(null); }, hover: setOver, drop: (target) => {
    const from = layout.findIndex((w) => w.id === dragged.current), to = layout.findIndex((w) => w.id === target);
    drag.end();
    if (from < 0 || from === to) return;
    const next = [...layout]; next.splice(to, 0, ...next.splice(from, 1)); store(next);
  } };
  return html`<div class="section-head section"><h2 class="grow">Your workspace</h2>
      ${editing && html`<${Button} size="small" icon="rotate-ccw" kind="ghost" onClick=${() => store(DEFAULT)}>Default<//><${Button} size="small" icon="plus" disabled=${!missing.length} onClick=${(e) => openMenu(e, missing.map((id) => ({ label: WIDGETS[id].title, icon: WIDGETS[id].icon, run: () => store([...layout, { id, size: WIDGETS[id].size }]) })))}>Add widget<//>`}
      <${Button} size="small" kind=${editing ? 'primary' : 'ghost'} icon=${editing ? 'check' : 'layout-dashboard'} onClick=${() => { setEditing(!editing); if (!editing) toast.info('Drag to move, pull the right edge to resize'); }}>${editing ? 'Done' : 'Customise'}<//></div>
    ${layout.length ? html`<div class="widgets">${layout.map((w) => html`<${Widget} key=${w.id} item=${w} data=${data} editing=${editing} drag=${drag} remove=${() => store(layout.filter((x) => x.id !== w.id))}
      change=${(next, done) => (done ? store : setDraft)(layout.map((x) => (x.id === w.id ? next : x)))} />`)}</div>` : html`<div class="card"><${Empty} icon="layout-dashboard" title="No widget" text="Choose what you want to see when you open EduVision."><${Button} onClick=${() => store(DEFAULT)}>Restore the default widgets<//><//></div>`}`;
}

export default function Overview() {
  const from = useData('dashboard', ['documents', 'captures', 'recordings', 'courses', 'timetable']), s = settings.use(), hour = new Date().getHours();
  courses.use();
  const first = (s['profile.name'] || '').split(' ')[0], hello = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${190} /><br /><${Skeleton} rows=${6} height=${220} grid />`}>${(data) => html`
    <section class="day card"><div class="row between wrap"><div><h1>${hello}${first ? `, ${first}` : ''}</h1><p class="muted">${fmtDay(new Date())}</p></div>
      ${data.to_review > 0 && html`<${Button} icon="scan-text" onClick=${() => go('capture?filter=review')}>${plural(data.to_review, 'whiteboard')} to review<//>`}</div>
      <${DayRibbon} classes=${data.today} slots=${data.slots} /></section><${Widgets} data=${data} />`}<//>`;
}
