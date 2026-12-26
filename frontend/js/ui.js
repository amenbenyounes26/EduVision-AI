// Reusable interface components: the only place where buttons, menus, dialogs and states are defined.
import { html, createStore, route, useState, useEffect, useLayoutEffect, useRef, courses, courseById, uploads, clamp, plural } from './core.js';

export const cx = (...names) => names.filter(Boolean).join(' ');
export const Icon = ({ name, size = 18, class: c }) => html`<svg class=${cx('icon', c)} width=${size} height=${size} aria-hidden="true"><use href=${'/assets/vendor/lucide.svg#' + name} /></svg>`;

// ------------------------------------------------------------ buttons
export function Button({ icon, children, kind = '', size = '', busy, disabled, class: c, tip, ...rest }) {
  const only = !children || (Array.isArray(children) && !children.length);
  return html`<button type="button" class=${cx('btn', kind, size, only && 'icon-only', busy && 'busy', c)} disabled=${disabled || busy}
    data-tip=${tip} aria-label=${tip} ...${rest}>
    ${busy ? html`<span class="spinner" />` : icon && html`<${Icon} name=${icon} size=${size === 'small' ? 15 : 17} />`}${!only && html`<span>${children}</span>`}</button>`;
}

/** Button that runs an async action, shows that it is working and reports a failure. */
export function ActionButton({ run, ...rest }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  return html`<${Button} ...${rest} busy=${busy} onClick=${async (e) => {
    e.stopPropagation();
    setBusy(true);
    try { await run(e); } catch (error) { toast.error(error); }
    if (alive.current) setBusy(false);
  }} />`;
}

// ------------------------------------------------------------ toasts
const toasts = createStore([]);
function pushToast(kind, text, action) {
  const id = Math.random();
  toasts.set((list) => [...list.slice(-3), { id, kind, text, action }]);
  setTimeout(() => dropToast(id), kind === 'error' ? 8000 : 4200);
}
const dropToast = (id) => toasts.set((list) => list.filter((t) => t.id !== id));
export const toast = {
  ok: (text, action) => pushToast('ok', text, action),
  info: (text, action) => pushToast('info', text, action),
  error: (error) => { if (error?.name !== 'AbortError') { if (!(error instanceof Error && 'status' in error) && error instanceof Error) console.error(error); pushToast('error', error?.message || String(error)); } },
};
/** Runs an action from a menu or an event handler and reports the result. */
export async function attempt(action, success) {
  try { const r = await action(); if (success) toast.ok(success); return r ?? true; } catch (error) { toast.error(error); return undefined; }
}

function Toasts() {
  const list = toasts.use(), sending = uploads.use();
  return html`<div class="toasts" role="status" aria-live="polite">
    ${sending.map((u) => html`<div class="toast glass" key=${u.id}><${Icon} name="upload" /><div class="grow"><div class="clip">${u.name}</div>
      <${Progress} value=${u.percent} /></div><span class="muted num">${u.percent}%</span></div>`)}
    ${list.map((t) => html`<div class=${cx('toast glass', t.kind)} key=${t.id}>
      <${Icon} name=${{ ok: 'circle-check', error: 'circle-alert', info: 'info' }[t.kind]} /><div class="grow">${t.text}</div>
      ${t.action && html`<${Button} size="small" onClick=${() => { t.action.run(); dropToast(t.id); }}>${t.action.label}<//>`}
      <button class="plain" aria-label="Ignorer" onClick=${() => dropToast(t.id)}><${Icon} name="x" size=${15} /></button></div>`)}
  </div>`;
}

// ------------------------------------------------------------ dialogs
const modals = createStore([]);
export function openModal(render, { title, size = '', onClose } = {}) {
  const id = Math.random();
  const close = () => { modals.set((l) => l.filter((m) => m.id !== id)); onClose?.(); };
  modals.set((l) => [...l, { id, render, title, size, close, from: document.activeElement }]);
  return close;
}
route.subscribe(() => { menu.set(null); modals.get().forEach((m) => m.close()); });      // a dialog belongs to its page

