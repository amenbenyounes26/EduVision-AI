// Course list and the page of one course.
import { html, useState, useEffect, api, go, useData, debounce, plural, DAYS, courses, fmtDay } from '../core.js';
import { Icon, Button, Load, Empty, Skeleton, Segmented, SearchBox, Field, Input, openModal, openMenu, confirm, attempt, useSubmit, DropArea, Mark, Failed, pickFiles, cx, toast } from '../ui.js';
import { DocRow, CaptureCard, RecordingCard, openDocument, uploadDocuments, uploadLectures, uploadCaptures, DOC_TYPES, MEDIA_TYPES, IMAGE_TYPES } from '../library.js';

export const COLORS = ['#6d7cff', '#2fb5a0', '#e8794a', '#c265d9', '#3d9be9', '#d9a02f', '#e35d7c', '#5fae4e', '#8a8f9f'];

export function editCourse(course, done) {
  openModal(({ close }) => {
    const [form, setForm] = useState({ name: '', teacher: '', room: '', group_name: '', description: '', color: COLORS[courses.get().length % 8], ...Object.fromEntries(Object.entries(course || {}).map(([k, v]) => [k, v ?? ''])) });
    const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
    const [run, busy, error] = useSubmit(async () => {
      const data = Object.fromEntries(['name', 'teacher', 'room', 'group_name', 'description', 'color'].map((k) => [k, form[k]]));
      const saved = await (course ? api.patch(`courses/${course.id}`, data) : api.post('courses', data));
      close(); done?.(saved);
    });
    return html`<form onSubmit=${run}><div class="modal-body"><div class="form-grid">
        <${Field} label="Name" error=${error} wide><${Input} autofocus value=${form.name} onValue=${set('name')} placeholder="Numerical analysis" /><//>
        <${Field} label="Professor"><${Input} value=${form.teacher} onValue=${set('teacher')} /><//><${Field} label="Room"><${Input} value=${form.room} onValue=${set('room')} /><//>
        <${Field} label="Group or section"><${Input} value=${form.group_name} onValue=${set('group_name')} /><//>
        <div class="field"><span class="field-label">Colour</span><div class="swatches">${COLORS.map((c) => html`<button type="button" key=${c} style=${`background:${c}`} aria-label=${`Colour ${c}`} aria-pressed=${form.color === c} onClick=${() => set('color')(c)} />`)}</div></div>
        <${Field} label="Notes" wide><textarea class="input" rows="3" value=${form.description} onInput=${(e) => set('description')(e.target.value)} /><//></div></div>
      <footer class="modal-foot"><${Button} onClick=${close}>Cancel<//><${Button} kind="primary" type="submit" busy=${busy}>${course ? 'Save' : 'Create course'}<//></footer></form>`;
  }, { title: course ? 'Edit course' : 'New course' });
}
export async function deleteCourse(course) {
  if (!(await confirm({ title: `Delete “${course.name}”?`, text: 'Its timetable classes are deleted. Its documents, whiteboards and lectures are kept, without a course.' }))) return false;
  return !!(await attempt(() => api.del(`courses/${course.id}`), 'Course deleted'));
}
const actions = (e, c) => openMenu(e, [{ label: 'Open', icon: 'folder-open', run: () => go('courses/' + c.id) }, { label: 'Edit', icon: 'pencil', run: () => editCourse(c) }, { label: 'Ask the assistant', icon: 'message-circle-more', run: () => go('assistant?course=' + c.id) }, null, { label: 'Delete', icon: 'trash-2', danger: true, run: () => deleteCourse(c) }]);

