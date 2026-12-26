// Documents and media shared by several pages: icons, viewer, menus, uploads, cards.
import { html, useState, useEffect, useRef, api, go, uploadFile, fmtWhen, fmtSize, fmtDuration, clamp, courses, PLACE } from './core.js';
import { Icon, Button, ActionButton, openModal, openMenu, promptText, confirm, attempt, toast, download, copyText, pickFiles, sendAll, courseOptions, CourseTag, ClassHint, Status, Load, Skeleton, Empty, cx } from './ui.js';

export const DOC_KINDS = {
  whiteboard_pdf: ['scan-text', 'Whiteboard PDF'], lesson_pdf: ['notebook-text', 'Lesson PDF'], course_pdf: ['file-text', 'Course PDF'],
  transcript: ['text-quote', 'Transcript'], summary: ['sparkles', 'AI summary'], resource: ['paperclip', 'Resource'],
};
export const docIcon = (d) => (d.mime?.startsWith('image/') ? 'image' : DOC_KINDS[d.kind]?.[0] || 'file');
export const DOC_TYPES = '.pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp';
export const IMAGE_TYPES = '.jpg,.jpeg,.png,.webp';
export const MEDIA_TYPES = '.mp3,.wav,.m4a,.ogg,.webm,.flac,.aac,.opus,.mp4,.mov,.avi,.mkv,.m4v';

// ------------------------------------------------------------ viewer
function PdfPages({ id, version }) {
  const box = useRef(), [pages, setPages] = useState(null), [error, setError] = useState(null), [zoom, setZoom] = useState(1), [seen, setSeen] = useState(new Set([0])), [width, setWidth] = useState(0);
  useEffect(() => { api.get(`documents/${id}/pages`).then((r) => setPages(r.pages), setError); }, [id]);
  useEffect(() => {
    if (!pages) return undefined;
    const measure = () => setWidth(Math.min(box.current.clientWidth - 48, 860));
    measure();
    const size = new ResizeObserver(measure);
    size.observe(box.current);
    const watch = new IntersectionObserver((list) => setSeen((s) => new Set([...s, ...list.filter((x) => x.isIntersecting).map((x) => Number(x.target.dataset.page))])), { root: box.current, rootMargin: '600px' });
    box.current.querySelectorAll('.pdf-page').forEach((p) => watch.observe(p));
    return () => { size.disconnect(); watch.disconnect(); };
  }, [pages]);
  if (error) return html`<${Empty} icon="file-x" title="This PDF cannot be displayed" text=${error.message} />`;
  const pixels = Math.min(2400, Math.ceil((860 * zoom * devicePixelRatio) / 400) * 400);
  return html`<div class="viewer-zoom"><${Button} size="small" kind="ghost" icon="zoom-out" tip="Zoom out" onClick=${() => setZoom(clamp(zoom / 1.25, 0.5, 3))} /><span class="num small muted">${Math.round(zoom * 100)}%</span>
      <${Button} size="small" kind="ghost" icon="zoom-in" tip="Zoom in" onClick=${() => setZoom(clamp(zoom * 1.25, 0.5, 3))} /></div>
    <div class="pdf" ref=${box} tabindex="0">${!pages ? html`<${Skeleton} rows=${1} height=${600} />` : pages.map(([w, h], i) => html`<div class="pdf-page" key=${i} data-page=${i} style=${`width:${width * zoom}px;aspect-ratio:${w}/${h}`}>
      ${seen.has(i) && width > 0 && html`<img src=${api.url(`documents/${id}/pages/${i}?width=${pixels}&v=${encodeURIComponent(version)}`)} alt=${`Page ${i + 1}`} />`}</div>`)}</div>`;
}

function TextFile({ id }) {
  const [text, setText] = useState(null);
  useEffect(() => { api.get(`documents/${id}`).then((d) => setText(d.text), (e) => setText('This document could not be read: ' + e.message)); }, [id]);
  return html`<pre class="textfile">${text === null ? 'Loading' : text || 'No readable text was found in this file.'}</pre>`;
}

