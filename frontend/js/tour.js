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
  { title: 'Bienvenue dans EduVision AI', text: 'Cette visite montre quoi tester et où cliquer. Elle dure environ deux minutes, et la page reste utilisable pendant ce temps.' },
  { path: roomPath, at: '.studio-view .canvas', title: 'La salle connectée', text: 'La salle est meublée. L’ESP32, la caméra, le micro, les boutons et les LED sont sur le bureau de l’enseignant. Faites glisser pour tourner la vue, utilisez la molette pour vous approcher.' },
  { path: roomPath, at: '.test-panel iframe', title: 'Démarrer la simulation', text: 'Appuyez sur le bouton vert de lecture de Wokwi. La carte se connecte en moins d’une minute.', done: (b) => b.online && 'L’ESP32 est en ligne' },
  { path: roomPath, at: '.test-panel', title: 'Appuyer sur les boutons de la carte', text: 'Dans Wokwi, le bouton vert lance un enregistrement : la LED bleue s’allume. Le bouton rouge prend une photo : la LED rouge clignote. Si la fenêtre de texte les cache, fermez-la avec la flèche dans son coin. Ces boutons n’activent jamais votre caméra ni votre micro.', done: (b) => (b.record || b.photo) && 'La carte a répondu' },
  { path: 'overview', at: '.quick button:nth-child(2)', title: 'Enregistrer un message vocal', text: 'Autorisez le micro, parlez, puis envoyez. Le message est transcrit et résumé.' },
  { path: 'documents', at: 'main.page', title: 'Ajouter un document', text: 'Ajoutez ici un fichier de cours, 4 Mo au plus. L’assistant peut ensuite s’en servir pour répondre.' },
  { path: 'assistant', at: '.composer', title: 'Interroger l’assistant', text: 'Posez une question sur le document. La réponse indique ses sources.' },
  { path: null, at: '.nav a[href="#/capture"]', title: 'Lire un tableau', text: 'La capture intelligente photographie un tableau avec votre caméra, lit son texte et crée un PDF. La caméra demande d’abord votre autorisation.' },
  { path: null, at: '.avatar', title: 'Le reste est à vous', text: 'Ajoutez des cours, changez l’apparence, déplacez les meubles : cet espace est privé. Ce menu permet de revoir la visite.' },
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
    <section class="tour-card" ref=${card} role="dialog" aria-label="Visite guidée" style=${`left:${x}px;top:${y}px`}>
      <header class="row"><h3 class="grow">${now.title}</h3><${Button} size="small" kind="ghost" icon="x" tip="Fermer la visite" onClick=${close} /></header>
      <p aria-live="polite">${now.text}</p>${now.done && html`<p class=${cx('tour-done', good && 'on')}><${Icon} name=${good ? 'circle-check' : 'circle'} size=${16} />${good || 'À vous d’essayer'}</p>`}
      <footer class="row"><span class="small muted num grow">${i ? `${i} sur ${STEPS.length - 1}` : ''}</span>${i ? html`<${Button} size="small" kind="ghost" onClick=${() => step.set(i - 1)}>Retour<//>` : html`<${Button} size="small" kind="ghost" onClick=${close}>Passer<//>`}
        <${Button} size="small" kind="primary" onClick=${() => (last ? close() : step.set(i + 1))}>${last ? 'Terminer' : i ? 'Suivant' : 'Commencer la visite'}<//></footer></section></div>`;
}
