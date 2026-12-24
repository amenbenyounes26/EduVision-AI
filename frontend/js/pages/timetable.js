// Weekly and daily calendar, class editor, import with review.
import { html, useState, useEffect, useRef, api, useData, go, uploadFile, courses, DAYS, isoDay, addDays, mondayOf, toDate, fmtDay, minutes, plural } from '../core.js';
import { Icon, Button, ActionButton, Load, Empty, Skeleton, Segmented, Select, CourseSelect, Field, Input, openModal, openMenu, confirm, attempt, toast, useSubmit, DropArea, pickFiles, Badge, cx, Toggle } from '../ui.js';
import { editCourse } from './courses.js';

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const TYPES = '.png,.jpg,.jpeg,.webp,.pdf,.csv,.ics';
const DAY_OPTIONS = DAYS.map((label, value) => ({ value, label }));

function editClass(entry) {
  openModal(({ close }) => {
    const [f, setF] = useState({ subject_id: null, weekday: 0, start_time: '08:00', end_time: '10:00', room: '', teacher: '', group_name: '', notes: '', ...Object.fromEntries(Object.entries(entry).map(([k, v]) => [k, v ?? ''])) });
    const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
    const [run, busy, error] = useSubmit(async () => {
      if (!f.subject_id) throw Object.assign(new Error('Choose a course'), { status: 400 });
      const data = Object.fromEntries(['subject_id', 'weekday', 'start_time', 'end_time', 'room', 'teacher', 'group_name', 'notes'].map((k) => [k, f[k]]));
      const r = entry.id ? await api.put(`timetable/${entry.id}`, data) : await api.post('timetable', data);
      close();
      if (r.overlaps.length) toast.info(`Saved. It overlaps with ${r.overlaps.map((o) => o.name).join(', ')}.`); else toast.ok('Class saved');
    });
    return html`<form onSubmit=${run}><div class="modal-body"><div class="form-grid"><${Field} label="Course" wide><div class="row"><${CourseSelect} value=${f.subject_id || null} none=${false} onChange=${set('subject_id')} /><${Button} icon="plus" tip="New course" onClick=${() => editCourse(null, (c) => { set('subject_id')(c.id); })} /></div><//>
        <${Field} label="Day" wide><${Select} value=${f.weekday} options=${DAY_OPTIONS} onChange=${set('weekday')} /><//><${Field} label="Starts"><${Input} type="time" required value=${f.start_time} onValue=${set('start_time')} /><//><${Field} label="Ends"><${Input} type="time" required value=${f.end_time} onValue=${set('end_time')} /><//>
        <${Field} label="Room"><${Input} value=${f.room} onValue=${set('room')} /><//><${Field} label="Professor"><${Input} value=${f.teacher} onValue=${set('teacher')} /><//><${Field} label="Group or section"><${Input} value=${f.group_name} onValue=${set('group_name')} /><//><${Field} label="Notes"><${Input} value=${f.notes} onValue=${set('notes')} /><//></div>
        ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
      <footer class="modal-foot">${entry.id && html`<${Button} kind="danger" icon="trash-2" onClick=${async () => { if (await confirm({ title: 'Delete this class every week?', text: 'To skip a single date, use “Cancel this date” instead.' }) && await attempt(() => api.del(`timetable/${entry.id}`), 'Class deleted')) close(); }}>Delete<//><span class="grow" />`}<${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>Save<//></footer></form>`;
  }, { title: entry.id ? 'Edit weekly class' : 'New weekly class' });
}

