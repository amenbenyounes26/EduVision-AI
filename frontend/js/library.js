// Documents and media shared by several pages: icons, viewer, menus, uploads, cards.
import { html, useState, useEffect, useRef, api, go, uploadFile, fmtWhen, fmtSize, fmtDuration, clamp, courses, PLACE } from './core.js';
import { Icon, Button, ActionButton, openModal, openMenu, promptText, confirm, attempt, toast, download, copyText, pickFiles, sendAll, courseOptions, CourseTag, ClassHint, Status, Load, Skeleton, Empty, cx } from './ui.js';

export const DOC_KINDS = {
  whiteboard_pdf: ['scan-text', 'PDF du tableau'], lesson_pdf: ['notebook-text', 'PDF de leçon'], course_pdf: ['file-text', 'PDF de cours'],
  transcript: ['text-quote', 'Transcription'], summary: ['sparkles', 'Résumé IA'], resource: ['paperclip', 'Ressource'],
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
  if (error) return html`<${Empty} icon="file-x" title="Ce PDF ne peut pas être affiché" text=${error.message} />`;
  const pixels = Math.min(2400, Math.ceil((860 * zoom * devicePixelRatio) / 400) * 400);
  return html`<div class="viewer-zoom"><${Button} size="small" kind="ghost" icon="zoom-out" tip="Réduire" onClick=${() => setZoom(clamp(zoom / 1.25, 0.5, 3))} /><span class="num small muted">${Math.round(zoom * 100)}%</span>
      <${Button} size="small" kind="ghost" icon="zoom-in" tip="Agrandir" onClick=${() => setZoom(clamp(zoom * 1.25, 0.5, 3))} /></div>
    <div class="pdf" ref=${box} tabindex="0">${!pages ? html`<${Skeleton} rows=${1} height=${600} />` : pages.map(([w, h], i) => html`<div class="pdf-page" key=${i} data-page=${i} style=${`width:${width * zoom}px;aspect-ratio:${w}/${h}`}>
      ${seen.has(i) && width > 0 && html`<img src=${api.url(`documents/${id}/pages/${i}?width=${pixels}&v=${encodeURIComponent(version)}`)} alt=${`Page ${i + 1}`} />`}</div>`)}</div>`;
}

function TextFile({ id }) {
  const [text, setText] = useState(null);
  useEffect(() => { api.get(`documents/${id}`).then((d) => setText(d.text), (e) => setText('Ce document n’a pas pu être lu : ' + e.message)); }, [id]);
  return html`<pre class="textfile">${text === null ? 'Chargement' : text || 'Aucun texte lisible dans ce fichier.'}</pre>`;
}

function Viewer({ id, close }) {
  const [doc, setDoc] = useState(null), [error, setError] = useState(null);
  const load = () => api.get(`documents/${id}`).then(setDoc, setError);
  useEffect(() => { load(); }, [id]);
  if (error) return html`<${Empty} icon="file-x" title="Document introuvable" text=${error.message}><${Button} onClick=${close}>Fermer<//><//>`;
  if (!doc) return html`<div class="modal-body"><${Skeleton} rows=${1} height=${420} /></div>`;
  const image = doc.mime?.startsWith('image/'), pdf = doc.mime === 'application/pdf';
  return html`<div class="fill"><header class="viewer-head"><span class="item-icon"><${Icon} name=${docIcon(doc)} /></span><div class="grow"><h2 class="clip">${doc.title}</h2>
      <div class="row small muted"><${CourseTag} id=${doc.subject_id} /><span class="num">${fmtWhen(doc.created_at)}</span><${ClassHint} item=${doc} /></div></div>
      <${ActionButton} kind=${cx('ghost', doc.reviewed && 'on')} icon=${doc.reviewed ? 'bookmark-check' : 'bookmark'} run=${async () => setDoc(await api.patch(`documents/${id}`, { reviewed: !doc.reviewed }))}>${doc.reviewed ? 'Révisé' : 'Marquer comme révisé'}<//>
      <${Button} kind="ghost" icon="message-circle-more" tip="Interroger l’assistant sur ce document" onClick=${() => { close(); go(`assistant?attach=document:${id}`); }} />
      <${Button} kind="ghost" icon="download" tip="Télécharger" onClick=${() => download(api.url(`documents/${id}/file?download=1`))} />
      <${Button} kind="ghost" icon="ellipsis" tip="Plus" onClick=${(e) => docMenu(e, doc, { after: (gone) => (gone ? close() : load()), open: false })} /><${Button} kind="ghost" icon="x" tip="Fermer" onClick=${close} /></header>
    ${doc.error && html`<div class="notice warn" style="margin:0 20px 10px"><${Icon} name="triangle-alert" /><span class="grow">${doc.error}</span></div>`}
    <div class="viewer">${image ? html`<div class="pdf"><img class="picture" src=${api.url(`documents/${id}/file`)} alt=${doc.title} /></div>` : pdf ? html`<${PdfPages} id=${id} version=${doc.updated_at} />` : html`<${TextFile} id=${id} />`}</div></div>`;
}
export const openDocument = (id, onClose) => openModal(({ close }) => html`<${Viewer} id=${id} close=${close} />`, { size: 'full', onClose });

