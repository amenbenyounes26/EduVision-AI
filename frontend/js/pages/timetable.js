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
      if (!f.subject_id) throw Object.assign(new Error('Choisissez un cours'), { status: 400 });
      const data = Object.fromEntries(['subject_id', 'weekday', 'start_time', 'end_time', 'room', 'teacher', 'group_name', 'notes'].map((k) => [k, f[k]]));
      const r = entry.id ? await api.put(`timetable/${entry.id}`, data) : await api.post('timetable', data);
      close();
      if (r.overlaps.length) toast.info(`Enregistré. Cette séance chevauche ${r.overlaps.map((o) => o.name).join(', ')}.`); else toast.ok('Séance enregistrée');
    });
    return html`<form onSubmit=${run}><div class="modal-body"><div class="form-grid"><${Field} label="Cours" wide><div class="row"><${CourseSelect} value=${f.subject_id || null} none=${false} onChange=${set('subject_id')} /><${Button} icon="plus" tip="Nouveau cours" onClick=${() => editCourse(null, (c) => { set('subject_id')(c.id); })} /></div><//>
        <${Field} label="Jour" wide><${Select} value=${f.weekday} options=${DAY_OPTIONS} onChange=${set('weekday')} /><//><${Field} label="Début"><${Input} type="time" required value=${f.start_time} onValue=${set('start_time')} /><//><${Field} label="Fin"><${Input} type="time" required value=${f.end_time} onValue=${set('end_time')} /><//>
        <${Field} label="Salle"><${Input} value=${f.room} onValue=${set('room')} /><//><${Field} label="Professeur"><${Input} value=${f.teacher} onValue=${set('teacher')} /><//><${Field} label="Groupe ou section"><${Input} value=${f.group_name} onValue=${set('group_name')} /><//><${Field} label="Notes"><${Input} value=${f.notes} onValue=${set('notes')} /><//></div>
        ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
      <footer class="modal-foot">${entry.id && html`<${Button} kind="danger" icon="trash-2" onClick=${async () => { if (await confirm({ title: 'Supprimer cette séance chaque semaine ?', text: 'Pour une seule date, utilisez plutôt “Annuler cette date”.' }) && await attempt(() => api.del(`timetable/${entry.id}`), 'Séance supprimée')) close(); }}>Supprimer<//><span class="grow" />`}<${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy}>Enregistrer<//></footer></form>`;
  }, { title: entry.id ? 'Modifier la séance hebdomadaire' : 'Nouvelle séance hebdomadaire' });
}

