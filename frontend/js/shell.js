// Window frame: sidebar, top bar, global search, notifications.
import { html, useState, useEffect, useRef, ONLINE, user, api, route, go, pathOf, settings, saveSettings, courses, device, alerts, online, stopped, loadAlerts, debounce, fmtWhen, fmtDuration } from './core.js';
import { Icon, Button, openMenu, openModal, attempt, cx, Empty, CourseTag, Dot, confirm, hasDialog } from './ui.js';
import { camera, takePicture } from './camera.js';
import { startTour } from './tour.js';

export const PAGES = [
  { id: 'overview', label: 'Vue d’ensemble', icon: 'layout-grid' },
  { id: 'courses', label: 'Mes cours', icon: 'library' },
  { id: 'capture', label: 'Capture intelligente', icon: 'scan-text' },
  { id: 'timetable', label: 'Emploi du temps', icon: 'calendar-days' },
  { id: 'recordings', label: 'Enregistrements', icon: 'audio-lines' },
  { id: 'assistant', label: 'Assistant pédagogique IA', icon: 'message-circle-more' },
  { id: 'studio', label: 'Studio de salle 3D', icon: 'box' },
  { id: 'documents', label: 'Documents', icon: 'folder' },
  { id: 'settings', label: 'Paramètres', icon: 'settings-2' },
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
    p && !['overview', 'settings'].includes(p.id) && { label: `Masquer ${p.label}`, icon: 'eye-off', run: () => save({ 'appearance.sidebar_hidden': [...hidden, p.id] }) },
    ...pages.filter((x) => hidden.includes(x.id)).map((x) => ({ label: `Afficher ${x.label}`, icon: 'eye', run: () => save({ 'appearance.sidebar_hidden': hidden.filter((h) => h !== x.id) }) })),
    { label: 'Ordre par défaut', icon: 'rotate-ccw', run: () => save({ 'appearance.sidebar_order': [], 'appearance.sidebar_hidden': [] }) },
  ]);
  return html`<aside class="sidebar glass" onContextMenu=${(e) => customise(e)}>
    <a class="brand" href="#/" aria-label="EduVision AI, page d’accueil"><img src="/assets/icon.svg" alt="" /><span class="label">EduVision <b>AI</b></span></a>
    <nav class="nav" aria-label="Navigation principale">${pages.filter((p) => !hidden.includes(p.id)).map((p) => html`<a key=${p.id} href=${'#/' + p.id} draggable="true"
      class=${cx(p.id === page && 'on', over === p.id && 'drop')} aria-current=${p.id === page ? 'page' : undefined} aria-label=${p.label}
      data-tip=${collapsed || innerWidth < 1080 ? p.label : null} data-tip-side="right" onContextMenu=${(e) => customise(e, p)}
      onDragStart=${(e) => { dragged.current = p.id; e.dataTransfer.effectAllowed = 'move'; }} onDragEnd=${() => { dragged.current = null; setOver(null); }}
      onDragOver=${(e) => { if (dragged.current) { e.preventDefault(); setOver(p.id); } }} onDrop=${(e) => { e.preventDefault(); drop(p.id); }}>
      <${Icon} name=${p.icon} size=${19} /><span class="label clip">${p.label}</span></a>`)}</nav>
    <div class="sidebar-foot"><${Button} kind="ghost" icon=${collapsed ? 'panel-left-open' : 'panel-left-close'} tip=${collapsed ? 'Déplier la barre latérale' : 'Replier la barre latérale'}
      onClick=${() => save({ 'appearance.sidebar_collapsed': !collapsed })} /></div>
  </aside>`;
}