function Modal({ modal, top }) {
  const box = useRef();
  useEffect(() => {
    const first = box.current.querySelector('[autofocus], input:not([type=hidden]), textarea, .modal-body button, .modal-foot button') || box.current;
    first.focus({ preventScroll: true });
    return () => modal.from?.isConnected && modal.from.focus?.({ preventScroll: true });
  }, []);
  const keys = (e) => {
    if (e.key === 'Escape' && top && !menu.get()) { e.stopPropagation(); modal.close(); }
    if (e.key !== 'Tab') return;
    const items = [...box.current.querySelectorAll('button, input, select, textarea, a[href], [tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
    if (!items.length) return;
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? items.at(-1) : items[0]).focus(); }
  };
  const Body = modal.render;
  return html`<div class="backdrop" onMouseDown=${(e) => { if (e.target === e.currentTarget) e.currentTarget.dataset.down = '1'; }}
      onMouseUp=${(e) => { if (e.target === e.currentTarget && e.currentTarget.dataset.down) modal.close(); delete e.currentTarget.dataset.down; }} onKeyDown=${keys}>
    <div class=${cx('modal glass', modal.size)} ref=${box} role="dialog" aria-modal="true" aria-label=${modal.title} tabindex="-1">
      ${modal.title && html`<header class="modal-head"><h2>${modal.title}</h2><${Button} kind="ghost" icon="x" tip="Fermer" onClick=${modal.close} /></header>`}
      <${Body} close=${modal.close} />
    </div></div>`;
}

export function confirm({ title, text, action = 'Supprimer', danger = true }) {
  return new Promise((resolve) => {
    let answer = false;
    openModal(({ close }) => html`<div class="modal-body"><p>${text}</p></div><footer class="modal-foot">
      <${Button} onClick=${close}>Annuler<//><${Button} kind=${danger ? 'danger' : 'primary'} autofocus onClick=${() => { answer = true; close(); }}>${action}<//></footer>`,
    { title, size: 'narrow', onClose: () => resolve(answer) });
  });
}

/** Small form with one text field. `save` may throw: the dialog stays open and shows why. */
export function promptText({ title, label, value = '', action = 'Enregistrer', save }) {
  openModal(({ close }) => {
    const [text, setText] = useState(value);
    const [run, busy, error] = useSubmit(async () => { await save(text.trim()); close(); });
    return html`<form onSubmit=${run}><div class="modal-body"><${Field} label=${label} error=${error}>
      <input class="input" value=${text} onInput=${(e) => setText(e.target.value)} onFocus=${(e) => e.target.select()} /><//></div>
      <footer class="modal-foot"><${Button} onClick=${close}>Annuler<//><${Button} kind="primary" type="submit" busy=${busy} disabled=${!text.trim()}>${action}<//></footer></form>`;
  }, { title, size: 'narrow' });
}

export function useSubmit(action) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (x) { setError(x.message); if (!('status' in x)) console.error(x); }
    setBusy(false);
  };
  return [run, busy, error];
}

// ------------------------------------------------------------ menus
const menu = createStore(null);
/** items: {label, icon, run, danger, checked, dot, disabled, hint} or null for a separator. `at` is an event (context menu) or an element. */
export function openMenu(at, items, { width, title } = {}) {
  at.preventDefault?.(); at.stopPropagation?.();
  const anchor = at instanceof Element ? at : at.type === 'contextmenu' ? null : at.currentTarget;
  const rect = anchor ? anchor.getBoundingClientRect() : { left: at.clientX, right: at.clientX, top: at.clientY, bottom: at.clientY, width: 0 };
  menu.set({ key: Math.random(), rect, items: items.filter((x) => x !== undefined && x !== false), width: width || (anchor?.classList.contains('select') ? rect.width : 0), title, from: document.activeElement });
}
const closeMenu = () => { const m = menu.get(); menu.set(null); m?.from?.isConnected && m.from.focus?.({ preventScroll: true }); };