// ------------------------------------------------------------ actions
export function chooseCourse(at, item, path, after) {
  courses.get().length ? openMenu(at, courseOptions().map((o) => ({ ...o, checked: o.value === (item.subject_id ?? null), run: () => attempt(async () => { await api.patch(path, { subject_id: o.value }); after?.(); }, 'Cours modifié') })), { title: 'Déplacer vers un cours' })
    : toast.info('Créez d’abord un cours', { label: 'Cours', run: () => go('courses') });
}
export async function removeItem({ title, path, text }) {
  if (!(await confirm({ title: `Supprimer “${title}” ?`, text }))) return false;
  return !!(await attempt(() => api.del(path), 'Supprimé'));
}
export function docMenu(at, doc, { after, folders, open = true } = {}) {
  const spot = at.currentTarget;
  openMenu(at, [
    open && { label: 'Ouvrir', icon: 'eye', run: () => openDocument(doc.id) },
    { label: 'Télécharger', icon: 'download', run: () => download(api.url(`documents/${doc.id}/file?download=1`)) },
    { label: 'Renommer', icon: 'pencil', run: () => promptText({ title: 'Renommer le document', label: 'Nom', value: doc.title, save: async (title) => { await api.patch(`documents/${doc.id}`, { title }); after?.(); } }) },
    { label: 'Changer de cours', icon: 'library', run: () => chooseCourse(spot, doc, `documents/${doc.id}`, after) },
    folders && { label: 'Déplacer vers un dossier', icon: 'folder-input', run: () => openMenu(spot, [{ id: null, name: 'Aucun dossier' }, ...folders].map((f) => ({ label: f.name, icon: 'folder', checked: (doc.folder_id ?? null) === f.id, run: () => attempt(async () => { await api.patch(`documents/${doc.id}`, { folder_id: f.id }); after?.(); }) })), { title: 'Déplacer vers un dossier' }) },
    { label: doc.reviewed ? 'Marquer comme non révisé' : 'Marquer comme révisé', icon: 'bookmark', run: () => attempt(async () => { await api.patch(`documents/${doc.id}`, { reviewed: !doc.reviewed }); after?.(); }) },
    doc.capture_id && { label: 'Modifier le texte lu', icon: 'scan-text', run: () => go('capture/' + doc.capture_id) },
    doc.recording_id && { label: 'Ouvrir l’enregistrement', icon: 'audio-lines', run: () => go('recordings/' + doc.recording_id) },
    { label: 'Copier le texte', icon: 'copy', run: () => attempt(async () => { const d = await api.get(`documents/${doc.id}`); if (!d.text) throw new Error('Ce document ne contient pas de texte'); await copyText(d.text); }) },
    doc.status === 'error' && { label: 'Relire', icon: 'rotate-cw', run: () => attempt(() => api.post(`documents/${doc.id}/process`)) }, null,
    { label: 'Supprimer', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: doc.title, path: `documents/${doc.id}`, text: `Le fichier sera supprimé de ${PLACE}. Cette action est définitive.` })) && after?.(true) },
  ]);
}
export const captureMenu = (at, cap, after) => { const spot = at.currentTarget; openMenu(at, [
  { label: 'Ouvrir', icon: 'eye', run: () => go('capture/' + cap.id) },
  cap.document_id && { label: 'Voir le PDF', icon: 'file-text', run: () => openDocument(cap.document_id) },
  { label: 'Changer de cours', icon: 'library', run: () => chooseCourse(spot, cap, `captures/${cap.id}`, after) }, null,
  { label: 'Supprimer', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: cap.title, path: `captures/${cap.id}`, text: 'L’image et son texte seront supprimés. Un PDF déjà créé est conservé.' })) && after?.(true) }]); };