function Viewer({ id, close }) {
  const [doc, setDoc] = useState(null), [error, setError] = useState(null);
  const load = () => api.get(`documents/${id}`).then(setDoc, setError);
  useEffect(() => { load(); }, [id]);
  if (error) return html`<${Empty} icon="file-x" title="Document not found" text=${error.message}><${Button} onClick=${close}>Close<//><//>`;
  if (!doc) return html`<div class="modal-body"><${Skeleton} rows=${1} height=${420} /></div>`;
  const image = doc.mime?.startsWith('image/'), pdf = doc.mime === 'application/pdf';
  return html`<div class="fill"><header class="viewer-head"><span class="item-icon"><${Icon} name=${docIcon(doc)} /></span><div class="grow"><h2 class="clip">${doc.title}</h2>
      <div class="row small muted"><${CourseTag} id=${doc.subject_id} /><span class="num">${fmtWhen(doc.created_at)}</span><${ClassHint} item=${doc} /></div></div>
      <${ActionButton} kind=${cx('ghost', doc.reviewed && 'on')} icon=${doc.reviewed ? 'bookmark-check' : 'bookmark'} run=${async () => setDoc(await api.patch(`documents/${id}`, { reviewed: !doc.reviewed }))}>${doc.reviewed ? 'Reviewed' : 'Mark as reviewed'}<//>
      <${Button} kind="ghost" icon="message-circle-more" tip="Ask the assistant about this document" onClick=${() => { close(); go(`assistant?attach=document:${id}`); }} />
      <${Button} kind="ghost" icon="download" tip="Download" onClick=${() => download(api.url(`documents/${id}/file?download=1`))} />
      <${Button} kind="ghost" icon="ellipsis" tip="More" onClick=${(e) => docMenu(e, doc, { after: (gone) => (gone ? close() : load()), open: false })} /><${Button} kind="ghost" icon="x" tip="Close" onClick=${close} /></header>
    ${doc.error && html`<div class="notice warn" style="margin:0 20px 10px"><${Icon} name="triangle-alert" /><span class="grow">${doc.error}</span></div>`}
    <div class="viewer">${image ? html`<div class="pdf"><img class="picture" src=${api.url(`documents/${id}/file`)} alt=${doc.title} /></div>` : pdf ? html`<${PdfPages} id=${id} version=${doc.updated_at} />` : html`<${TextFile} id=${id} />`}</div></div>`;
}
export const openDocument = (id, onClose) => openModal(({ close }) => html`<${Viewer} id=${id} close=${close} />`, { size: 'full', onClose });

// ------------------------------------------------------------ actions
export function chooseCourse(at, item, path, after) {
  courses.get().length ? openMenu(at, courseOptions().map((o) => ({ ...o, checked: o.value === (item.subject_id ?? null), run: () => attempt(async () => { await api.patch(path, { subject_id: o.value }); after?.(); }, 'Course updated') })), { title: 'Move to course' })
    : toast.info('Create a course first', { label: 'Courses', run: () => go('courses') });
}
export async function removeItem({ title, path, text }) {
  if (!(await confirm({ title: `Delete “${title}”?`, text }))) return false;
  return !!(await attempt(() => api.del(path), 'Deleted'));
}
export function docMenu(at, doc, { after, folders, open = true } = {}) {
  const spot = at.currentTarget;
  openMenu(at, [
    open && { label: 'Open', icon: 'eye', run: () => openDocument(doc.id) },
    { label: 'Download', icon: 'download', run: () => download(api.url(`documents/${doc.id}/file?download=1`)) },
    { label: 'Rename', icon: 'pencil', run: () => promptText({ title: 'Rename document', label: 'Name', value: doc.title, save: async (title) => { await api.patch(`documents/${doc.id}`, { title }); after?.(); } }) },
    { label: 'Change course', icon: 'library', run: () => chooseCourse(spot, doc, `documents/${doc.id}`, after) },
    folders && { label: 'Move to folder', icon: 'folder-input', run: () => openMenu(spot, [{ id: null, name: 'No folder' }, ...folders].map((f) => ({ label: f.name, icon: 'folder', checked: (doc.folder_id ?? null) === f.id, run: () => attempt(async () => { await api.patch(`documents/${doc.id}`, { folder_id: f.id }); after?.(); }) })), { title: 'Move to folder' }) },
    { label: doc.reviewed ? 'Mark as not reviewed' : 'Mark as reviewed', icon: 'bookmark', run: () => attempt(async () => { await api.patch(`documents/${doc.id}`, { reviewed: !doc.reviewed }); after?.(); }) },
    doc.capture_id && { label: 'Edit the captured text', icon: 'scan-text', run: () => go('capture/' + doc.capture_id) },
    doc.recording_id && { label: 'Open the lecture', icon: 'audio-lines', run: () => go('recordings/' + doc.recording_id) },
    { label: 'Copy the text', icon: 'copy', run: () => attempt(async () => { const d = await api.get(`documents/${doc.id}`); if (!d.text) throw new Error('This document has no text'); await copyText(d.text); }) },
    doc.status === 'error' && { label: 'Read again', icon: 'rotate-cw', run: () => attempt(() => api.post(`documents/${doc.id}/process`)) }, null,
    { label: 'Delete', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: doc.title, path: `documents/${doc.id}`, text: `The file is deleted from ${PLACE}. This cannot be undone.` })) && after?.(true) },
  ]);
}
export const captureMenu = (at, cap, after) => { const spot = at.currentTarget; openMenu(at, [
  { label: 'Open', icon: 'eye', run: () => go('capture/' + cap.id) },
  cap.document_id && { label: 'View the PDF', icon: 'file-text', run: () => openDocument(cap.document_id) },
  { label: 'Change course', icon: 'library', run: () => chooseCourse(spot, cap, `captures/${cap.id}`, after) }, null,
  { label: 'Delete', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: cap.title, path: `captures/${cap.id}`, text: 'The picture and its text are deleted. A PDF already created from it is kept.' })) && after?.(true) }]); };
