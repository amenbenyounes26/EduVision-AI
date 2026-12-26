// Voice messages: speak, listen again, send. Only the microphone is used. The message becomes a lecture and is transcribed.
import { html, useState, useEffect, useRef, ONLINE, settings, uploadFile, go, fmtDuration } from './core.js';
import { Icon, Button, CourseSelect, openModal, toast, cx } from './ui.js';

const KINDS = [['audio/webm;codecs=opus', 'webm'], ['audio/mp4', 'm4a'], ['audio/ogg;codecs=opus', 'ogg']];
const BITS = 32000, LONGEST = ONLINE ? 15 * 60 : 3 * 3600;      // online a file is limited to 4 MB
const BARS = 56;
const REASONS = {
  NotAllowedError: 'L’accès au micro a été refusé. Cliquez sur l’icône à gauche de l’adresse, autorisez le micro, puis réessayez.',
  NotFoundError: 'Aucun micro trouvé. Branchez-en un et réessayez.', NotReadableError: 'Le micro est utilisé par une autre application. Fermez-la et réessayez.',
};

async function openMicrophone() {
  if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('Ce navigateur ne peut pas enregistrer de son');
  const id = settings.get()['camera.microphone_id'], audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...(id && { deviceId: { exact: id } }) } });
  } catch (error) {
    if (error.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ audio });       // the chosen one is not connected
    throw error;
  }
}

/** One recording: microphone, recorder and level meter. */
async function startVoice() {
  const stream = await openMicrophone(), kind = KINDS.find(([type]) => MediaRecorder.isTypeSupported(type));
  if (!kind) { stream.getTracks().forEach((t) => t.stop()); throw new Error('Ce navigateur ne peut pas enregistrer de son'); }
  const media = new MediaRecorder(stream, { mimeType: kind[0], audioBitsPerSecond: BITS }), pieces = [], levels = [];
  const context = new AudioContext(), meter = context.createAnalyser(), wave = new Uint8Array(256);
  meter.fftSize = 256;
  context.createMediaStreamSource(stream).connect(meter);
  context.resume().catch(() => {});
  let spoken = 0, since = performance.now();
  const seconds = () => (spoken + (media.state === 'recording' ? performance.now() - since : 0)) / 1000;
  const timer = setInterval(() => {
    if (media.state !== 'recording') return;
    meter.getByteTimeDomainData(wave);
    levels.push(Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / wave.length) * 4.5));
  }, 80);
  const release = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); context.close().catch(() => {}); };
  media.ondataavailable = (e) => e.data.size && pieces.push(e.data);
  media.start(1000);
  return {
    levels, seconds, startedAt: new Date(),
    pause() { spoken += performance.now() - since; media.pause(); },
    resume() { since = performance.now(); media.resume(); },
    cancel() { media.onstop = null; if (media.state !== 'inactive') media.stop(); release(); },
    finish() {
      const duration = seconds();
      return new Promise((resolve) => {
        media.onstop = () => { release(); resolve({ blob: new Blob(pieces, { type: kind[0].split(';')[0] }), duration, name: `voice.${kind[1]}` }); };
        media.stop();
      });
    },
  };
}

/** The whole message in a fixed number of bars. */
const squeeze = (levels) => Array.from({ length: BARS }, (_, i) => {
  const part = levels.slice(Math.floor((i * levels.length) / BARS), Math.max(Math.floor(((i + 1) * levels.length) / BARS), Math.floor((i * levels.length) / BARS) + 1));
  return part.length ? Math.max(...part) : 0;
});
const Wave = ({ bars, done = 1, live }) => html`<div class=${cx('voice-wave', live && 'rolling')} aria-hidden="true">${bars.map((v, i) => html`<i key=${i} class=${i / bars.length < done ? 'on' : ''} style=${`height:${Math.max(8, v * 100)}%`} />`)}</div>`;

