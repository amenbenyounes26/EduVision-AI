// Test of the classroom devices: the Wokwi simulation beside the 3D room, and what each device is doing.
import { html, settings, fmtTime } from '../core.js';
import { Icon, Button, cx } from '../ui.js';
import { board, photoLight } from '../board.js';
import { TYPES } from './catalog.js';

export const IOT = ['esp32', 'camera', 'microphone', 'push_button', 'led'];
export const devicesOf = (objects) => objects.filter((o) => IOT.includes(o.type) && (o.type !== 'camera' || o.camera?.iot)).sort((a, b) => IOT.indexOf(a.type) - IOT.indexOf(b.type));

function stateOf(o, b) {
  if (!b.online) return ['', 'Arrêt'];
  const pressed = o.color === 'red' ? b.photo : b.record;
  return {
    esp32: () => ['ok', 'En ligne'], camera: () => (b.recording ? ['rec', 'Filme'] : photoLight(b) ? ['ok', 'Photo'] : ['ok', 'Prêt']),
    microphone: () => (b.recording ? ['rec', 'Écoute'] : ['ok', 'Prêt']), push_button: () => (pressed ? ['ok', 'Appuyé'] : ['', 'Prêt']),
    led: () => ((o.color === 'blue' ? b.recording : photoLight(b)) ? ['rec', 'Allumée'] : ['', 'Arrêt']),
  }[o.type]();
}

export function TestPanel({ objects, select, addKit, close }) {
  const b = board.use(), url = settings.use()['wokwi.project_url'], devices = devicesOf(objects);
  const step = !b.online ? 'Appuyez sur le bouton vert de lecture de la simulation. L’ESP32 est en ligne en une minute au plus.' : b.record || b.photo ? `${fmtTime(b.log[0].at)}  ${b.log[0].text}`
    : 'L’ESP32 est en ligne. Appuyez sur le bouton vert pour enregistrer et sur le rouge pour une photo : les appareils réagissent ici et dans la salle. Si la fenêtre de texte cache la carte, fermez-la avec la flèche dans son coin.';
  return html`<section class="test-panel" aria-label="Test des appareils"><header class="row"><h3>Test des appareils</h3><span class=${cx('led', b.online && 'ok')} /><span class="small muted grow">${b.online ? 'Simulation en cours' : 'Simulation non démarrée'}</span>
      <${Button} size="small" icon="external-link" onClick=${() => window.open(url, '_blank', 'noopener')}>Nouvel onglet<//><${Button} size="small" kind="ghost" icon="x" tip="Fermer" onClick=${close} /></header>
    <iframe src=${url} title="Simulation Wokwi des appareils de la salle" allow="clipboard-write; fullscreen" />
    <div class="test-info"><p class="small" aria-live="polite">${step}</p>
      ${devices.length ? html`<div class="test-devices">${devices.map((o) => { const [led, text] = stateOf(o, b); return html`<button type="button" key=${o.id} onClick=${() => select(o.id)} data-tip=${`${o.pins || TYPES[o.type].label}. Cliquez pour le voir dans la salle`}><${Icon} name=${TYPES[o.type].icon} size=${17} /><strong class="clip grow">${o.name}</strong><span class="small muted">${text}</span><span class=${'led ' + led} /></button>`; })}</div>`
        : html`<div class="notice"><${Icon} name="cpu" /><span class="grow">Cette salle n’a pas encore d’appareil.</span><${Button} size="small" onClick=${addKit}>Ajouter les appareils<//></div>`}</div></section>`;
}