function moveClass(c) {
  openModal(({ close }) => {
    const [f, setF] = useState({ new_date: c.date, start_time: c.start_time, end_time: c.end_time, room: c.room || '' }), set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
    const [run, busy, error] = useSubmit(async () => { await api.post(`timetable/${c.id}/change`, { kind: 'moved', date: c.original_date || c.date, ...f }); close(); toast.ok('Class moved for this date only'); });
    return html`<form onSubmit=${run}><div class="modal-body"><p>Only the class of ${fmtDay(c.original_date || c.date)} changes.</p><div class="form-grid"><${Field} label="New date" wide><${Input} type="date" required value=${f.new_date} onValue=${set('new_date')} /><//><${Field} label="Starts"><${Input} type="time" required value=${f.start_time} onValue=${set('start_time')} /><//><${Field} label="Ends"><${Input} type="time" required value=${f.end_time} onValue=${set('end_time')} /><//>
      <${Field} label="Room" wide error=${error}><${Input} value=${f.room} onValue=${set('room')} /><//></div></div><footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>Move class<//></footer></form>`;
  }, { title: `Move ${c.subject_name}`, size: 'narrow' });
}
/** The calendar shows the changed values; the editor needs the weekly ones. */
const weekly = async (c) => { const { slots } = await api.get(`courses/${c.subject_id}`); editClass(slots.find((s) => s.id === c.id) || c); };
const classMenu = (e, c) => openMenu(e, [{ label: 'Edit weekly class', icon: 'pencil', run: () => attempt(() => weekly(c)) }, { label: 'Open course', icon: 'library', run: () => go('courses/' + c.subject_id) }, null,
  c.change !== 'cancelled' && { label: 'Move this date', icon: 'calendar-clock', run: () => moveClass(c) },
  !c.change && { label: 'Cancel this date', icon: 'calendar-x-2', run: () => attempt(() => api.post(`timetable/${c.id}/change`, { kind: 'cancelled', date: c.date }), 'Class cancelled for this date') },
  c.change && { label: 'Undo the change', icon: 'undo-2', run: () => attempt(() => api.del(`timetable/changes/${c.exception_id}`), 'Back to the weekly timetable') }], { title: `${c.subject_name}, ${fmtDay(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}` });

// ------------------------------------------------------------ calendar
/** Side by side columns for overlapping classes. */
function arrange(list) {
  const out = [];
  let group = [], end = -1;
  const close = () => { const n = Math.max(0, ...group.map((g) => g.col + 1)); group.forEach((g) => out.push({ ...g, cols: n })); group = []; };
  [...list].sort((a, b) => minutes(a.start_time) - minutes(b.start_time)).forEach((c) => {
    if (minutes(c.start_time) >= end) close();
    const used = group.filter((g) => minutes(g.end_time) > minutes(c.start_time)).map((g) => g.col);
    let col = 0; while (used.includes(col)) col += 1;
    group.push({ ...c, col }); end = Math.max(end, minutes(c.end_time));
  });
  close();
  return out;
}

function Calendar({ days, classes }) {
  const box = useRef(), [now, setNow] = useState(new Date()), px = 62;
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 20000); return () => clearInterval(t); }, []);
  const from = Math.min(8, ...classes.map((c) => Math.floor(minutes(c.start_time) / 60))), to = Math.max(18, ...classes.map((c) => Math.ceil(minutes(c.end_time) / 60)));
  const m = now.getHours() * 60 + now.getMinutes(), y = (t) => ((t - from * 60) / 60) * px;
  useEffect(() => { if (days.some((d) => isoDay(d) === isoDay(new Date()))) box.current.scrollTop = Math.max(0, y(m) - 160); }, []);
  const create = (e, d) => { if (e.target !== e.currentTarget) return; const at = Math.floor((e.offsetY / px) * 2) * 30 + from * 60; editClass({ weekday: (d.getDay() + 6) % 7, start_time: hhmm(at), end_time: hhmm(Math.min(at + 90, 1439)) }); };
  return html`<div class="card calendar" ref=${box} style=${`--days:${days.length};--hour:${px}px`}><div class="cal-head"><span />${days.map((d) => html`<div key=${isoDay(d)} class=${isoDay(d) === isoDay(now) ? 'today' : ''}><span>${DAYS[(d.getDay() + 6) % 7].slice(0, days.length > 1 ? 3 : 9)}</span><b class="num">${d.getDate()}</b></div>`)}</div>
    <div class="cal-body" style=${`height:${(to - from) * px}px`}><div class="cal-hours num">${Array.from({ length: to - from }, (_, i) => html`<span style=${`top:${i * px}px`}>${i ? `${String(from + i).padStart(2, '0')}:00` : ''}</span>`)}</div>
      ${days.map((d) => { const day = isoDay(d), today = day === isoDay(now); return html`<div class=${cx('cal-day', today && 'today')} key=${day} onDblClick=${(e) => create(e, d)} data-day=${day}>
        ${arrange(classes.filter((c) => c.date === day)).map((c) => { const live = today && c.change !== 'cancelled' && minutes(c.start_time) <= m && m < minutes(c.end_time), h = y(minutes(c.end_time)) - y(minutes(c.start_time)); return html`<button type="button" key=${c.id + '-' + c.start_time} class=${cx('cal-class', c.change === 'cancelled' && 'cancelled', live && 'current', h < 46 && 'short')} style=${`--c:${c.color};top:${y(minutes(c.start_time))}px;height:${h - 3}px;left:${(c.col / c.cols) * 100}%;width:calc(${100 / c.cols}% - 4px)`}
          onClick=${(e) => classMenu(e, c)} onContextMenu=${(e) => classMenu(e, c)}><strong>${c.subject_name}</strong><span class="num">${c.start_time} to ${c.end_time}</span><span>${[c.room, c.teacher_name, c.group_name].filter(Boolean).join(', ')}</span>${c.change && html`<em>${c.change === 'moved' ? 'Moved' : 'Cancelled'}</em>`}${live && html`<em>In progress</em>`}</button>`; })}
        ${today && m >= from * 60 && m <= to * 60 && html`<i class="now" style=${`top:${y(m)}px`} />`}</div>`; })}</div></div>`;
}

