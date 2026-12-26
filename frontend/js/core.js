// State, API access, live events, routing and formatting. No interface here.
import { html, render, createContext, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'preact';
export { html, render, createContext, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback };

export const CLIENT = 'w' + Math.random().toString(36).slice(2, 12);
const BASE = '/api/v2/';
export const ONLINE = 'online' in document.documentElement.dataset;     // hosted version with accounts (backend/online.py)
export const PLACE = ONLINE ? 'votre espace en ligne' : 'cet ordinateur';
const LARGEST = 4 * 1024 * 1024;                                        // limit of the hosting for one file

// ------------------------------------------------------------ observable state
export function createStore(value) {
  const listeners = new Set();
  return {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? next(value) : next;
      listeners.forEach((l) => l(value));
    },
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    use() {
      const [, refresh] = useState(0);
      useLayoutEffect(() => { refresh((n) => n + 1); return this.subscribe(() => refresh((n) => n + 1)); }, []);
      return value;
    },
  };
}

// ------------------------------------------------------------ API
export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

async function failure(response) {
  let data = {};
  try { data = await response.json(); } catch { /* not JSON: the status is enough */ }
  return new ApiError(data.error || `Le serveur a répondu ${response.status}`, response.status, data.code);
}

/** The session has ended: the sign-in page takes the place of the application. */
function signedOut(error) { if (error.code === 'signin') user.set(null); return error; }

// Online the server cannot announce changes: the page tells itself what to load again, and starts the waiting work.
const TOUCHES = { captures: ['captures', 'documents'], recordings: ['recordings', 'documents'], documents: ['documents'], folders: ['documents'], courses: ['courses'], timetable: ['timetable'], models: ['models'] };
export const work = { start: null };          // set by online.js
function changed(path, jobs) {
  if (!ONLINE) return;
  (TOUCHES[path.split(/[/?]/)[0]] || []).forEach((type) => emit({ type }));
  if (jobs) work.start?.();
}