function CourseList() {
  const [query, setQuery] = useState(''), from = useData('courses', ['courses', 'documents', 'captures', 'recordings', 'timetable']);
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${6} height=${170} grid />`}>${({ courses: list }) => {
    if (!list.length) return html`<div class="card"><${Empty} icon="library" title="No course yet" text="Create your courses one by one, or import your timetable: the courses are created from it."><${Button} kind="primary" icon="plus" onClick=${() => editCourse()}>New course<//><${Button} icon="calendar-plus" onClick=${() => go('timetable?import=1')}>Import timetable<//><//></div>`;
    const shown = list.filter((c) => (c.name + ' ' + (c.teacher || '')).toLowerCase().includes(query.toLowerCase()));
    return html`<div class="toolbar"><${SearchBox} value=${query} onValue=${setQuery} placeholder="Filter courses" /><span class="grow" /><${Button} kind="primary" icon="plus" onClick=${() => editCourse()}>New course<//></div>
      ${shown.length ? html`<div class="card-grid">${shown.map((c) => html`<div class="card tile course" key=${c.id} style=${`--c:${c.color}`} onContextMenu=${(e) => actions(e, c)}><a class="cover" href=${'#/courses/' + c.id}>
        <div class="course-top"><span class="course-mark">${c.name.slice(0, 1).toUpperCase()}</span></div><div class="tile-body"><h3>${c.name}</h3><span class="small muted clip">${[c.teacher, c.room].filter(Boolean).join(', ') || 'No professor or room given'}</span>
        <div class="row small muted num counts"><span data-tip="Documents"><${Icon} name="file-text" size=${14} />${c.documents}</span><span data-tip="Whiteboards"><${Icon} name="scan-text" size=${14} />${c.captures}</span><span data-tip="Lectures"><${Icon} name="audio-lines" size=${14} />${c.recordings}</span><span data-tip="Classes per week"><${Icon} name="calendar-days" size=${14} />${c.slots}</span></div></div></a>
        <${Button} class="more" size="small" icon="ellipsis" tip="More" onClick=${(e) => actions(e, c)} /></div>`)}</div>` : html`<${Empty} icon="search-x" title="No course matches" />`}`;
  }}<//>`;
}

const FOLDERS = [
  { id: 'captures', label: 'Whiteboard captures', icon: 'scan-text', pick: (m) => m.captures }, { id: 'pdf', label: 'PDF documents', icon: 'file-text', pick: (m) => m.documents.filter((d) => ['whiteboard_pdf', 'lesson_pdf', 'course_pdf'].includes(d.kind)) },
  { id: 'video', label: 'Lecture videos', icon: 'video', pick: (m) => m.recordings.filter((r) => r.kind === 'video') }, { id: 'audio', label: 'Lecture audio', icon: 'audio-lines', pick: (m) => m.recordings.filter((r) => r.kind === 'audio') },
  { id: 'summary', label: 'AI summaries', icon: 'sparkles', pick: (m) => m.documents.filter((d) => d.kind === 'summary') }, { id: 'resource', label: 'Additional resources', icon: 'paperclip', pick: (m) => m.documents.filter((d) => ['resource', 'transcript'].includes(d.kind)) },
];
const HINTS = { captures: 'Pictures taken during this class are filed here.', pdf: 'Drop PDF files here, or create them from your whiteboards.', video: 'Drop a video of the lecture here.', audio: 'Drop an audio recording of the lecture here.', summary: 'Summaries of recorded lectures are saved here.', resource: 'Slides, notes, exercises, images: drop them here.' };

function Inside({ id, query }) {
  const [found, setFound] = useState(null), [error, setError] = useState(null);
  useEffect(() => {
    let current = true;
    const run = debounce(() => api.get(`courses/${id}/search?q=${encodeURIComponent(query)}`).then((r) => current && (setFound(r), setError(null)), (e) => current && setError(e)), 200);
    run();
    return () => { current = false; run.cancel(); };
  }, [id, query]);
  if (error) return html`<${Failed} error=${error} />`;
  if (!found) return html`<${Skeleton} rows=${3} />`;
  if (!found.titles.length && !found.passages.length) return html`<${Empty} icon="search-x" title="Nothing found in this course" />`;
  const open = (type, item) => (type === 'document' ? openDocument(item) : go(`${type === 'capture' ? 'capture' : 'recordings'}/${item}`)), icon = { document: 'file-text', capture: 'scan-text', recording: 'audio-lines' };
  return html`<div class="card pad list">${found.titles.map((t) => html`<button type="button" class="item" key=${t.type + t.id} onClick=${() => open(t.type, t.id)}><span class="item-icon"><${Icon} name=${icon[t.type]} /></span><strong class="clip"><${Mark} text=${t.title} query=${query} /></strong></button>`)}
    ${found.passages.map((p) => html`<button type="button" class="item" key=${p.id} onClick=${() => open(p.source_type, p.source_id)}><span class="item-icon"><${Icon} name=${icon[p.source_type]} /></span><span class="grow"><strong class="clip">${p.title}, ${p.location}</strong><span class="sub two-lines"><${Mark} text=${p.text.slice(0, 260)} query=${query} /></span></span></button>`)}</div>`;
}

