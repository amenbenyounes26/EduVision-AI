// Online version: shows what the Wokwi board does (small MQTT client that only listens), starts the waiting work of the server, and records
// the camera test. The buttons of the board do nothing to the visitor's computer: the camera only starts from a button of the page.
import { api, device, emit, user, work } from './core.js';

const text = new TextEncoder(), read = new TextDecoder();
const string = (s) => { const b = text.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const packet = (type, body) => {
  const size = [];
  let n = body.length;
  do { size.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
  return new Uint8Array([type, ...size, ...body]);
};

/** MQTT 3.1.1 over a WebSocket, quality of service 0: enough to hear the board. */
function openMqtt(url, topics, { ready, message, closed }) {
  const socket = new WebSocket(url, 'mqtt');
  let buffer = new Uint8Array(0), ping;
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => socket.send(packet(0x10, [...string('MQTT'), 4, 2, 0, 120, ...string('eduvision_web_' + Math.random().toString(36).slice(2, 10))]));
  socket.onclose = () => { clearInterval(ping); closed(); };
  socket.onmessage = ({ data }) => {
    const joined = new Uint8Array(buffer.length + data.byteLength);
    joined.set(buffer);
    joined.set(new Uint8Array(data), buffer.length);
    buffer = joined;
    for (;;) {
      let size = 0, shift = 0, at = 1;
      while (at < buffer.length && buffer[at] & 128) { size += (buffer[at++] & 127) << shift; shift += 7; }
      if (at >= buffer.length) return;
      size += buffer[at++] << shift;
      if (buffer.length < at + size) return;                    // the rest arrives with the next message
      const head = buffer[0], body = buffer.slice(at, at + size);
      buffer = buffer.slice(at + size);
      if (head >> 4 === 2) {
        if (body[1]) { socket.close(); return; }
        socket.send(packet(0x82, [0, 1, ...topics.flatMap((t) => [...string(t), 0])]));
        ping = setInterval(() => socket.readyState === 1 && socket.send(packet(0xC0, [])), 45000);
        ready();
      } else if (head >> 4 === 3) {
        const end = 2 + (body[0] << 8) + body[1];
        message(read.decode(body.slice(2, end)), read.decode(body.slice(end + (head & 6 ? 2 : 0))), !!(head & 1));
      }
    }
  };
}

let link = null, topic = '', status = null;
const update = (changes) => { status = { ...status, ...changes }; emit({ type: 'device', ...status }); };

// ------------------------------------------------------------ waiting work (reading, transcription, summaries)
let running = false, again = false;
const refresh = () => ['captures', 'recordings', 'documents'].forEach((type) => emit({ type }));

/** The server works during this request only. The lists are refreshed meanwhile to show the progress. */
async function runWork() {
  if (running) { again = true; return; }
  running = true;
  const timer = setInterval(refresh, 3500);
  do {
    again = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { await api.post('jobs/run'); break; } catch { await new Promise((r) => setTimeout(r, 4000)); }
    }
  } while (again);
  running = false;
  clearInterval(timer);
  refresh();
  ['alert', 'courses'].forEach((type) => emit({ type }));
}

export function connectOnline() {
  work.start = runWork;
  if (!user.get().guest) runWork();                                      // what an earlier visit left unfinished
  status = device.get();
  topic = status.topic;
  let timer = null, delay = 2000, silent = null;
  // The broker keeps the last state of a simulation closed abruptly: only a live message counts. The board speaks every 15 seconds.
  const heard = (state) => { clearTimeout(silent); if (state !== 'offline') silent = setTimeout(() => update({ device: 'offline' }), 40000); update({ device: state }); };
  const poll = () => api.get('device').then((s) => !link && update(s)).catch(() => {});
  const open = () => openMqtt('wss://broker.hivemq.com:8884/mqtt', [topic + '/state', topic + '/event'], {
    ready() { link = true; delay = 2000; clearInterval(timer); timer = null; update({ broker: 'connected' }); },
    message(name, payload, kept) {
      let data;
      try { data = JSON.parse(payload); } catch { return; }
      if (name === topic + '/state' && ['idle', 'recording', 'offline'].includes(data?.state)) heard(kept ? 'offline' : data.state);
      if (name === topic + '/event' && !kept) emit({ type: 'board', name: data?.type });
    },
    closed() {
      link = null;
      timer ||= setInterval(() => document.hidden || poll(), 15000);      // blocked network: the server still knows the state of the board
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 60000);
    },
  });
  open();
}

/** Records the camera of the visitor. The video stays in the memory of the page: nothing is sent. Returns the function that stops it. */
export function recordLocally(stream, done) {
  const type = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type) throw new Error('Ce navigateur ne peut pas enregistrer de vidéo');
  const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2_500_000 }), pieces = [];
  media.ondataavailable = (e) => e.data.size && pieces.push(e.data);
  media.onstop = () => done(new Blob(pieces, { type: type.split(';')[0] }));
  media.start(1000);
  return () => media.state !== 'inactive' && media.stop();
}