// ------------------------------------------------------------ import
const PROBLEM = { subject: 'name', time: 'time', day: 'day' };
function Review({ found, close }) {
  const [rows, setRows] = useState(() => found.entries.map((e, i) => ({ ...e, key: i }))), [replace, setReplace] = useState(false);
  const set = (key, changes) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...changes } : r)));
  const wrong = (r) => [!r.subject.trim() && 'subject', r.weekday === null && 'day', (!r.start_time || !r.end_time || r.end_time <= r.start_time) && 'time'].filter(Boolean);
  const bad = rows.filter((r) => wrong(r).length).length;
  const [run, busy, error] = useSubmit(async () => { const { added } = await api.post(`timetable/import/${found.import_id}`, { entries: rows, replace }); close(); toast.ok(added ? `${plural(added, 'class', 'classes')} added` : 'These classes were already in the timetable'); });
  return html`<form onSubmit=${run}><div class="modal-body"><p>Check what was read before adding it. Every cell can be corrected.</p>
      ${found.uncertain.length > 0 && html`<div class="notice warn"><${Icon} name="triangle-alert" /><span>Hard to read: ${found.uncertain.join('; ')}</span></div>`}
      <div class="import-table"><div class="import-row head"><span>Course</span><span>Day</span><span>Start</span><span>End</span><span>Room</span><span>Professor</span><span>Group</span><span /></div>
        ${rows.map((r) => { const w = wrong(r); return html`<div class="import-row" key=${r.key}><${Input} aria-label="Course" class=${cx('input', w.includes('subject') && 'bad')} value=${r.subject} onValue=${(subject) => set(r.key, { subject })} /><${Select} class=${w.includes('day') && 'bad'} label="Day" value=${r.weekday} options=${DAY_OPTIONS} onChange=${(weekday) => set(r.key, { weekday })} />
          ${['start_time', 'end_time'].map((k) => html`<input key=${k} type="time" aria-label=${k === 'start_time' ? 'Start' : 'End'} class=${cx('input', w.includes('time') && 'bad')} value=${r[k]} onInput=${(e) => set(r.key, { [k]: e.target.value })} />`)}${['room', 'teacher', 'group'].map((k) => html`<${Input} key=${k} aria-label=${k} value=${r[k]} onValue=${(v) => set(r.key, { [k]: v })} />`)}<${Button} size="small" kind="ghost" icon="x" tip="Remove" onClick=${() => setRows((l) => l.filter((x) => x.key !== r.key))} /></div>`; })}</div>
      <div class="row between"><${Button} size="small" icon="plus" onClick=${() => setRows((l) => [...l, { key: Math.random(), subject: '', weekday: 0, start_time: '08:00', end_time: '10:00', room: '', teacher: '', group: '' }])}>Add a row<//><div class="row"><span class="small">Replace the current timetable</span><${Toggle} label="Replace the current timetable" value=${replace} onChange=${setReplace} /></div></div>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
    <footer class="modal-foot">${bad > 0 && html`<span class="field-error grow">${plural(bad, 'row')} to correct</span>`}<${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy} disabled=${!rows.length || bad > 0}>Add ${plural(rows.length, 'class', 'classes')}<//></footer></form>`;
}

