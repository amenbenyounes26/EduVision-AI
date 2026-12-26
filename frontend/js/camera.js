// The computer's camera: preview, pictures and recordings. The server decides when a recording starts or stops
// (button in the app or on the IoT device); this module drives the hardware and reports what really happens.
import { ONLINE, api, createStore, settings, device, onEvent, uploadFile, CLIENT } from './core.js';
import { toast } from './ui.js';

// state: disconnected, connecting, connected, error
export const camera = createStore({ state: 'disconnected', error: null, stream: null, label: '', size: '', mic: false, saving: 0 });
export const inputs = createStore({ video: [], audio: [], known: false });
const patch = (changes) => camera.set((c) => ({ ...c, ...changes }));

let viewers = 0;          // pages showing the preview
let opening = null;
let recorder = null;      // {session, media, position, queue, failed}
let releaseTimer;

const REASONS = {
  NotAllowedError: 'L’accès à la caméra a été refusé. Cliquez sur l’icône à gauche de l’adresse, autorisez la caméra, puis réessayez. Si elle reste bloquée, vérifiez dans Windows : Paramètres, Confidentialité, Caméra.',
  NotFoundError: 'Aucune caméra trouvée. Branchez-en une et réessayez.',
  NotReadableError: 'La caméra est déjà utilisée par une autre application. Fermez-la et réessayez.',
  OverconstrainedError: 'La caméra choisie n’est pas branchée. Choisissez-en une autre dans Paramètres, Caméra.',
};
export const reasonOf = (error) => REASONS[error.name] || error.message || 'La caméra n’a pas pu démarrer';

export async function refreshInputs() {
  if (!navigator.mediaDevices) return;
  const list = await navigator.mediaDevices.enumerateDevices();
  const pick = (kind) => list.filter((d) => d.kind === kind && d.deviceId && !['default', 'communications'].includes(d.deviceId)).map((d) => ({ id: d.deviceId, label: d.label || 'Appareil sans nom' }));
  inputs.set({ video: pick('videoinput'), audio: pick('audioinput'), known: true });
}

export function openCamera() {
  if (camera.get().stream) return Promise.resolve(camera.get().stream);
  if (!opening) opening = start().finally(() => { opening = null; });
  return opening;
}

async function start() {
  patch({ state: 'connecting', error: null });
  const s = settings.get(), [width, height] = s['camera.resolution'].split('x').map(Number);
  const video = { width: { ideal: width }, height: { ideal: height }, ...(s['camera.device_id'] && { deviceId: { exact: s['camera.device_id'] } }) };
  const audio = s['camera.record_audio'] && { echoCancellation: false, noiseSuppression: true, ...(s['camera.microphone_id'] && { deviceId: { exact: s['camera.microphone_id'] } }) };
  try {
    if (!navigator.mediaDevices) throw new Error('Cette fenêtre ne peut pas utiliser de caméra');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio });
    } catch (error) {
      if (!audio) throw error;
      stream = await navigator.mediaDevices.getUserMedia({ video });       // no microphone: images still work
      toast.info('Aucun micro disponible : les enregistrements n’auront pas de son');
    }
    const track = stream.getVideoTracks()[0], real = track.getSettings();
    track.onended = () => { lost('La caméra a été débranchée'); };
    patch({ state: 'connected', stream, label: track.label, size: real.width ? `${real.width} x ${real.height}` : '', mic: stream.getAudioTracks().length > 0 });
    refreshInputs();
    return stream;
  } catch (error) {
    const message = reasonOf(error);
    patch({ state: 'error', error: message, stream: null });
    throw new Error(message);
  }
}

function lost(message) {
  stopTracks();
  patch({ state: 'error', error: message, stream: null });
  if (recorder) stopRecorder();                       // what was filmed is kept
}
function stopTracks() { camera.get().stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); }); }

export function closeCamera() {
  if (recorder) return;
  stopTracks();
  patch({ state: 'disconnected', stream: null, label: '', size: '', error: null });
}
/** Keeps the camera on while a page shows it. Returns the function that releases it. */
export function watchCamera() {
  viewers += 1;
  clearTimeout(releaseTimer);
  return () => { viewers -= 1; release(); };
}
function release() {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => { if (!viewers && !recorder && !opening) closeCamera(); }, 800);
}
export async function restartCamera() {
  if (recorder || !camera.get().stream) return;
  closeCamera();
  await openCamera();
}

// ------------------------------------------------------------ picture
function isBlack(source) {
  const small = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }), pen = small.getContext('2d');
  pen.drawImage(source, 0, 0, 32, 18);
  return pen.getImageData(0, 0, 32, 18).data.every((v, i) => i % 4 === 3 || v < 12);
}