function moveClass(c) {
  openModal(({ close }) => {
    const [f, setF] = useState({ new_date: c.date, start_time: c.start_time, end_time: c.end_time, room: c.room || '' }), set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
    const [run, busy, error] = useSubmit(async () => { await api.post(`timetable/${c.id}/change`, { kind: 'moved', date: c.original_date || c.date, ...f }); close(); toast.ok('Séance déplacée pour cette date uniquement'); });
    return html`<form onSubmit=${run}><div class="modal-body"><p>Seule la séance du ${fmtDay(c.original_date || c.date)} change.</p><div class="form-grid"><${Field} label="Nouvelle date" wide><${Input} type="date" required value=${f.new_date} onValue=${set('new_date')} /><//><${Field} label="Début"><${Input} type="time" required value=${f.start_time} onValue=${set('start_time')} /><//><${Field} label="Fin"><${Input} type="time" required value=${f.end_time} onValue=${set('end_time')} /><//>
      <${Field} label="Salle" wide error=${error}><${Input} value=${f.room} onValue=${set('room')} /><//></div></div><footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy}>Déplacer la séance<//></footer></form>`;
  }, { title: `Déplacer ${c.subject_name}`, size: 'narrow' });
}
/** The calendar shows the changed values; the editor needs the weekly ones. */
const weekly = async (c) => { const { slots } = await api.get(`courses/${c.subject_id}`); editClass(slots.find((s) => s.id === c.id) || c); };
const classMenu = (e, c) => openMenu(e, [{ label: 'Modifier la séance hebdomadaire', icon: 'pencil', run: () => attempt(() => weekly(c)) }, { label: 'Ouvrir le cours', icon: 'library', run: () => go('courses/' + c.subject_id) }, null,
  c.change !== 'cancelled' && { label: 'Déplacer cette date', icon: 'calendar-clock', run: () => moveClass(c) },
  !c.change && { label: 'Annuler cette date', icon: 'calendar-x-2', run: () => attempt(() => api.post(`timetable/${c.id}/change`, { kind: 'cancelled', date: c.date }), 'Séance annulée pour cette date') },
  c.change && { label: 'Annuler le changement', icon: 'undo-2', run: () => attempt(() => api.del(`timetable/changes/${c.exception_id}`), 'Retour à l’emploi du temps habituel') }], { title: `${c.subject_name}, ${fmtDay(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}` });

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
          onClick=${(e) => classMenu(e, c)} onContextMenu=${(e) => classMenu(e, c)}><strong>${c.subject_name}</strong><span class="num">${c.start_time} – ${c.end_time}</span><span>${[c.room, c.teacher_name, c.group_name].filter(Boolean).join(', ')}</span>${c.change && html`<em>${c.change === 'moved' ? 'Déplacée' : 'Annulée'}</em>`}${live && html`<em>En cours</em>`}</button>`; })}
        ${today && m >= from * 60 && m <= to * 60 && html`<i class="now" style=${`top:${y(m)}px`} />`}</div>`; })}</div></div>`;
}

// ------------------------------------------------------------ import
const PROBLEM = { subject: 'name', time: 'time', day: 'day' };
function Review({ found, close }) {
  const [rows, setRows] = useState(() => found.entries.map((e, i) => ({ ...e, key: i }))), [replace, setReplace] = useState(false);
  const set = (key, changes) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...changes } : r)));
  const wrong = (r) => [!r.subject.trim() && 'subject', r.weekday === null && 'day', (!r.start_time || !r.end_time || r.end_time <= r.start_time) && 'time'].filter(Boolean);
  const bad = rows.filter((r) => wrong(r).length).length;
  const [run, busy, error] = useSubmit(async () => { const { added } = await api.post(`timetable/import/${found.import_id}`, { entries: rows, replace }); close(); toast.ok(added ? `${plural(added, 'séance ajoutée', 'séances ajoutées')}` : 'Ces séances étaient déjà dans l’emploi du temps'); });
  return html`<form onSubmit=${run}><div class="modal-body"><p>Vérifiez ce qui a été lu avant de l’ajouter. Chaque case peut être corrigée.</p>
      ${found.uncertain.length > 0 && html`<div class="notice warn"><${Icon} name="triangle-alert" /><span>Difficile à lire : ${found.uncertain.join('; ')}</span></div>`}
      <div class="import-table"><div class="import-row head"><span>Cours</span><span>Jour</span><span>Début</span><span>End</span><span>Salle</span><span>Professeur</span><span>Groupe</span><span /></div>
        ${rows.map((r) => { const w = wrong(r); return html`<div class="import-row" key=${r.key}><${Input} aria-label="Cours" class=${cx('input', w.includes('subject') && 'bad')} value=${r.subject} onValue=${(subject) => set(r.key, { subject })} /><${Select} class=${w.includes('day') && 'bad'} label="Jour" value=${r.weekday} options=${DAY_OPTIONS} onChange=${(weekday) => set(r.key, { weekday })} />
          ${['start_time', 'end_time'].map((k) => html`<input key=${k} type="time" aria-label=${k === 'start_time' ? 'Début' : 'End'} class=${cx('input', w.includes('time') && 'bad')} value=${r[k]} onInput=${(e) => set(r.key, { [k]: e.target.value })} />`)}${['room', 'teacher', 'group'].map((k) => html`<${Input} key=${k} aria-label=${k} value=${r[k]} onValue=${(v) => set(r.key, { [k]: v })} />`)}<${Button} size="small" kind="ghost" icon="x" tip="Retirer" onClick=${() => setRows((l) => l.filter((x) => x.key !== r.key))} /></div>`; })}</div>
      <div class="row between"><${Button} size="small" icon="plus" onClick=${() => setRows((l) => [...l, { key: Math.random(), subject: '', weekday: 0, start_time: '08:00', end_time: '10:00', room: '', teacher: '', group: '' }])}>Ajouter une ligne<//><div class="row"><span class="small">Remplacer l’emploi du temps actuel</span><${Toggle} label="Remplacer l’emploi du temps actuel" value=${replace} onChange=${setReplace} /></div></div>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>
    <footer class="modal-foot">${bad > 0 && html`<span class="field-error grow">${plural(bad, 'ligne à corriger', 'lignes à corriger')}</span>`}<${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy} disabled=${!rows.length || bad > 0}>Ajouter ${plural(rows.length, 'séance')}<//></footer></form>`;
}

