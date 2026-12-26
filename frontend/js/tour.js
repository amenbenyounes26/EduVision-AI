// Guided tour of the online version: opens by itself on the first visit from this browser, and again from the profile menu.
import { html, useState, useEffect, useRef, createStore, route, go, user, roomPath, ONLINE } from './core.js';
import { Icon, Button, hasDialog, cx } from './ui.js';
import { board } from './board.js';

const step = createStore(null);                  // position in STEPS, or null when the tour is closed
const key = () => 'eduvision_tour:' + (user.get()?.guest ? 'guest' : user.get()?.email);
const seen = () => { try { return localStorage.getItem(key()); } catch { return true; } };
const close = () => { try { localStorage.setItem(key(), '1'); } catch { /* storage refused: the tour stays in the menu */ } step.set(null); };
export const startTour = () => step.set(0);

const STEPS = [
  { title: 'Welcome to EduVision AI', text: 'This tour shows what to test and where to click. It takes about two minutes, and you can use the page while it is open.' },
  { path: roomPath, at: '.studio-view .canvas', title: 'The connected classroom', text: 'The room is furnished. The ESP32, the camera, the microphone, the buttons and the lights are on the teacher’s desk. Drag to turn the view, scroll to come closer.' },
  { path: roomPath, at: '.test-panel iframe', title: 'Start the simulation', text: 'Press the green play button of Wokwi. The board connects in less than a minute.', done: (b) => b.online && 'The ESP32 is online' },
  { path: roomPath, at: '.test-panel', title: 'Press the buttons of the board', text: 'In Wokwi, the green button starts a recording: the blue light turns on. The red button takes a picture: the red light flashes. If the text window hides them, close it with the arrow in its corner. They never turn on your camera or microphone.', done: (b) => (b.record || b.photo) && 'The board answered' },
  { path: 'overview', at: '.quick button:nth-child(2)', title: 'Record a voice message', text: 'Allow the microphone, speak, then send. The message is written out and summarised.' },
  { path: 'documents', at: 'main.page', title: 'Add a document', text: 'Add a course file here, 4 MB at most. The assistant can then answer from it.' },
  { path: 'assistant', at: '.composer', title: 'Ask the assistant', text: 'Ask a question about the document. The answer shows its sources.' },
  { path: null, at: '.nav a[href="#/capture"]', title: 'Read a whiteboard', text: 'Smart Capture takes a picture of a board with your camera, reads its text and makes a PDF. The camera asks for your permission first.' },
  { path: null, at: '.avatar', title: 'The rest is yours', text: 'Add courses, change the appearance, move the furniture: this space is private. This menu opens the tour again.' },
];

/** Where the highlighted part is, or null when it is not on the page. */
function find(at) {
  const el = at && [...document.querySelectorAll(at)].find((x) => x.offsetWidth);
  if (!el) return null;
  const r = el.getBoundingClientRect(), x = Math.max(4, r.left - 6), y = Math.max(4, r.top - 6);
  return { x, y, w: Math.min(innerWidth - 4, r.right + 6) - x, h: Math.min(innerHeight - 4, r.bottom + 6) - y };
}
/** Beside the highlighted part where there is room, otherwise in a corner of it. */
function place(spot, w, h) {
  const gap = 14, fit = (v, max) => Math.max(12, Math.min(v, max - 12));
  if (!spot) return [(innerWidth - w) / 2, (innerHeight - h) / 2];
  const middle = fit(spot.y + spot.h / 2 - h / 2, innerHeight - h), centre = fit(spot.x + spot.w / 2 - w / 2, innerWidth - w);
  if (spot.x + spot.w + gap + w + 12 < innerWidth) return [spot.x + spot.w + gap, middle];
  if (spot.x - gap - w > 12) return [spot.x - gap - w, middle];
  if (spot.y + spot.h + gap + h + 12 < innerHeight) return [centre, spot.y + spot.h + gap];
  if (spot.y - gap - h > 12) return [centre, spot.y - gap - h];
  return [fit(spot.x + spot.w - w - 18, innerWidth - w), fit(spot.y + spot.h - h - 18, innerHeight - h)];
}

export function Tour() {
  const i = step.use(), b = board.use(), card = useRef(), [spot, setSpot] = useState(null), [size, setSize] = useState([340, 220]), now = STEPS[i], visitor = user.use(), { page } = route.use();
  useEffect(() => { if (ONLINE && visitor && page !== 'home' && step.get() === null && !seen()) startTour(); }, [visitor, page]);
  useEffect(() => {
    if (!now) return undefined;
    let current = true;
    if (now.path) Promise.resolve(typeof now.path === 'function' ? now.path() : now.path).then((p) => { if (current && location.hash.split('?')[0] !== '#/' + p) go(p); }, () => {});
    const look = () => {
      const next = find(now.at), box = card.current;
      setSpot((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
      if (box) setSize((old) => (old[0] === box.offsetWidth && old[1] === box.offsetHeight ? old : [box.offsetWidth, box.offsetHeight]));
    };
    look();
    const timer = setInterval(look, 200), keys = (e) => { if (e.key === 'Escape' && !hasDialog()) close(); };
    document.addEventListener('keydown', keys);
    card.current?.querySelector('.primary')?.focus({ preventScroll: true });
    return () => { current = false; clearInterval(timer); document.removeEventListener('keydown', keys); };
  }, [i]);
  if (!now || page === 'home') return null;
  const [x, y] = place(spot, ...size), last = i === STEPS.length - 1, good = now.done?.(b);
  return html`<div class="tour">${spot ? html`<div class="tour-spot" style=${`left:${spot.x}px;top:${spot.y}px;width:${spot.w}px;height:${spot.h}px`} />` : html`<div class="tour-veil" />`}
    <section class="tour-card" ref=${card} role="dialog" aria-label="Guided tour" style=${`left:${x}px;top:${y}px`}>
      <header class="row"><h3 class="grow">${now.title}</h3><${Button} size="small" kind="ghost" icon="x" tip="Close the tour" onClick=${close} /></header>
      <p aria-live="polite">${now.text}</p>${now.done && html`<p class=${cx('tour-done', good && 'on')}><${Icon} name=${good ? 'circle-check' : 'circle'} size=${16} />${good || 'Waiting for you to try it'}</p>`}
      <footer class="row"><span class="small muted num grow">${i ? `${i} of ${STEPS.length - 1}` : ''}</span>${i ? html`<${Button} size="small" kind="ghost" onClick=${() => step.set(i - 1)}>Back<//>` : html`<${Button} size="small" kind="ghost" onClick=${close}>Skip<//>`}
        <${Button} size="small" kind="primary" onClick=${() => (last ? close() : step.set(i + 1))}>${last ? 'Finish' : i ? 'Next' : 'Start the tour'}<//></footer></section></div>`;
}