function CoursePage({ id }) {
  const from = useData(`courses/${id}`, ['courses', 'documents', 'captures', 'recordings', 'timetable']), [folder, setFolder] = useState(null), [query, setQuery] = useState('');
  const send = (files) => {
    const kind = (f) => { const ext = f.name.split('.').pop().toLowerCase(); return MEDIA_TYPES.includes('.' + ext) ? 'media' : IMAGE_TYPES.includes('.' + ext) && folder === 'captures' ? 'image' : 'doc'; };
    const groups = { media: [], image: [], doc: [] };
    files.forEach((f) => groups[kind(f)].push(f));
    if (groups.media.length) uploadLectures(groups.media, { subject_id: id });
    if (groups.image.length) uploadCaptures(groups.image, { subject_id: id });
    if (groups.doc.length) uploadDocuments(groups.doc, { subject_id: id });
  };
  const add = async () => { const accept = { captures: IMAGE_TYPES, video: MEDIA_TYPES, audio: MEDIA_TYPES }[folder] || `${DOC_TYPES},${MEDIA_TYPES}`; const files = await pickFiles(accept); if (files.length) send(files); };
  if (from.error?.status === 404) return html`<div class="card"><${Empty} icon="library" title="This course no longer exists"><${Button} onClick=${() => go('courses')}>All courses<//><//></div>`;
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${3} height=${130} />`}>${(m) => {
    const c = m.course, shown = folder && FOLDERS.find((f) => f.id === folder), items = shown?.pick(m) || [];
    return html`<${DropArea} onFiles=${send} label=${`Add to ${c.name}`}><section class="card course-head" style=${`--c:${c.color}`}><span class="course-mark big">${c.name.slice(0, 1).toUpperCase()}</span><div class="grow"><h1>${c.name}</h1>
        <p class="muted">${[c.teacher, c.room, c.group_name].filter(Boolean).join(', ') || 'No professor, room or group given'}</p>${c.description && html`<p class="pre">${c.description}</p>`}
        ${m.slots.length > 0 && html`<div class="row wrap slots">${m.slots.map((s) => html`<a class="badge" href="#/timetable" key=${s.id}><${Icon} name="clock" size=${13} />${DAYS[s.weekday].slice(0, 3)} ${s.start_time} to ${s.end_time}</a>`)}</div>`}</div>
        <div class="row"><${Button} icon="message-circle-more" onClick=${() => go('assistant?course=' + c.id)}>Ask<//><${Button} icon="pencil" tip="Edit course" onClick=${() => editCourse(c)} /><${Button} icon="trash-2" tip="Delete course" onClick=${async () => (await deleteCourse(c)) && go('courses')} /></div></section>
      <div class="toolbar" style="margin-top:20px">${shown ? html`<${Button} kind="ghost" icon="arrow-left" onClick=${() => setFolder(null)}>All folders<//><h2>${shown.label}</h2>` : null}<span class="grow" /><${SearchBox} value=${query} onValue=${setQuery} placeholder="Search in this course" /><${Button} kind="primary" icon="upload" onClick=${add}>Add files<//></div>
      ${query.trim().length > 1 ? html`<${Inside} id=${id} query=${query.trim()} />` : shown ? !items.length ? html`<div class="card"><${Empty} icon=${shown.icon} title="This folder is empty" text=${HINTS[folder]}><${Button} icon="upload" onClick=${add}>Add files<//><//></div>`
        : folder === 'captures' ? html`<div class="card-grid">${items.map((x) => html`<${CaptureCard} key=${x.id} cap=${x} />`)}</div>` : ['audio', 'video'].includes(folder) ? html`<div class="card-grid">${items.map((x) => html`<${RecordingCard} key=${x.id} rec=${x} />`)}</div>` : html`<div class="card pad list">${items.map((x) => html`<${DocRow} key=${x.id} doc=${x} />`)}</div>`
        : html`<div class="folders">${FOLDERS.map((f) => { const n = f.pick(m).length; return html`<button type="button" class=${cx('card folder', !n && 'none')} key=${f.id} onClick=${() => setFolder(f.id)} style=${`--c:${c.color}`}><${Icon} name=${f.icon} size=${22} /><strong>${f.label}</strong><span class="small muted">${n ? plural(n, 'item') : 'Empty'}</span></button>`; })}</div>
          ${m.documents.length > 0 && html`<div class="section"><div class="section-head"><h2>Latest documents</h2></div><div class="card pad list">${m.documents.slice(0, 5).map((d) => html`<${DocRow} key=${d.id} doc=${d} />`)}</div></div>`}`}<//>`;
  }}<//>`;
}
export default ({ id }) => (id ? html`<${CoursePage} id=${id} key=${id} />` : html`<${CourseList} />`);