function importTimetable(first) {
  openModal(({ close }) => {
    const [found, setFound] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const send = async ([file]) => { if (!file) return; setBusy(true); setError(''); try { setFound(await uploadFile('timetable/import', file)); } catch (e) { setError(e.message); } setBusy(false); };
    useEffect(() => { if (first) send([first]); }, []);
    if (found) return html`<${Review} found=${found} close=${close} />`;
    return html`<div class="modal-body"><${DropArea} onFiles=${send} label="Déposez votre emploi du temps"><div class="dropzone">${busy ? html`<span class="spinner big" /><h3>Lecture de votre emploi du temps</h3><p class="muted">Une photo ou un PDF peut prendre jusqu’à une minute.</p>` : html`<span class="empty-icon"><${Icon} name="calendar-plus" size=${26} /></span><h3>Déposez votre emploi du temps ici</h3><p class="muted">Une photo, une capture d’écran, un PDF, un tableau CSV ou un fichier de calendrier (.ics)</p><${Button} kind="primary" onClick=${async () => send(await pickFiles(TYPES, false))}>Choisir un fichier<//>`}</div><//>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}</div>`;
  }, { title: 'Importer l’emploi du temps', size: 'wide' });
}

export default function Timetable({ query }) {
  const [monday, setMonday] = useState(mondayOf(new Date())), [view, setView] = useState(innerWidth < 760 ? 'day' : 'week'), [day, setDay] = useState((new Date().getDay() + 6) % 7);
  const from = useData(`timetable?start=${isoDay(monday)}`, ['timetable', 'courses']);
  useEffect(() => { if (query.import) { history.replaceState(null, '', '#/timetable'); importTimetable(); } }, [query.import]);
  const step = (n) => { if (view === 'week') setMonday(addDays(monday, 7 * n)); else { const d = addDays(monday, day + n); setMonday(mondayOf(d)); setDay((d.getDay() + 6) % 7); } };
  const today = () => { setMonday(mondayOf(new Date())); setDay((new Date().getDay() + 6) % 7); };
  const label = view === 'day' ? fmtDay(addDays(monday, day)) : `${fmtDay(monday, { day: 'numeric', month: 'short' })} – ${fmtDay(addDays(monday, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return html`<${DropArea} onFiles=${([f]) => importTimetable(f)} label="Déposez pour importer cet emploi du temps" class="timetable"><div class="toolbar"><${Button} icon="chevron-left" tip=${view === 'week' ? 'Semaine précédente' : 'Jour précédent'} onClick=${() => step(-1)} /><${Button} onClick=${today}>Aujourd’hui<//><${Button} icon="chevron-right" tip=${view === 'week' ? 'Semaine suivante' : 'Jour suivant'} onClick=${() => step(1)} /><h2 class="num">${label}</h2><span class="grow" />
      <${Segmented} label="Affichage" value=${view} onChange=${setView} options=${[{ value: 'week', label: 'Semaine' }, { value: 'day', label: 'Jour' }]} /><${Button} icon="upload" onClick=${() => importTimetable()}>Importer<//><${Button} kind="primary" icon="plus" onClick=${() => editClass({ weekday: view === 'day' ? day : 0 })}>Ajouter une séance<//></div>
    <${Load} from=${from} skeleton=${html`<${Skeleton} rows=${1} height=${560} />`}>${({ classes, upcoming }) => {
      const weekend = classes.some((c) => toDate(c.date).getDay() === 0) ? 7 : 6, days = view === 'day' ? [addDays(monday, day)] : Array.from({ length: weekend }, (_, i) => addDays(monday, i));
      if (!classes.length && !upcoming.length && !courses.get().some((c) => c.slots)) return html`<div class="card"><${Empty} icon="calendar-days" title="Votre emploi du temps est vide" text="Importez une photo ou un fichier de votre emploi du temps, ou ajoutez les séances à la main. EduVision classe ensuite chaque capture dans la séance où elle a été prise."><${Button} kind="primary" icon="upload" onClick=${() => importTimetable()}>Importer l’emploi du temps<//><${Button} icon="plus" onClick=${() => editClass({})}>Ajouter une séance<//><//></div>`;
      return html`<div class="timetable-body"><${Calendar} key=${view} days=${days} classes=${classes} /><aside class="card pad upcoming"><h3>À venir</h3>${upcoming.length ? upcoming.map((c) => html`<div class="upcoming-item" key=${c.id + c.date} style=${`--c:${c.color}`}><strong>${c.subject_name}</strong><span class="small muted num">${fmtDay(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}, ${c.start_time} – ${c.end_time}</span>${(c.room || c.teacher_name) && html`<span class="small muted">${[c.room, c.teacher_name].filter(Boolean).join(', ')}</span>`}</div>`) : html`<p class="muted small">Rien dans les sept prochains jours.</p>`}
        <p class="small muted tip-line">Double-cliquez sur une case vide pour ajouter une séance. Cliquez sur une séance pour déplacer ou annuler une date.</p></aside></div>`;
    }}<//><//>`;
}