function Menu({ data }) {
  const box = useRef();
  const [filter, setFilter] = useState('');
  const long = data.items.length > 9 && data.items.some((i) => i && 'checked' in i);
  useLayoutEffect(() => {
    const el = box.current, w = el.offsetWidth, h = el.offsetHeight, { rect } = data;
    const below = rect.bottom + 6 + h < innerHeight || rect.top < h + 12;
    el.style.left = clamp(rect.right - w > 8 && rect.left + w > innerWidth - 8 ? rect.right - w : rect.left, 8, innerWidth - w - 8) + 'px';
    el.style.top = clamp(below ? rect.bottom + 6 : rect.top - h - 6, 8, Math.max(8, innerHeight - h - 8)) + 'px';
    (el.querySelector('input') || el.querySelector('.checked') || el.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    el.querySelector('.checked')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const keys = (e) => {
    const list = [...box.current.querySelectorAll('button:not(:disabled)')], i = list.indexOf(document.activeElement);
    const to = { ArrowDown: list[(i + 1) % list.length], ArrowUp: list.at(i <= 0 ? -1 : i - 1), Home: list[0], End: list.at(-1) }[e.key];
    if (to && !(e.target.tagName === 'INPUT' && ['Home', 'End'].includes(e.key))) { e.preventDefault(); to.focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); list[0]?.click(); }
  };
  const shown = filter ? data.items.filter((x) => x?.label.toLowerCase().includes(filter.toLowerCase())) : data.items;
  return html`<div class="menu-layer" onMouseDown=${(e) => e.target === e.currentTarget && closeMenu()} onContextMenu=${(e) => { e.preventDefault(); closeMenu(); }}>
    <div class="menu glass" ref=${box} role="menu" onKeyDown=${keys} style=${data.width ? `min-width:${data.width}px` : ''}>
      ${data.title && html`<div class="menu-title">${data.title}</div>`}
      ${long && html`<input class="input" placeholder="Filtrer" value=${filter} onInput=${(e) => setFilter(e.target.value)} />`}
      <div class="menu-items">${shown.map((x) => (x ? html`<button type="button" role="menuitem" class=${cx(x.danger && 'danger', x.checked && 'checked')} disabled=${x.disabled}
        onClick=${() => { closeMenu(); x.run(); }}>
        ${x.dot ? html`<${Dot} color=${x.dot} />` : x.icon && html`<${Icon} name=${x.icon} size=${16} />`}<span class="grow clip">${x.label}</span>
        ${x.hint && html`<span class="muted small">${x.hint}</span>`}${x.checked && html`<${Icon} name="check" size=${15} />`}</button>` : html`<hr />`))}
        ${!shown.length && html`<div class="menu-title">Aucun résultat</div>`}</div>
    </div></div>`;
}

export function Select({ value, options, onChange, placeholder = 'Choisir', class: c, disabled, label }) {
  const chosen = options.find((o) => o.value === value);
  return html`<button type="button" class=${cx('select', c)} disabled=${disabled} aria-haspopup="menu" aria-label=${label}
    onClick=${(e) => openMenu(e, options.map((o) => ({ ...o, checked: o.value === value, run: () => onChange(o.value) })))}>
    ${chosen?.dot && html`<${Dot} color=${chosen.dot} />`}<span class=${cx('grow clip', !chosen && 'muted')}>${chosen ? chosen.label : placeholder}</span><${Icon} name="chevrons-up-down" size=${15} /></button>`;
}
export const courseOptions = (none = 'Non classé') => [...(none ? [{ value: null, label: none, icon: 'circle-dashed' }] : []),
  ...courses.get().map((c) => ({ value: c.id, label: c.name, dot: c.color }))];
export function CourseSelect({ value, onChange, none, ...rest }) {
  courses.use();
  return html`<${Select} label="Cours" value=${value ?? null} options=${courseOptions(none)} onChange=${onChange} placeholder="Choisissez un cours" ...${rest} />`;
}

// ------------------------------------------------------------ small pieces
export const Dot = ({ color }) => html`<span class="dot" style=${`background:${color || 'var(--muted)'}`} />`;
export function CourseTag({ id }) {
  courses.use();
  const course = courseById(id);
  return course ? html`<span class="tag" style=${`--tag:${course.color}`}><${Dot} color=${course.color} /><span class="clip">${course.name}</span></span>`
    : html`<span class="tag none"><${Icon} name="circle-dashed" size=${12} /><span>Aucun cours</span></span>`;
}
export const Badge = ({ tone = '', icon, children }) => html`<span class=${cx('badge', tone)}>${icon && html`<${Icon} name=${icon} size=${13} />`}${children}</span>`;
export const Progress = ({ value }) => html`<div class=${cx('progress', value === undefined && 'moving')} role="progressbar" aria-valuenow=${value}><i style=${value === undefined ? '' : `width:${value}%`} /></div>`;

/** How a course was chosen, and whether the user should check it. */
export function ClassHint({ item }) {
  if (!item.class_method || item.class_method === 'manual') return null;
  const sure = item.class_confidence >= 0.7;
  return html`<span class=${cx('class-hint', !sure && 'warn')} data-tip=${item.class_reason}>
    <${Icon} name=${sure ? 'sparkles' : 'circle-help'} size=${13} />${sure ? 'Classé automatiquement' : 'Confirmez le cours'}</span>`;
}

const STATUS = {
  received: ['', 'inbox', 'Non traité'], queued: ['busy', 'clock', 'En attente'], processing: ['busy', 'loader', 'Traitement en cours'], preparing: ['busy', 'loader', 'Préparation'],
  transcribing: ['busy', 'loader', 'Transcription en cours'], summarizing: ['busy', 'loader', 'Résumé en cours'], review: ['warn', 'scan-text', 'À vérifier'],
  completed: ['ok', 'circle-check', 'PDF créé'], ready: ['ok', 'circle-check', 'Prêt'], error: ['error', 'circle-alert', 'Échec'],
};
export function Status({ value, percent }) {
  const [tone, icon, label] = STATUS[value] || ['', 'circle', value];
  return html`<${Badge} tone=${tone} icon=${icon}>${label}${percent !== undefined && value === 'transcribing' ? ` ${percent}%` : ''}<//>`;
}
export const isBusy = (s) => ['queued', 'processing', 'preparing', 'transcribing', 'summarizing'].includes(s);

export const Empty = ({ icon, title, text, children }) => html`<div class="empty"><span class="empty-icon"><${Icon} name=${icon} size=${26} /></span>
  <h3>${title}</h3>${text && html`<p>${text}</p>`}${children && html`<div class="row center">${children}</div>`}</div>`;
export const Failed = ({ error, retry }) => html`<${Empty} icon="cloud-off" title="Chargement impossible" text=${error.message}>
  ${retry && html`<${Button} icon="rotate-cw" onClick=${retry}>Réessayer<//>`}<//>`;
export const Skeleton = ({ rows = 4, height = 56, grid }) => html`<div class=${cx('skeletons', grid && 'card-grid')} aria-busy="true" aria-label="Chargement">
  ${Array.from({ length: rows }, (_, i) => html`<div class="skeleton" key=${i} style=${`height:${height}px`} />`)}</div>`;
/** Loading, error and content of a useData result. */
export const Load = ({ from, skeleton, children }) => (from.data !== undefined ? children(from.data) : from.error ? html`<${Failed} error=${from.error} retry=${from.reload} />` : skeleton || html`<${Skeleton} />`);

export function Field({ label, hint, error, children, wide }) {
  return html`<label class=${cx('field', wide && 'wide')}><span class="field-label">${label}</span>${children}
    ${error ? html`<span class="field-error" role="alert"><${Icon} name="circle-alert" size=${14} />${error}</span>` : hint && html`<span class="field-hint">${hint}</span>`}</label>`;
}
export const Input = ({ onValue, ...rest }) => html`<input class="input" ...${rest} onInput=${(e) => onValue(e.target.value)} />`;
export const Toggle = ({ value, onChange, label, disabled }) => html`<button type="button" role="switch" aria-checked=${!!value} aria-label=${label} disabled=${disabled}
  class=${cx('toggle', value && 'on')} onClick=${() => onChange(!value)}><i /></button>`;
export const Segmented = ({ value, options, onChange, label }) => html`<div class="segmented" role="tablist" aria-label=${label}>
  ${options.map((o) => html`<button type="button" role="tab" key=${o.value} aria-selected=${o.value === value} data-tip=${o.tip} aria-label=${o.tip} class=${o.value === value ? 'on' : ''} onClick=${() => onChange(o.value)}>
    ${o.icon && html`<${Icon} name=${o.icon} size=${15} />`}${o.label && html`<span>${o.label}</span>`}${o.count > 0 && html`<span class="count">${o.count}</span>`}</button>`)}</div>`;
export function SearchBox({ value, onValue, placeholder = 'Rechercher' }) {
  return html`<div class="searchbox"><${Icon} name="search" size=${16} /><input value=${value} placeholder=${placeholder} aria-label=${placeholder} onInput=${(e) => onValue(e.target.value)}
    onKeyDown=${(e) => e.key === 'Escape' && value && (e.stopPropagation(), onValue(''))} />
    ${value && html`<button class="plain" aria-label="Effacer" onClick=${() => onValue('')}><${Icon} name="x" size=${14} /></button>`}</div>`;
}

/** Highlights the searched words. */
export function Mark({ text, query }) {
  const words = (query || '').trim().split(/\s+/).filter((w) => w.length > 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return text;
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part));
}

// ------------------------------------------------------------ files
export function pickFiles(accept, multiple = true) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept, multiple });
    input.onchange = () => resolve([...input.files]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}
