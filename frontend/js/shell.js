// Window frame: sidebar, top bar, global search, notifications.
import { html, useState, useEffect, useRef, DEMO, api, route, go, pathOf, settings, saveSettings, courses, device, alerts, online, onEvent, stopped, loadAlerts, debounce, fmtWhen, fmtDuration } from './core.js';
import { Icon, Button, openMenu, openModal, attempt, cx, Empty, CourseTag, Dot, confirm, hasDialog, toast } from './ui.js';
import { camera, takePicture } from './camera.js';

export const PAGES = [
  { id: 'overview', label: 'Overview', icon: 'layout-grid' },
  { id: 'courses', label: 'My Courses', icon: 'library' },
  { id: 'capture', label: 'Smart Capture', icon: 'scan-text' },
  { id: 'timetable', label: 'Timetable', icon: 'calendar-days' },
  { id: 'recordings', label: 'Lecture Recordings', icon: 'audio-lines' },
  { id: 'assistant', label: 'AI Pedagogical Assistant', icon: 'message-circle-more' },
  { id: 'studio', label: '3D Classroom Studio', icon: 'box' },
  { id: 'documents', label: 'Documents', icon: 'folder' },
  { id: 'settings', label: 'Settings', icon: 'settings-2' },
];
/** Order chosen by the user; pages added later appear at the end. */
export function orderedPages(s) {
  const order = s['appearance.sidebar_order'] || [];
  return [...PAGES].sort((a, b) => { const i = order.indexOf(a.id), j = order.indexOf(b.id); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
}
const save = (changes) => attempt(() => saveSettings(changes));

export const isDark = (s = settings.get()) => s['appearance.theme'] === 'dark' || (s['appearance.theme'] === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
export function applyAppearance(s) {
  const root = document.documentElement, accent = s['appearance.accent'] || '#6366f1';
  root.dataset.theme = isDark(s) ? 'dark' : 'light';
  root.style.setProperty('--accent', accent);
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(accent.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  root.style.setProperty('--accent-ink', 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#15161b' : '#ffffff');
  document.body.classList.toggle('reduce-motion', !!s['appearance.reduce_motion']);
}

function Sidebar({ page }) {
  const s = settings.use(), [over, setOver] = useState(null), dragged = useRef();
  const hidden = s['appearance.sidebar_hidden'] || [], collapsed = s['appearance.sidebar_collapsed'];
  const pages = orderedPages(s);
  const drop = (target) => {
    setOver(null);
    if (!dragged.current || dragged.current === target) return;
    const ids = pages.map((p) => p.id).filter((id) => id !== dragged.current);
    ids.splice(ids.indexOf(target), 0, dragged.current);
    save({ 'appearance.sidebar_order': ids });
  };
  const customise = (e, p) => openMenu(e, [
    p && !['overview', 'settings'].includes(p.id) && { label: `Hide ${p.label}`, icon: 'eye-off', run: () => save({ 'appearance.sidebar_hidden': [...hidden, p.id] }) },
    ...pages.filter((x) => hidden.includes(x.id)).map((x) => ({ label: `Show ${x.label}`, icon: 'eye', run: () => save({ 'appearance.sidebar_hidden': hidden.filter((h) => h !== x.id) }) })),
    { label: 'Default order', icon: 'rotate-ccw', run: () => save({ 'appearance.sidebar_order': [], 'appearance.sidebar_hidden': [] }) },
  ]);
  return html`<aside class="sidebar glass" onContextMenu=${(e) => customise(e)}>
    <a class="brand" href="#/" aria-label="EduVision AI, opening page"><img src="/assets/icon.svg" alt="" /><span class="label">EduVision <b>AI</b></span></a>
    <nav class="nav" aria-label="Main">${pages.filter((p) => !hidden.includes(p.id)).map((p) => html`<a key=${p.id} href=${'#/' + p.id} draggable="true"
      class=${cx(p.id === page && 'on', over === p.id && 'drop')} aria-current=${p.id === page ? 'page' : undefined} aria-label=${p.label}
      data-tip=${collapsed || innerWidth < 1080 ? p.label : null} data-tip-side="right" onContextMenu=${(e) => customise(e, p)}
      onDragStart=${(e) => { dragged.current = p.id; e.dataTransfer.effectAllowed = 'move'; }} onDragEnd=${() => { dragged.current = null; setOver(null); }}
      onDragOver=${(e) => { if (dragged.current) { e.preventDefault(); setOver(p.id); } }} onDrop=${(e) => { e.preventDefault(); drop(p.id); }}>
      <${Icon} name=${p.icon} size=${19} /><span class="label clip">${p.label}</span></a>`)}</nav>
    <div class="sidebar-foot"><${Button} kind="ghost" icon=${collapsed ? 'panel-left-open' : 'panel-left-close'} tip=${collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
      onClick=${() => save({ 'appearance.sidebar_collapsed': !collapsed })} /></div>
  </aside>`;
}

// ------------------------------------------------------------ global search
const TYPES = { course: ['book-open', 'Course'], document: ['file-text', 'Document'], capture: ['scan-text', 'Whiteboard'], recording: ['audio-lines', 'Lecture'], classroom: ['box', '3D classroom'] };
export function openSearch() {
  openModal(({ close }) => {
    const [query, setQuery] = useState(''), [found, setFound] = useState(null), [at, setAt] = useState(0);
    const latest = useRef(''), search = useRef();
    if (!search.current) {
      search.current = debounce(async (q) => {
        const r = await api.get('search?q=' + encodeURIComponent(q)).catch((error) => ({ error }));
        if (latest.current === q) { setFound(r.error ? { error: r.error } : r.results); setAt(0); }
      }, 160);
    }
    const type = (q) => { setQuery(q); latest.current = q.trim(); if (q.trim().length < 2) { search.current.cancel(); setFound(null); } else search.current(q.trim()); };
    const pages = PAGES.filter((p) => p.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0, query ? 3 : 9)
      .map((p) => ({ key: p.id, icon: p.icon, title: p.label, note: 'Page', path: p.id }));
    const items = [...pages, ...(Array.isArray(found) ? found : []).map((r) => ({ key: r.type + r.id, icon: TYPES[r.type][0], title: r.title, note: r.location ? `${TYPES[r.type][1]}, ${r.location}` : TYPES[r.type][1], excerpt: r.excerpt, subject: r.subject_id, path: pathOf(r.type, r.id) }))];
    const open = (x) => { close(); go(x.path); };
    const keys = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setAt((at + 1) % items.length); }
      if (e.key === 'ArrowUp') { e.preventDefault(); setAt((at - 1 + items.length) % items.length); }
      if (e.key === 'Enter' && items[at]) open(items[at]);
    };
    return html`<div class="fill" onKeyDown=${keys}><div class="palette-input"><${Icon} name="search" size=${20} /><input autofocus aria-label="Search everything" placeholder="Search courses, documents, lectures" value=${query} onInput=${(e) => type(e.target.value)} /><kbd>Esc</kbd></div>
      <div class="palette-results list">${items.map((x, i) => html`<button type="button" key=${x.key} class=${cx('item', i === at && 'on')} onMouseMove=${() => i !== at && setAt(i)} onClick=${() => open(x)}>
        <span class="item-icon"><${Icon} name=${x.icon} /></span><span class="grow"><strong class="clip">${x.title}</strong><span class="sub clip" style="display:block">${x.excerpt || x.note}</span></span>
        ${x.subject ? html`<${CourseTag} id=${x.subject} />` : x.excerpt && html`<span class="muted small">${x.note}</span>`}</button>`)}
        ${found?.error && html`<${Empty} icon="cloud-off" title="Search failed" text=${found.error.message} />`}
        ${!items.length && found && !found.error && html`<${Empty} icon="search-x" title="Nothing found" text="Try another word, or part of a sentence from the document." />`}</div></div>`;
  }, { size: 'palette' });
}

// ------------------------------------------------------------ notifications
const ALERT_ICONS = { success: 'circle-check', error: 'circle-alert', warning: 'triangle-alert', reminder: 'alarm-clock', info: 'info' };
function Notifications({ close }) {
  const { alerts: list, unread } = alerts.use(), box = useRef();
  useEffect(() => {
    const away = (e) => { if (!hasDialog() && !box.current?.contains(e.target) && !e.target.closest('.bell')) close(); };
    const esc = (e) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, []);
  const open = async (a) => {
    const [type, id] = String(a.related_id || '').split(':');
    if (!a.is_read) attempt(async () => { await api.post('alerts/read', { ids: [a.id] }); await loadAlerts(); });
    const to = { capture: `capture/${id}`, recording: `recordings/${id}`, class: 'timetable', timetable: 'timetable', device: 'capture' }[type];
    if (to) { close(); go(to); }
  };
  return html`<div class="panel-pop glass" ref=${box} role="dialog" aria-label="Notifications"><header><h3 class="grow">Notifications</h3>
      ${unread > 0 && html`<${Button} size="small" kind="ghost" onClick=${() => attempt(async () => { await api.post('alerts/read'); await loadAlerts(); })}>Mark all as read<//>`}
      ${list.length > 0 && html`<${Button} size="small" kind="ghost" icon="trash-2" tip="Delete all" onClick=${async () => (await confirm({ title: 'Delete all notifications?', text: 'Your documents and recordings are not affected.' })) && attempt(async () => { await api.del('alerts'); await loadAlerts(); })} />`}</header>
    ${list.length ? html`<div class="list">${list.map((a) => html`<button type="button" class="item" key=${a.id} onClick=${() => open(a)}><span class="item-icon"><${Icon} name=${ALERT_ICONS[a.kind] || 'info'} /></span>
      <span class="grow"><strong>${a.title}</strong><span class="sub">${a.message}</span><br /><span class="sub num">${fmtWhen(a.created_at)}</span></span>${!a.is_read && html`<${Dot} color="var(--accent)" />`}</button>`)}</div>`
    : html`<${Empty} icon="bell" title="Nothing new" text="Class reminders and finished documents appear here." />`}</div>`;
}

/** Seconds since the recording started, refreshed every second. */
export function useElapsed(recording) {
  const [, tick] = useState(0);
  useEffect(() => { if (recording.state !== 'recording') return undefined; const t = setInterval(() => tick((n) => n + 1), 500); return () => clearInterval(t); }, [recording.state]);
  return recording.started_at ? Math.max(0, Date.now() / 1000 - recording.started_at) : 0;
}

export function CapturePill() {
  const cam = camera.use(), { recording } = device.use(), elapsed = useElapsed(recording);
  const busy = recording.state === 'starting' || recording.state === 'stopping';
  const [led, text] = recording.state === 'recording' ? ['rec', `Recording ${fmtDuration(elapsed)}`] : busy ? ['warn', recording.state === 'starting' ? 'Starting' : 'Stopping']
    : cam.state === 'connected' ? ['ok', 'Camera on'] : cam.state === 'connecting' ? ['warn', 'Connecting'] : cam.state === 'error' ? ['error', 'Camera error'] : ['', 'Camera off'];
  const quick = () => attempt(async () => { const { id } = await takePicture(); go('capture/' + id); });
  return html`<button type="button" class=${cx('capture-pill', recording.state === 'recording' && 'recording')} aria-label=${text} onClick=${(e) => openMenu(e, [
    { label: 'Take a whiteboard picture', icon: 'camera', disabled: busy, run: quick }, { label: 'Open Smart Capture', icon: 'scan-text', run: () => go('capture') }])}>
    <span class=${'led ' + led} /><span class="num">${text}</span></button>`;
}

/** Online demo: says when the Wokwi board is recording. */
function DemoPill() {
  const { recording } = device.use(), elapsed = useElapsed(recording);
  useEffect(() => onEvent((e) => {
    if (e.type !== 'demo' || route.get().page === 'capture') return;
    toast.info(e.what === 'photo' ? 'The Wokwi board asked for a picture.' : 'The Wokwi board stopped the simulated recording.', { label: 'Open', run: () => go('capture') });
  }), []);
  return recording.state === 'recording' ? html`<a class="capture-pill recording" href="#/capture"><span class="led rec" /><span class="num">Simulated recording ${fmtDuration(elapsed)}</span></a>`
    : html`<span class="demo-note">Online demo, read only</span>`;
}

async function stopServer() {
  if (!(await confirm({ title: 'Stop EduVision AI?', text: 'Class reminders and the Wokwi link stop too. Anything still being processed continues the next time you open it.', action: 'Stop' }))) return;
  attempt(async () => { await api.post('system/stop'); stopped.set(true); });
}

function Topbar({ title }) {
  const s = settings.use(), { unread } = alerts.use(), [panel, setPanel] = useState(false);
  useEffect(() => route.subscribe(() => setPanel(false)), []);
  const name = s['profile.name'] || '', initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return html`<header class="topbar"><h1 class="title clip">${title}</h1>
    <button type="button" class="globalsearch" aria-label="Search" onClick=${openSearch}><${Icon} name="search" size=${16} /><span>Search</span><kbd>Ctrl K</kbd></button>
    ${DEMO ? html`<${DemoPill} />` : html`<${CapturePill} />`}
    <${Button} kind="ghost" icon=${isDark(s) ? 'sun' : 'moon'} tip=${isDark(s) ? 'Light mode' : 'Dark mode'} onClick=${() => save({ 'appearance.theme': isDark(s) ? 'light' : 'dark' })} />
    <span class="bell"><${Button} kind="ghost" icon="bell" tip=${unread ? `${unread} unread notifications` : 'Notifications'} class=${panel && 'on'} onClick=${() => setPanel(!panel)} />${unread > 0 && html`<i />`}</span>
    <button type="button" class="avatar" aria-label="Profile" data-tip=${name || 'Set your profile'} onClick=${(e) => openMenu(e, [
      { label: 'Profile', icon: 'user', run: () => go('settings/profile') }, { label: 'Appearance', icon: 'palette', run: () => go('settings/appearance') }, null,
      { label: 'All settings', icon: 'settings-2', run: () => go('settings') }, ...(DEMO ? [] : [{ label: 'Stop EduVision AI', icon: 'power', run: stopServer }])], { title: name || 'No name yet' })}>${initials || html`<${Icon} name="user" size=${17} />`}</button>
    ${panel && html`<${Notifications} close=${() => setPanel(false)} />`}</header>`;
}

export function Shell({ page, title, flush, children }) {
  const s = settings.use(), connected = online.use(), main = useRef(), { id } = route.use();
  useEffect(() => { main.current.scrollTop = 0; }, [page, id]);
  useEffect(() => {
    const keys = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !hasDialog()) { e.preventDefault(); openSearch(); } };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);
  return html`<div class=${cx('shell', s['appearance.sidebar_collapsed'] && 'collapsed')}><${Sidebar} page=${page} />
    <div class="main"><div><${Topbar} title=${title} />${!connected && html`<div class="offline" role="alert"><${Icon} name="unplug" />The EduVision server is not responding. Reconnecting.</div>`}</div>
      <main class=${cx('page', flush && 'flush')} ref=${main}><div class="page-in" key=${page}>${children}</div></main></div></div>`;
}
