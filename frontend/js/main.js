// Start-up: shared data, live events, then one page at a time.
import { html, render, useState, useEffect, route, roomPath, courses, settings, alerts, stopped, user, api, ONLINE, DESKTOP, connectEvents, onEvent, loadSettings, loadCourses, loadAlerts, loadDevice } from './core.js';
import { Layers, Empty, Failed, Skeleton } from './ui.js';
import { Shell, PAGES, applyAppearance } from './shell.js';
import { camera, startCameraService } from './camera.js';
import { startBoard } from './board.js';
import { Tour } from './tour.js';
import Home from './pages/home.js';
import Login from './pages/login.js';

const modules = {};       // pages are loaded when they are first opened (the 3D engine is large)
const load = (page) => (modules[page] ||= import(`./pages/${page}.js`).catch((error) => { delete modules[page]; throw error; }));

function App() {
  const { page: wanted, id, query } = route.use(), [view, setView] = useState({}), list = courses.use(), home = wanted === 'home', over = stopped.use(), visitor = user.use();
  const locked = ONLINE && !visitor && !home, entry = ONLINE && wanted === 'login';
  const page = PAGES.some((p) => p.id === wanted) ? wanted : 'overview';
  useEffect(() => { if (entry && visitor) roomPath().catch(() => 'overview').then((path) => location.replace('#/' + path)); }, [entry, visitor]);
  useEffect(() => {
    if (locked) return undefined;
    let current = true;
    load(page).then((m) => current && setView({ page, View: m.default, flush: m.flush }), (error) => { console.error(error); if (current) setView({ page, error }); });
    return () => { current = false; };
  }, [page, locked]);
  const ready = view.page === page, course = page === 'courses' && id && list.find((c) => c.id === Number(id));
  const title = course ? course.name : PAGES.find((p) => p.id === page).label;
  useEffect(() => { document.title = home ? 'EduVision AI' : locked ? 'Connexion | EduVision AI' : `${title} | EduVision AI`; }, [title, home, locked]);
  if (over) return html`<div class="stopped"><${Empty} icon="power" title="EduVision AI est arrêté" text="Vous pouvez fermer cet onglet. Pour redémarrer, double-cliquez sur Ouvrir_EduVision_AI." /></div>`;
  if (locked) return html`<${Login} /><${Layers} />`;
  if (entry) return html`<${Layers} />`;          // signed in: the connected classroom is about to open
  if (home) return html`<${Home} /><${Layers} />`;
  return html`<${Shell} page=${page} title=${title} flush=${ready && view.flush}>
    ${!ready ? html`<${Skeleton} rows=${5} height=${88} />` : view.error ? html`<${Failed} error=${view.error} retry=${() => location.reload()} />` : html`<${view.View} id=${id} query=${query} />`}<//>${ONLINE && html`<${Tour} />`}<${Layers} />`;
}

/** Windows notification for what arrives while the user works elsewhere. */
async function notifyNew() {
  const known = new Set(alerts.get().alerts.map((a) => a.id));
  await loadAlerts();
  if (document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return;
  alerts.get().alerts.filter((a) => !a.is_read && !known.has(a.id)).slice(0, 3).forEach((a) => { const n = new Notification(a.title, { body: a.message, icon: '/assets/icon.svg' }); n.onclick = () => { window.focus(); n.close(); }; });
}

async function start() {
  const root = document.getElementById('app');
  try {
    if (ONLINE) user.set((await api.get('session')).user);
    if (ONLINE && !user.get()) { applyAppearance({ 'appearance.theme': 'dark' }); render(html`<${App} />`, root); return; }
    await loadSettings();
    await Promise.all([loadCourses(), loadAlerts(), loadDevice()]);
  } catch (error) {
    applyAppearance({ 'appearance.theme': 'system' });
    render(html`<${Failed} error=${error} retry=${() => location.reload()} />`, root);
    return;
  }
  settings.subscribe(applyAppearance);
  applyAppearance(settings.get());
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyAppearance(settings.get()));
  onEvent((e) => {
    const refresh = { settings: loadSettings, alert: notifyNew, courses: loadCourses, documents: loadCourses, timetable: loadCourses }[e.type];
    refresh?.().catch(() => {});             // the offline banner already tells the user
    if (e.type === 'reload') Promise.all([loadSettings(), loadCourses(), loadAlerts(), loadDevice()]).catch(() => {});
  });
  // Dropping a file outside a drop area must not replace the application by that file.
  ['dragover', 'drop'].forEach((n) => window.addEventListener(n, (e) => e.preventDefault()));
  startCameraService();
  startBoard();
  connectEvents(() => ['connecting', 'connected'].includes(camera.get().state) || camera.get().saving > 0);
  if (DESKTOP && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  render(html`<${App} />`, root);
}
start();