/** Turns its content into a drop target. */
export function DropArea({ onFiles, label = 'Déposez pour ajouter', children, class: c }) {
  const [over, setOver] = useState(0);
  const has = (e) => e.dataTransfer?.types.includes('Fichiers');
  return html`<div class=${cx('droparea', c, over > 0 && 'over')} onDragEnter=${(e) => has(e) && setOver((n) => n + 1)} onDragLeave=${(e) => has(e) && setOver((n) => n - 1)}
    onDragOver=${(e) => has(e) && e.preventDefault()} onDrop=${(e) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); setOver(0); onFiles([...e.dataTransfer.files]); }}>
    ${children}${over > 0 && html`<div class="drop-hint"><${Icon} name="download" size=${26} /><span>${label}</span></div>`}</div>`;
}
/** Sends several files one after the other; a refused file does not stop the others. */
export async function sendAll(files, send) {
  const added = [];
  for (const file of files) {
    try { added.push(await send(file)); } catch (error) { toast.error(new Error(`${file.name}: ${error.message}`)); }
  }
  if (added.length) toast.ok(`${plural(added.length, 'fichier ajouté', 'fichiers ajoutés')}`);
  return added;
}
export const download = (url) => { const a = Object.assign(document.createElement('a'), { href: url, download: '' }); document.body.append(a); a.click(); a.remove(); };
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const area = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(area); area.select();
    const done = document.execCommand('copy'); area.remove();
    if (!done) { toast.error(new Error('Le système a refusé la copie')); return; }
  }
  toast.ok('Copié');
}

