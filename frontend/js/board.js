// The Wokwi board as the page sees it: online or not, its buttons, its lights. It only reports: nothing here starts the camera of the visitor.
import { createStore, device, onEvent } from './core.js';

export const board = createStore({ online: false, recording: false, photo: 0, record: 0, log: [] });
const NAMES = { photo: ['photo', 'Bouton rouge : photo du tableau'], record_toggle: ['record', 'Bouton vert : enregistrement démarré ou arrêté'] };
const change = (changes) => board.set((b) => ({ ...b, ...changes }));

export function startBoard() {
  const follow = (state) => {
    const before = board.get(), real = state === 'recording';
    if (state === 'offline') change({ online: false, recording: false });
    else change({ online: true, recording: real || (before.recording && !before.real), real });
    if (before.online !== (state !== 'offline')) note(state === 'offline' ? 'ESP32 offline' : 'ESP32 connected');
  };
  const note = (text) => change({ log: [{ text, at: new Date() }, ...board.get().log].slice(0, 6) });
  let answer;
  follow(device.get().device);
  onEvent((e) => {
    if (e.type === 'device') follow(e.device);
    if (e.type !== 'board' || !NAMES[e.name]) return;
    const [key, text] = NAMES[e.name];
    change({ [key]: Date.now() });
    note(text);
    if (key === 'photo') setTimeout(() => change({}), 900);                                    // its light goes out
    // Without an order from the application, the board switches its own recording light after 1.5 seconds (sketch.ino, ANSWER_MS).
    // Two presses within that time are one change for the board.
    else { clearTimeout(answer); answer = setTimeout(() => { if (!board.get().real) change({ recording: !board.get().recording }); }, 1600); }
  });
}
export const photoLight = (b) => Date.now() - b.photo < 800;