export const recordingMenu = (at, rec, after) => { const spot = at.currentTarget; openMenu(at, [
  { label: 'Ouvrir', icon: 'play', run: () => go('recordings/' + rec.id) },
  { label: 'Renommer', icon: 'pencil', run: () => promptText({ title: 'Renommer l’enregistrement', label: 'Nom', value: rec.title, save: async (title) => { await api.patch(`recordings/${rec.id}`, { title }); after?.(); } }) },
  { label: 'Changer de cours', icon: 'library', run: () => chooseCourse(spot, rec, `recordings/${rec.id}`, after) },
  { label: 'Télécharger l’original', icon: 'download', run: () => download(api.url(`recordings/${rec.id}/original`)) }, null,
  { label: 'Supprimer', icon: 'trash-2', danger: true, run: async () => (await removeItem({ title: rec.title, path: `recordings/${rec.id}`, text: 'L’enregistrement et sa transcription seront supprimés. Les PDF du résumé et de la transcription sont conservés.' })) && after?.(true) }]); };

export const uploadDocuments = (files, fields) => sendAll(files, (f) => uploadFile('documents', f, fields));
export const uploadCaptures = (files, fields) => sendAll(files, (f) => uploadFile('captures', f, fields));
export const uploadLectures = (files, fields) => sendAll(files, (f) => uploadFile('recordings', f, fields));
export const pickDocuments = async (fields) => uploadDocuments(await pickFiles(DOC_TYPES), fields);

// ------------------------------------------------------------ cards
export const DocRow = ({ doc, folders, after }) => html`<button type="button" class="item" onClick=${() => openDocument(doc.id)} onContextMenu=${(e) => docMenu(e, doc, { folders, after })}>
  <span class="item-icon"><${Icon} name=${docIcon(doc)} /></span><span class="grow"><strong class="clip">${doc.title}</strong><span class="sub">${DOC_KINDS[doc.kind]?.[1]}, ${fmtWhen(doc.created_at)}${doc.size ? `, ${fmtSize(doc.size)}` : ''}</span></span>
  ${doc.reviewed ? html`<span data-tip="Révisé" class="muted"><${Icon} name="bookmark-check" size=${16} /></span>` : null}${doc.status !== 'ready' && html`<${Status} value=${doc.status} />`}<${ClassHint} item=${doc} /></button>`;

export function CaptureCard({ cap, after }) {
  return html`<div class="card tile" onContextMenu=${(e) => captureMenu(e, cap, after)}><a class="cover" href=${'#/capture/' + cap.id} aria-label=${cap.title}><div class="thumb"><img loading="lazy" src=${api.url(`captures/${cap.id}/thumb?v=${encodeURIComponent(cap.updated_at || cap.status)}`)} alt="" /></div></a>
    <div class="tile-body"><strong class="clip">${cap.title}</strong><div class="row between"><${CourseTag} id=${cap.subject_id} /><${Status} value=${cap.status} /></div><${ClassHint} item=${cap} /></div>
    <${Button} class="more" size="small" icon="ellipsis" tip="Plus" onClick=${(e) => captureMenu(e, cap, after)} /></div>`;
}
export function RecordingCard({ rec, percent, after }) {
  return html`<div class="card tile" onContextMenu=${(e) => recordingMenu(e, rec, after)}><a class="cover" href=${'#/recordings/' + rec.id} aria-label=${rec.title}><div class="thumb">
      ${rec.kind === 'video' && rec.duration ? html`<img loading="lazy" src=${api.url(`recordings/${rec.id}/thumb`)} alt="" onError=${(e) => e.target.remove()} />` : html`<${Icon} name=${rec.kind === 'video' ? 'video' : 'audio-lines'} size=${34} />`}
      ${rec.duration && html`<span class="corner num">${fmtDuration(rec.duration)}</span>`}</div></a>
    <div class="tile-body"><strong class="clip">${rec.title}</strong><span class="small muted num">${fmtWhen(rec.recorded_at)}</span><div class="row between"><${CourseTag} id=${rec.subject_id} /><${Status} value=${rec.status} percent=${percent} /></div><${ClassHint} item=${rec} /></div>
    <${Button} class="more" size="small" icon="ellipsis" tip="Plus" onClick=${(e) => recordingMenu(e, rec, after)} /></div>`;
}
export { Load };