// ------------------------------------------------------------ tooltip and layers
function startTooltips() {
  const tip = Object.assign(document.createElement('div'), { className: 'tooltip', role: 'tooltip' });
  document.body.append(tip);
  let timer, target;
  const hide = () => { clearTimeout(timer); target = null; tip.classList.remove('on'); };
  const show = (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el === target) return;
    hide();
    if (!el || !el.dataset.tip) return;
    target = el;
    timer = setTimeout(() => {
      if (!el.isConnected) return;
      tip.textContent = el.dataset.tip;
      const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, side = el.dataset.tipSide === 'right';
      tip.style.left = (side ? r.right + 10 : clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8)) + 'px';
      tip.style.top = (side ? r.top + r.height / 2 - h / 2 : r.bottom + h + 12 > innerHeight ? r.top - h - 8 : r.bottom + 8) + 'px';
      tip.classList.add('on');
    }, 380);
  };
  document.addEventListener('mouseover', show);
  document.addEventListener('focusin', (e) => e.target.matches?.(':focus-visible') && show(e));
  ['mousedown', 'keydown', 'focusout'].forEach((n) => document.addEventListener(n, hide, true));
  document.addEventListener('scroll', hide, true);
}

export function Layers() {
  const list = modals.use(), m = menu.use();
  useEffect(startTooltips, []);
  return html`${list.map((x, i) => html`<${Modal} key=${x.id} modal=${x} top=${i === list.length - 1} />`)}${m && html`<${Menu} key=${m.key} data=${m} />`}<${Toasts} />`;
}
export const hasDialog = () => modals.get().length > 0 || menu.get() !== null;