function importTimetable(first) {
  openModal(({ close }) => {
    const [found, setFound] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const send = async ([file]) => { if (!file) return; setBusy(true); setError(''); try { setFound(await uploadFile('timetable/import', file)); } catch (e) { setError(e.message); } setBusy(false); };
    useEffect(() => { if (first) send([first]); }, []);
    if (found) return html`<${Review} found=${found} close=${close} />`;
    return html`<div class="modal-body"><${DropArea} onFiles=${send} label="Drop your timetable"><div class="dropzone">${busy ? html`<span class="spinner big" /><h3>Reading your timetable</h3><p class="muted">A photo or a PDF can take up to a minute.</p>` : html`<span class="empty-icon"><${Icon} name="calendar-plus" size=${26} /></span><h3>Drop your timetable here</h3><p class="muted">A photo, a screenshot, a PDF, a CSV table or a calendar file (.ics)</p><${Button} kind="primary" onClick=${async () => send(await pickFiles(TYPES, false))}>Choose a file<//>`}</div><//>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>`;
  }, { title: 'Import timetable', size: 'wide' });
}

export default function Timetable({ query }) {
  const [monday, setMonday] = useState(mondayOf(new Date())), [view, setView] = useState(innerWidth < 760 ? 'day' : 'week'), [day, setDay] = useState((new Date().getDay() + 6) % 7);
  const from = useData(`timetable?start=${isoDay(monday)}`, ['timetable', 'courses']);
  useEffect(() => { if (query.import) { history.replaceState(null, '', '#/timetable'); importTimetable(); } }, [query.import]);
  const step = (n) => { if (view === 'week') setMonday(addDays(monday, 7 * n)); else { const d = addDays(monday, day + n); setMonday(mondayOf(d)); setDay((d.getDay() + 6) % 7); } };
  const today = () => { setMonday(mondayOf(new Date())); setDay((new Date().getDay() + 6) % 7); };
  const label = view === 'day' ? fmtDay(addDays(monday, day)) : `${fmtDay(monday, { day: 'numeric', month: 'short' })} to ${fmtDay(addDays(monday, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return html`<${DropArea} onFiles=${([f]) => importTimetable(f)} label="Drop to import this timetable" class="timetable"><div class="toolbar"><${Button} icon="chevron-left" tip=${view === 'week' ? 'Previous week' : 'Previous day'} onClick=${() => step(-1)} /><${Button} onClick=${today}>Today<//><${Button} icon="chevron-right" tip=${view === 'week' ? 'Next week' : 'Next day'} onClick=${() => step(1)} /><h2 class="num">${label}</h2><span class="grow" />
      <${Segmented} label="View" value=${view} onChange=${setView} options=${[{ value: 'week', label: 'Week' }, { value: 'day', label: 'Day' }]} /><${Button} icon="upload" onClick=${() => importTimetable()}>Import<//><${Button} kind="primary" icon="plus" onClick=${() => editClass({ weekday: view === 'day' ? day : 0 })}>Add class<//></div>
    <${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${560} />`}>${({ classes, upcoming }) => {
      const weekend = classes.some((c) => toDate(c.date).getDay() === 0) ? 7 : 6, days = view === 'day' ? [addDays(monday, day)] : Array.from({ length: weekend }, (_, i) => addDays(monday, i));
      if (!classes.length && !upcoming.length && !courses.get().some((c) => c.slots)) return html`<div class="card"><${Empty} icon="calendar-days" title="Your timetable is empty" text="Import a photo or a file of your timetable, or add classes by hand. EduVision then files each capture in the class it was taken in."><${Button} kind="primary" icon="upload" onClick=${() => importTimetable()}>Import timetable<//><${Button} icon="plus" onClick=${() => editClass({})}>Add class<//><//></div>`;
      return html`<div class="timetable-body"><${Calendar} key=${view} days=${days} classes=${classes} /><aside class="card pad upcoming"><h3>Upcoming</h3>${upcoming.length ? upcoming.map((c) => html`<div class="upcoming-item" key=${c.id + c.date} style=${`--c:${c.color}`}><strong>${c.subject_name}</strong><span class="small muted num">${fmtDay(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}, ${c.start_time} to ${c.end_time}</span>${(c.room || c.teacher_name) && html`<span class="small muted">${[c.room, c.teacher_name].filter(Boolean).join(', ')}</span>`}</div>`) : html`<p class="muted small">Nothing in the next seven days.</p>`}
        <p class="small muted tip-line">Double-click an empty slot to add a class. Click a class to move or cancel one date.</p></aside></div>`;
    }}<//><//>`;
}
