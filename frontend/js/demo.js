// Online demo: shows whether the Wokwi simulation is running (small MQTT client that only listens) and tests the camera of the visitor.
// The buttons of the board do nothing here: the camera only starts from a button of the page, and nothing leaves the browser.
import { api, device, emit } from './core.js';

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

export function connectDemo() {
  status = device.get();
  topic = status.topic;
  let timer = null, delay = 2000;
  const poll = () => api.get('device').then((s) => !link && update(s)).catch(() => {});
  const open = () => openMqtt('wss://broker.hivemq.com:8884/mqtt', [topic + '/state'], {
    ready() { link = true; delay = 2000; clearInterval(timer); timer = null; update({ broker: 'connected' }); },
    message(name, payload) {
      let data;
      try { data = JSON.parse(payload); } catch { return; }
      if (name === topic + '/state' && ['idle', 'recording', 'offline'].includes(data?.state)) update({ device: data.state });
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
  if (!type) throw new Error('This browser cannot record video');
  const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2_500_000 }), pieces = [];
  media.ondataavailable = (e) => e.data.size && pieces.push(e.data);
  media.onstop = () => done(new Blob(pieces, { type: type.split(';')[0] }));
  media.start(1000);
  return () => media.state !== 'inactive' && media.stop();
}
