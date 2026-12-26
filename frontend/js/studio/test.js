// Test of the classroom devices: the Wokwi simulation beside the 3D room, and what each device is doing.
import { html, settings, fmtTime } from '../core.js';
import { Icon, Button, cx } from '../ui.js';
import { board, photoLight } from '../board.js';
import { TYPES } from './catalog.js';

export const IOT = ['esp32', 'camera', 'microphone', 'push_button', 'led'];
export const devicesOf = (objects) => objects.filter((o) => IOT.includes(o.type) && (o.type !== 'camera' || o.camera?.iot)).sort((a, b) => IOT.indexOf(a.type) - IOT.indexOf(b.type));

function stateOf(o, b) {
  if (!b.online) return ['', 'Off'];
  const pressed = o.color === 'red' ? b.photo : b.record;
  return {
    esp32: () => ['ok', 'Online'], camera: () => (b.recording ? ['rec', 'Filming'] : photoLight(b) ? ['ok', 'Picture'] : ['ok', 'Ready']),
    microphone: () => (b.recording ? ['rec', 'Listening'] : ['ok', 'Ready']), push_button: () => (pressed ? ['ok', `Pressed ${fmtTime(new Date(pressed))}`] : ['', 'Not pressed']),
    led: () => ((o.color === 'blue' ? b.recording : photoLight(b)) ? ['rec', 'On'] : ['', 'Off']),
  }[o.type]();
}

export function TestPanel({ objects, select, addKit, close }) {
  const b = board.use(), url = settings.use()['wokwi.project_url'], devices = devicesOf(objects);
  const step = !b.online ? 'Press the green play button of the simulation. The ESP32 is online after a minute at most.' : b.record || b.photo ? `${fmtTime(b.log[0].at)}  ${b.log[0].text}`
    : 'The ESP32 is online. Press the green button to record and the red one for a picture: the devices react here and in the room. If the text window hides the board, close it with the arrow in its corner.';
  return html`<section class="test-panel" aria-label="Device test"><header class="row"><h3>Device test</h3><span class=${cx('led', b.online && 'ok')} /><span class="small muted grow">${b.online ? 'Simulation running' : 'Simulation not started'}</span>
      <${Button} size="small" icon="external-link" onClick=${() => window.open(url, '_blank', 'noopener')}>New tab<//><${Button} size="small" kind="ghost" icon="x" tip="Close" onClick=${close} /></header>
    <iframe src=${url} title="Wokwi simulation of the classroom devices" allow="clipboard-write; fullscreen" />
    <div class="test-info"><p class="small" aria-live="polite">${step}</p>
      ${devices.length ? html`<div class="test-devices">${devices.map((o) => { const [led, text] = stateOf(o, b); return html`<button type="button" key=${o.id} onClick=${() => select(o.id)} data-tip=${`${o.pins || TYPES[o.type].label}. Click to see it in the room`}><${Icon} name=${TYPES[o.type].icon} size=${17} /><strong class="clip grow">${o.name}</strong><span class="small muted">${text}</span><span class=${'led ' + led} /></button>`; })}</div>`
        : html`<div class="notice"><${Icon} name="cpu" /><span class="grow">This classroom has no device yet.</span><${Button} size="small" onClick=${addKit}>Add the devices<//></div>`}</div></section>`;
}