// ------------------------------------------------------------ global search
const TYPES = { course: ['book-open', 'Cours'], document: ['file-text', 'Document'], capture: ['scan-text', 'Tableau'], recording: ['audio-lines', 'Enregistrement'], classroom: ['box', '3D classroom'] };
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
    return html`<div class="fill" onKeyDown=${keys}><div class="palette-input"><${Icon} name="search" size=${20} /><input autofocus aria-label="Rechercher partout" placeholder="Cours, documents, enregistrements" value=${query} onInput=${(e) => type(e.target.value)} /><kbd>Échap</kbd></div>
      <div class="palette-results list">${items.map((x, i) => html`<button type="button" key=${x.key} class=${cx('item', i === at && 'on')} onMouseMove=${() => i !== at && setAt(i)} onClick=${() => open(x)}>
        <span class="item-icon"><${Icon} name=${x.icon} /></span><span class="grow"><strong class="clip">${x.title}</strong><span class="sub clip" style="display:block">${x.excerpt || x.note}</span></span>
        ${x.subject ? html`<${CourseTag} id=${x.subject} />` : x.excerpt && html`<span class="muted small">${x.note}</span>`}</button>`)}
        ${found?.error && html`<${Empty} icon="cloud-off" title="La recherche a échoué" text=${found.error.message} />`}
        ${!items.length && found && !found.error && html`<${Empty} icon="search-x" title="Aucun résultat" text="Essayez un autre mot, ou une partie de phrase du document." />`}</div></div>`;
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
      ${unread > 0 && html`<${Button} size="small" kind="ghost" onClick=${() => attempt(async () => { await api.post('alerts/read'); await loadAlerts(); })}>Tout marquer comme lu<//>`}
      ${list.length > 0 && html`<${Button} size="small" kind="ghost" icon="trash-2" tip="Tout supprimer" onClick=${async () => (await confirm({ title: 'Supprimer toutes les notifications ?', text: 'Vos documents et enregistrements ne changent pas.' })) && attempt(async () => { await api.del('alerts'); await loadAlerts(); })} />`}</header>
    ${list.length ? html`<div class="list">${list.map((a) => html`<button type="button" class="item" key=${a.id} onClick=${() => open(a)}><span class="item-icon"><${Icon} name=${ALERT_ICONS[a.kind] || 'info'} /></span>
      <span class="grow"><strong>${a.title}</strong><span class="sub">${a.message}</span><br /><span class="sub num">${fmtWhen(a.created_at)}</span></span>${!a.is_read && html`<${Dot} color="var(--accent)" />`}</button>`)}</div>`
    : html`<${Empty} icon="bell" title="Rien de nouveau" text="Les rappels de séance et les documents terminés s’affichent ici." />`}</div>`;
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
  const [led, text] = recording.state === 'recording' ? ['rec', `Enregistrement ${fmtDuration(elapsed)}`] : busy ? ['warn', recording.state === 'starting' ? 'Démarrage' : 'Arrêt en cours']
    : cam.state === 'connected' ? ['ok', 'Caméra activée'] : cam.state === 'connecting' ? ['warn', 'Connexion'] : cam.state === 'error' ? ['error', 'Erreur de caméra'] : ['', 'Caméra éteinte'];
  const quick = () => attempt(async () => { const { id } = await takePicture(); go('capture/' + id); });
  return html`<button type="button" class=${cx('capture-pill', recording.state === 'recording' && 'recording')} aria-label=${text} onClick=${(e) => openMenu(e, [
    { label: 'Photographier le tableau', icon: 'camera', disabled: busy, run: quick }, { label: 'Ouvrir la capture intelligente', icon: 'scan-text', run: () => go('capture') }])}>
    <span class=${'led ' + led} /><span class="num">${text}</span></button>`;
}

async function stopServer() {
  if (!(await confirm({ title: 'Arrêter EduVision AI ?', text: 'Les rappels de séance et la liaison Wokwi s’arrêtent aussi. Les traitements en cours reprendront à la prochaine ouverture.', action: 'Arrêter' }))) return;
  attempt(async () => { await api.post('system/stop'); stopped.set(true); });
}

export async function signOut() {
  if (user.get()?.guest && !(await confirm({ title: 'Quitter l’espace invité ?', text: 'Vous ne pourrez plus y revenir : ses cours et documents seront perdus.', action: 'Quitter' }))) return;
  attempt(async () => { await api.del('session'); location.hash = '#/'; location.reload(); });
}

function Topbar({ title }) {
  const s = settings.use(), { unread } = alerts.use(), [panel, setPanel] = useState(false);
  useEffect(() => route.subscribe(() => setPanel(false)), []);
  const name = s['profile.name'] || user.get()?.name || (user.get()?.guest ? 'Invité' : ''), initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return html`<header class="topbar"><h1 class="title clip">${title}</h1>
    <button type="button" class="globalsearch" aria-label="Rechercher" onClick=${openSearch}><${Icon} name="search" size=${16} /><span>Rechercher</span><kbd>Ctrl K</kbd></button>
    <${CapturePill} />
    <${Button} kind="ghost" icon=${isDark(s) ? 'sun' : 'moon'} tip=${isDark(s) ? 'Mode clair' : 'Mode sombre'} onClick=${() => save({ 'appearance.theme': isDark(s) ? 'light' : 'dark' })} />
    <span class="bell"><${Button} kind="ghost" icon="bell" tip=${unread ? `${unread} notifications non lues` : 'Notifications'} class=${panel && 'on'} onClick=${() => setPanel(!panel)} />${unread > 0 && html`<i />`}</span>
    <button type="button" class="avatar" aria-label="Profil" data-tip=${name || 'Compléter votre profil'} onClick=${(e) => openMenu(e, [
      { label: 'Profil', icon: 'user', run: () => go('settings/profile') }, { label: 'Apparence', icon: 'palette', run: () => go('settings/appearance') }, null,
      { label: 'Tous les paramètres', icon: 'settings-2', run: () => go('settings') }, ONLINE && { label: 'Visite guidée', icon: 'compass', run: startTour }, ONLINE ? { label: 'Se déconnecter', icon: 'log-out', run: signOut } : { label: 'Arrêter EduVision AI', icon: 'power', run: stopServer }], { title: name || 'Sans nom' })}>${initials || html`<${Icon} name="user" size=${17} />`}</button>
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
    <div class="main"><div><${Topbar} title=${title} />${!connected && html`<div class="offline" role="alert"><${Icon} name="unplug" />Le serveur EduVision ne répond pas. Reconnexion en cours.</div>`}</div>
      <main class=${cx('page', flush && 'flush')} ref=${main}><div class="page-in" key=${page}>${children}</div></main></div></div>`;
}