export const recordingMenu = (at, rec, after) => { const spot = at.currentTarget; openMenu(at, [
  { label: 'Open', icon: 'play', run: () => go('recordings/' + rec.id) },
  { label: 'Rename', icon: 'pencil', run: () => promptText({ title: 'Rename lecture', label: 'Name', value: rec.title, save: async (title) => { await api.patch(`recordings/${rec.id}`, { title }); after?.(); } }) },
  { label: 'Change course', icon: 'library', run: () => chooseCourse(spot, rec, `recordings/${rec.id}`, after) },
  { label: 'Download the original', icon: 'download', run: () => download(api.url(`recordings/${rec.id}/original`)) }, null,
  { label: 'Delete', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: rec.title, path: `recordings/${rec.id}`, text: 'The recording and its transcript are deleted. Its summary and transcript PDFs are kept.' })) && after?.(true) }]); };

export const uploadDocuments = (files, fields) => sendAll(files, (f) => uploadFile('documents', f, fields));
export const uploadCaptures = (files, fields) => sendAll(files, (f) => uploadFile('captures', f, fields));
export const uploadLectures = (files, fields) => sendAll(files, (f) => uploadFile('recordings', f, fields));
export const pickDocuments = async (fields) => uploadDocuments(await pickFiles(DOC_TYPES), fields);

// ------------------------------------------------------------ cards
export const DocRow = ({ doc, folders, after }) => html`<button type="button" class="item" onClick=${() => openDocument(doc.id)} onContextMenu=${(e) => docMenu(e, doc, { folders, after })}>
  <span class="item-icon"><${Icon} name=${docIcon(doc)} /></span><span class="grow"><strong class="clip">${doc.title}</strong><span class="sub">${DOC_KINDS[doc.kind]?.[1]}, ${fmtWhen(doc.created_at)}${doc.size ? `, ${fmtSize(doc.size)}` : ''}</span></span>
  ${doc.reviewed ? html`<span data-tip="Reviewed" class="muted"><${Icon} name="bookmark-check" size=${16} /></span>` : null}${doc.status !== 'ready' && html`<${Status} value=${doc.status} />`}<${ClassHint} item=${doc} /></button>`;

export function CaptureCard({ cap, after }) {
  return html`<div class="card tile" onContextMenu=${(e) => captureMenu(e, cap, after)}><a class="cover" href=${'#/capture/' + cap.id} aria-label=${cap.title}><div class="thumb"><img loading="lazy" src=${api.url(`captures/${cap.id}/thumb?v=${encodeURIComponent(cap.updated_at || cap.status)}`)} alt="" /></div></a>
    <div class="tile-body"><strong class="clip">${cap.title}</strong><div class="row between"><${CourseTag} id=${cap.subject_id} /><${Status} value=${cap.status} /></div><${ClassHint} item=${cap} /></div>
    <${Button} class="more" size="small" icon="ellipsis" tip="More" onClick=${(e) => captureMenu(e, cap, after)} /></div>`;
}
export function RecordingCard({ rec, percent, after }) {
  return html`<div class="card tile" onContextMenu=${(e) => recordingMenu(e, rec, after)}><a class="cover" href=${'#/recordings/' + rec.id} aria-label=${rec.title}><div class="thumb">
      ${rec.kind === 'video' && rec.duration ? html`<img loading="lazy" src=${api.url(`recordings/${rec.id}/thumb`)} alt="" onError=${(e) => e.target.remove()} />` : html`<${Icon} name=${rec.kind === 'video' ? 'video' : 'audio-lines'} size=${34} />`}
      ${rec.duration && html`<span class="corner num">${fmtDuration(rec.duration)}</span>`}</div></a>
    <div class="tile-body"><strong class="clip">${rec.title}</strong><span class="small muted num">${fmtWhen(rec.recorded_at)}</span><div class="row between"><${CourseTag} id=${rec.subject_id} /><${Status} value=${rec.status} percent=${percent} /></div><${ClassHint} item=${rec} /></div>
    <${Button} class="more" size="small" icon="ellipsis" tip="More" onClick=${(e) => recordingMenu(e, rec, after)} /></div>`;
}
export { Load };