export async function request(method, path, body, options = {}) {
  let response;
  const raw = body instanceof FormData || body instanceof Blob;
  try {
    response = await fetch(BASE + path, {
      method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      headers: body === undefined || raw ? {} : { 'Content-Type': 'application/json' }, ...options,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('Le serveur EduVision ne répond pas', 0);
  }
  if (!response.ok) throw signedOut(await failure(response));
  if (method !== 'GET') changed(path, response.headers.get('X-Jobs'));
  return options.stream ? response : response.json();
}
export const api = {
  url: (path) => BASE + path,
  get: (path, options) => request('GET', path, undefined, options),
  post: (path, body = {}, options) => request('POST', path, body, options),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
};

export const uploads = createStore([]);   // files being sent: {id, name, percent}

export function uploadFile(path, file, fields = {}) {
  if (ONLINE && file.size > LARGEST) return Promise.reject(new ApiError(`${file.name} dépasse 4 Mo, la limite de la version en ligne`, 413));
  const id = Math.random();
  const show = (percent) => uploads.set((list) => list.map((u) => (u.id === id ? { ...u, percent } : u)));
  uploads.set((list) => [...list, { id, name: file.name, percent: 0 }]);
  return new Promise((resolve, reject) => {
    const form = new FormData();
    Object.entries(fields).forEach(([k, v]) => v !== null && v !== undefined && v !== '' && form.append(k, v));
    form.append('file', file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', BASE + path);
    xhr.upload.onprogress = (e) => e.lengthComputable && show(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status < 300) { resolve(data); changed(path, xhr.getResponseHeader('X-Jobs')); }
      else reject(signedOut(new ApiError(data.error || `Le serveur a répondu ${xhr.status}`, xhr.status, data.code)));
    };
    xhr.onerror = () => reject(new ApiError('L’envoi a été interrompu', 0));
    xhr.send(form);
  }).finally(() => uploads.set((list) => list.filter((u) => u.id !== id)));
}

// ------------------------------------------------------------ live events
const handlers = new Set();
export const online = createStore(true);
export function onEvent(fn) { handlers.add(fn); return () => handlers.delete(fn); }
export function emit(event) { handlers.forEach((h) => h(event)); }

export const DESKTOP = /QtWebEngine/.test(navigator.userAgent);      // desktop/main.py grants the camera and notifications itself

/** Browsers allow six connections per site and each live tab holds one. So only these stay live: visible tabs,
    a tab that films (`busy`), and one tab in the background for the reminders and the device. */
export async function connectEvents(busy = () => false) {
  if (ONLINE) { (await import('./online.js')).connectOnline(); return; }       // no server events online: the page listens to the board itself
  // The server prefers a window that may already use the camera: a hidden permission question would block a recording.
  const permission = await navigator.permissions?.query({ name: 'camera' }).catch(() => null);
  let source = null, lost = false, keeper = !navigator.locks;
  const open = () => {
    const allowed = DESKTOP ? 'granted' : permission?.state || '';
    source = new EventSource(`${BASE}events?client=${CLIENT}&camera=${allowed}`);
    source.onmessage = (m) => emit(JSON.parse(m.data));
    source.onopen = () => { online.set(true); stopped.set(false); if (lost) emit({ type: 'reload' }); lost = false; };
    source.onerror = () => { lost = true; online.set(false); };
  };
  const close = () => { source?.close(); source = null; lost = true; };      // reloads its data when it comes back
  const update = () => {
    const live = keeper || !document.hidden || busy();
    if (live && !source) open(); else if (!live && source) close();
  };
  if (permission) permission.onchange = () => { if (source) { close(); update(); } };
  document.addEventListener('visibilitychange', update);
  setInterval(update, 5000);                                                // a hidden tab that has finished filming
  navigator.locks?.request('eduvision-background', () => { keeper = true; update(); return new Promise(() => {}); });      // passes to another tab when this one closes
  update();
}

// ------------------------------------------------------------ data loading
const cache = new Map();

/** Loads a resource, keeps the last value while refreshing, and reloads it when one of the events arrives. */
export function useData(path, events = []) {
  const [state, setState] = useState({ path, data: cache.get(path), error: null });
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api.get(path);
      cache.set(path, data);
      if (current.current === path) setState({ path, data, error: null });
    } catch (error) {
      if (current.current === path) setState((s) => ({ path, data: s.path === path && error.status !== 404 ? s.data : undefined, error }));
    }
  }, [path]);
  useEffect(() => {
    reload();
    let timer;
    const off = onEvent((e) => {
      if (e.type !== 'reload' && !events.includes(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    });
    return () => { off(); clearTimeout(timer); };
  }, [reload]);
  const same = state.path === path;
  const data = same ? state.data : cache.get(path);
  return { data, error: same ? state.error : null, loading: data === undefined && !(same && state.error), reload };
}

// ------------------------------------------------------------ shared data
export const settings = createStore({});
export const hasKey = createStore(false);
export const user = createStore(null);          // online: {name, email, guest}, or null before signing in
export const courses = createStore([]);
export const device = createStore({ enabled: false, broker: 'disabled', device: 'offline', recording: { state: 'idle' } });
export const alerts = createStore({ alerts: [], unread: 0 });

export const loadSettings = async () => { const r = await api.get('settings'); settings.set(r.values); hasKey.set(r.has_api_key); };
export const loadCourses = async () => courses.set((await api.get('courses')).courses);
export const loadAlerts = async () => alerts.set(await api.get('alerts'));
export const loadDevice = async () => device.set(ONLINE ? { ...device.get(), enabled: true, broker: 'connecting', topic: settings.get()['iot.topic'] } : await api.get('device'));

/** Applies a setting at once and stores it; puts the old value back when the server refuses it. */
export async function saveSettings(changes) {
  const before = settings.get();
  settings.set({ ...before, ...changes });
  try {
    await api.patch('settings', changes);
  } catch (error) {
    const restored = Object.fromEntries(Object.keys(changes).map((k) => [k, before[k]]));
    settings.set({ ...settings.get(), ...restored });
    throw error;
  }
}
export const courseById = (id) => courses.get().find((c) => c.id === id);

// ------------------------------------------------------------ routing
const parse = () => {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [page = '', id = ''] = path.split('/');
  return { page: page || 'home', id: decodeURIComponent(id), query: Object.fromEntries(new URLSearchParams(query)) };
};
export const route = createStore(parse());
export const stopped = createStore(false);      // the user has stopped the server
let leaveGuard = null;     // async () => boolean, set by a page with unsaved work
let lastHash = location.hash;
export const setLeaveGuard = (fn) => { leaveGuard = fn; };
window.addEventListener('hashchange', async () => {
  if (location.hash === lastHash) return;
  const wanted = location.hash;
  if (leaveGuard) {
    history.replaceState(null, '', lastHash || '#/');
    if (!(await leaveGuard())) return;
    leaveGuard = null;
    history.replaceState(null, '', wanted);
  }
  lastHash = wanted;
  route.set(parse());
});
export const go = (path) => { location.hash = '#/' + path; };
/** Address of the classroom prepared with the devices: where the online version opens. */
export const roomPath = async () => { const { classrooms } = await api.get('classrooms'); const room = classrooms.find((c) => c.name.includes('connectée')) || classrooms[0]; return room ? 'studio/' + room.id : 'studio'; };
export const pathOf = (type, id) => ({
  course: `courses/${id}`, document: `documents/${id}`, capture: `capture/${id}`, recording: `recordings/${id}`, classroom: `studio/${id}`,
}[type] || 'overview');

// ------------------------------------------------------------ formatting
const LOCALE = 'fr-FR';
export const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
export const toDate = (v) => (v instanceof Date ? v : new Date(/^\d{4}-\d\d-\d\d$/.test(v) ? v + 'T00:00:00' : v));
export const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
export const mondayOf = (d) => addDays(toDate(isoDay(d)), -((d.getDay() + 6) % 7));
export const fmtDay = (v, options = { weekday: 'long', day: 'numeric', month: 'long' }) => toDate(v).toLocaleDateString(LOCALE, options);
export const fmtTime = (v) => toDate(v).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export function fmtWhen(v) {
  const d = toDate(v), days = Math.round((toDate(isoDay(new Date())) - toDate(isoDay(d))) / 864e5);
  if (days === 0) return `Aujourd’hui, ${fmtTime(d)}`;
  if (days === 1) return `Hier, ${fmtTime(d)}`;
  return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }) + `, ${fmtTime(d)}`;
}
export const fmtDuration = (s) => {
  if (s === null || s === undefined || !isFinite(s)) return '';
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
  return (h ? `${h}:${String(m).padStart(2, '0')}` : m) + ':' + String(t % 60).padStart(2, '0');
};
export function fmtSize(b) {
  if (b < 1024) return `${b} o`;
  const units = ['Ko', 'Mo', 'Go', 'To'];
  let i = -1;
  do { b /= 1024; i += 1; } while (b >= 1024 && i < 3);
  return `${b < 10 ? b.toFixed(1).replace('.', ',') : Math.round(b)} ${units[i]}`;
}
export const plural = (n, word, many = word + 's') => `${n} ${n < 2 ? word : many}`;
export const debounce = (fn, ms) => { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(t); return d; };
export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