/** Picture of the camera, as a JPEG. */
export async function grabPicture() {
  const wasOpen = !!camera.get().stream;
  const stream = await openCamera();
  try {
    const video = Object.assign(document.createElement('video'), { srcObject: stream, muted: true, playsInline: true });
    await video.play();
    await new Promise((r) => setTimeout(r, wasOpen ? 60 : 1300));          // exposure needs a moment after start-up
    if (!video.videoWidth) throw new Error('La caméra n’envoie aucune image');
    const canvas = Object.assign(document.createElement('canvas'), { width: video.videoWidth, height: video.videoHeight });
    let dark = true;
    for (let i = 0; dark && i < 8; i += 1) {                                // some cameras send black images first
      if (i) await new Promise((r) => setTimeout(r, 300));
      canvas.getContext('2d').drawImage(video, 0, 0);
      dark = isBlack(canvas);
    }
    video.srcObject = null;
    if (dark) throw new Error('L’image de la caméra est noire. Vérifiez que l’objectif n’est pas couvert.');
    return await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.93));
  } finally { release(); }
}
export async function takePicture({ source = 'camera', session, subject_id } = {}) {
  const blob = await grabPicture();
  return uploadFile('captures', new File([blob], 'whiteboard.jpg', { type: 'image/jpeg' }), { source, session, subject_id, captured_at: new Date().toISOString() });
}

// ------------------------------------------------------------ recording
const report = (session, state, error) => api.post('device/camera', { session, state, error });

async function startRecorder(session) {
  try {
    const stream = await openCamera();
    const type = ['video/webm;codecs=vp8,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error('Cette fenêtre ne peut pas enregistrer de vidéo');
    const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2_500_000 });
    const mine = { session, media, position: 0, queue: Promise.resolve(), failed: null, started: new Date().toISOString() };
    recorder = mine;
    media.ondataavailable = (e) => e.data.size && send(mine, e.data);
    media.onerror = () => { mine.failed = 'L’enregistrement s’est arrêté de façon inattendue'; stopRecorder(); };
    media.onstop = () => finish(mine);
    await new Promise((resolve, reject) => { media.onstart = resolve; setTimeout(() => reject(new Error('La caméra n’a pas commencé à enregistrer')), 5000); media.start(2000); });
    await report(session, 'recording');
  } catch (error) {
    if (recorder?.session === session) { recorder.discard = true; stopRecorder(); }
    report(session, 'error', error.message).catch(() => {});
    release();
  }
}

/** Pieces are sent in order while recording, so a crash loses two seconds at most. */
function send(mine, blob) {
  patch({ saving: camera.get().saving + 1 });
  mine.queue = mine.queue.then(async () => {
    for (let attempt = 0; !mine.failed; attempt += 1) {
      try {
        const r = await api.post(`recordings/live/${mine.session}?position=${mine.position}`, blob);
        mine.position = r.position;
        return;
      } catch (error) {
        if (error.status || attempt >= 20) { mine.failed = error.message; return; }
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }).finally(() => patch({ saving: camera.get().saving - 1 }));
}
function stopRecorder() { if (recorder && recorder.media.state !== 'inactive') recorder.media.stop(); }

async function finish(mine) {
  recorder = null;
  if (!mine.discard) report(mine.session, 'stopped').catch(() => {});      // refused when the server already closed this recording
  await mine.queue;
  release();
  if (mine.failed) toast.error(new Error(`Une partie de l’enregistrement n’a pas pu être sauvegardée : ${mine.failed}`));
  if (!mine.position) return;
  try {
    await api.post(`recordings/live/${mine.session}/finish`, { started_at: mine.started });
    toast.ok('Enregistrement sauvegardé. Traitement en cours.', { label: 'Ouvrir', run: () => { location.hash = '#/recordings'; } });
  } catch (error) { toast.error(error); }
}

export const startRecording = async (via) => { if (ONLINE) location.hash = '#/capture'; else await api.post('device/start', { via, client: CLIENT }); };      // the online camera test is there
export const stopRecording = () => api.post('device/stop');

// ------------------------------------------------------------ orders from the server
export function startCameraService() {
  refreshInputs().catch(() => {});
  navigator.mediaDevices?.addEventListener('devicechange', () => refreshInputs().catch(() => {}));
  onEvent(async (e) => {
    if (e.type === 'device') device.set(e);
    if (e.type !== 'capture_command') return;
    if (e.action === 'start') startRecorder(e.session);
    if (e.action === 'stop' || e.action === 'cancel') {
      if (recorder?.session === e.session) stopRecorder();
      else if (e.action === 'stop') report(e.session, 'stopped').catch(() => {});
    }
    if (e.action === 'photo') {
      try {
        const { id } = await takePicture({ source: 'device', session: e.session });
        toast.ok('Photo prise par l’appareil', { label: 'Ouvrir', run: () => { location.hash = `#/capture/${id}`; } });
      } catch (error) { toast.error(new Error(`L’appareil a demandé une photo. ${error.message}`)); }
    }
  });
  window.addEventListener('beforeunload', (e) => { if (recorder) e.preventDefault(); });
}