function VoiceMessage({ close, subject }) {
  const voice = useRef(), player = useRef(), alive = useRef(true);
  const [step, setStep] = useState('opening'), [error, setError] = useState(null), [, tick] = useState(0), [message, setMessage] = useState(null);
  const [course, setCourse] = useState(subject ?? null), [playing, setPlaying] = useState(false), [at, setAt] = useState(0);
  const begin = async () => {
    setError(null); setMessage(null); setAt(0); setStep('opening');
    try {
      const started = await startVoice();
      if (!alive.current) { started.cancel(); return; }             // closed while the browser was asking
      voice.current = started;
      setStep('recording');
    } catch (e) { setError(REASONS[e.name] || e.message); setStep('error'); }
  };
  useEffect(() => { begin(); return () => { alive.current = false; voice.current?.cancel(); }; }, []);
  useEffect(() => () => { if (message) URL.revokeObjectURL(message.url); }, [message]);
  const stop = async () => {
    const { levels, startedAt } = voice.current, made = await voice.current.finish();
    voice.current = null;
    if (made.duration < 0.8 || !made.blob.size) { if (alive.current) { setError('C’était trop court. Attendez une seconde avant d’arrêter.'); setStep('error'); } return null; }
    const full = { ...made, startedAt, bars: squeeze(levels), url: URL.createObjectURL(made.blob) };
    if (alive.current) { setMessage(full); setStep('ready'); }
    return full;
  };
  useEffect(() => {
    if (step !== 'recording') return undefined;
    const t = setInterval(() => { tick((n) => n + 1); if (voice.current?.seconds() >= LONGEST) { stop(); toast.info(`Un message vocal dure ${LONGEST / 60} minutes au plus. Le vôtre est conservé : écoutez-le ou envoyez-le.`); } }, 80);
    return () => clearInterval(t);
  }, [step]);
  const send = async () => {
    const full = message || await stop();
    if (!full) return;
    setStep('sending');
    try {
      const when = full.startedAt, title = `Message vocal ${when.toLocaleDateString('fr-FR')} ${when.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
      const { id } = await uploadFile('recordings', new File([full.blob], full.name, { type: full.blob.type }), { title, recorded_at: when.toISOString(), subject_id: course, duration: full.duration.toFixed(1) });
      close();
      toast.ok('Message vocal enregistré. La transcription est en cours.', { label: 'Ouvrir', run: () => go('recordings/' + id) });
    } catch (e) { setError(e.message); setStep('ready'); }
  };
  const live = step === 'recording' || step === 'paused', seconds = live && voice.current ? voice.current.seconds() : message ? (playing || at ? at : message.duration) : 0;
  const recent = live && voice.current ? voice.current.levels.slice(-BARS) : [];
  return html`<div class="modal-body voice">
    ${step === 'error' ? html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>` : html`
      <p>${step === 'opening' ? 'Autorisez le micro pour commencer.' : step === 'recording' ? 'Parlez maintenant.' : step === 'paused' ? 'En pause. Reprenez quand vous êtes prêt.' : 'Écoutez-le, ou envoyez-le.'}</p>
      <div class=${'voice-bar'}>
        ${message ? html`<${Button} kind="ghost" icon=${playing ? 'pause' : 'play'} tip=${playing ? 'Pause' : 'Écouter'} onClick=${() => (playing ? player.current.pause() : player.current.play())} />
            <audio ref=${player} src=${message.url} onPlay=${() => setPlaying(true)} onPause=${() => setPlaying(false)} onEnded=${() => { setPlaying(false); setAt(0); }} onTimeUpdate=${(e) => setAt(e.target.currentTime)} />`
          : html`<span class=${cx('voice-dot', step === 'recording' && 'on')} />`}
        <${Wave} live=${live} bars=${message ? message.bars : [...Array(BARS - recent.length).fill(0), ...recent]} done=${message && (playing || at) ? at / message.duration : 1} />
        <span class="num voice-time" role="timer">${fmtDuration(seconds)}</span></div>
      <div class="row between"><span class="small">Cours</span><${CourseSelect} class="fit" value=${course} onChange=${setCourse} /></div>
      ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>${error}</span></div>`}`}
    <div class="voice-controls">
      <${Button} kind="ghost" icon="trash-2" tip="Supprimer" disabled=${step === 'sending'} onClick=${close} />
      ${step === 'error' ? html`<${Button} icon="mic" onClick=${begin}>Réessayer<//>` : message ? html`<${Button} icon="rotate-ccw" disabled=${step === 'sending'} onClick=${begin}>Recommencer<//>`
        : html`<${Button} icon=${step === 'paused' ? 'mic' : 'pause'} disabled=${!live} onClick=${() => { if (step === 'paused') voice.current.resume(); else voice.current.pause(); setStep(step === 'paused' ? 'recording' : 'paused'); }}>${step === 'paused' ? 'Reprendre' : 'Pause'}<//><${Button} icon="square" disabled=${!live} onClick=${stop}>Arrêter<//>`}
      <span class="grow" /><${Button} kind="primary" icon="send" busy=${step === 'sending'} disabled=${step === 'opening' || step === 'error'} onClick=${send}>Envoyer<//></div></div>`;
}

export const openVoice = (subject = null) => openModal(({ close }) => html`<${VoiceMessage} close=${close} subject=${subject} />`, { title: 'Message vocal', size: 'narrow' });
