// Online demo: links the page to the Wokwi board from the browser, with a small MQTT client. The recording is simulated: no camera, nothing saved.
// It only publishes orders for the board on <topic>/cmd, which the application on a computer ignores: this page can never start a real camera.
import { api, device, emit } from './core.js';

const text = new TextEncoder(), read = new TextDecoder();
const string = (s) => { const b = text.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const packet = (type, body) => {
  const size = [];
  let n = body.length;
  do { size.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
  return new Uint8Array([type, ...size, ...body]);
};

/** MQTT 3.1.1 over a WebSocket, quality of service 0: enough to hear the board and to answer it. */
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
        ready(client);
      } else if (head >> 4 === 3) {
        const end = 2 + (body[0] << 8) + body[1];
        message(read.decode(body.slice(2, end)), read.decode(body.slice(end + (head & 6 ? 2 : 0))), !!(head & 1));
      }
    }
  };
  const client = { publish(topic, value) { if (socket.readyState !== 1) return false; socket.send(packet(0x30, [...string(topic), ...text.encode(value)])); return true; } };
  return client;
}

const IDLE = { state: 'idle', session: null, via: null, started_at: null, camera: false, device_ok: false, error: null };
const ANSWER = 30000;          // a busy simulation is slow to answer
let link = null, topic = '', status = null, waiting, answer, mine = null;

const update = (changes) => { status = { ...status, ...changes }; emit({ type: 'device', ...status }); };
const recording = (changes) => update({ recording: { ...IDLE, ...changes } });

function order(action) {
  const session = action === 'start' ? 'demo_' + Math.random().toString(36).slice(2, 10) : status.recording.session || '';
  if (!link?.publish(topic + '/cmd', JSON.stringify({ id: Math.random().toString(16).slice(2, 10), action, session }))) throw new Error('The link with the board is not connected');
  mine = action === 'start' ? session : null;
  recording({ ...status.recording, state: action === 'start' ? 'starting' : 'stopping', session, via: 'iot', error: null });
  clearTimeout(waiting);
  waiting = setTimeout(() => recording({ error: 'The board did not answer in time. Is the Wokwi simulation running?' }), ANSWER);
}
export const startDemo = () => order('start');
export const stopDemo = () => order('stop');

function onMessage(name, payload, retained) {
  let data;
  try { data = JSON.parse(payload); } catch { return; }
  if (!data || typeof data !== 'object') return;
  if (name === topic + '/state' && ['idle', 'recording', 'offline'].includes(data.state)) {
    const before = status.recording;
    if (data.state === 'recording') {
      clearTimeout(waiting);
      if (before.state !== 'recording') recording({ state: 'recording', session: data.session, via: 'iot', device_ok: true, started_at: retained ? null : Date.now() / 1000 });
    } else if (data.state === 'offline' || before.state === 'recording' || before.state === 'stopping') {
      clearTimeout(waiting);
      mine = null;
      if (before.state === 'recording' || before.state === 'stopping') emit({ type: 'demo', what: 'stopped' });
      recording({});
    }
    update({ device: data.state });
  } else if (name === topic + '/cmd' && ['start', 'stop'].includes(data.action)) {
    clearTimeout(answer);                                       // the application or another visitor has answered the button
  } else if (name === topic + '/event' && !retained) {
    if (data.type === 'photo') emit({ type: 'demo', what: 'photo' });
    if (data.type === 'record_toggle') {
      clearTimeout(answer);                                     // several pages may be open: the first one answers
      answer = setTimeout(() => { try { order(['recording', 'stopping'].includes(status.recording.state) ? 'stop' : 'start'); } catch { /* the link has just closed */ } }, 500 + Math.random() * 700);
    }
  }
}

export function connectDemo() {
  status = { ...device.get(), recording: IDLE };
  topic = status.topic;
  let timer = null, delay = 2000;
  const poll = () => api.get('device').then((s) => !link && update({ ...s, recording: status.recording })).catch(() => {});
  const open = () => {
    openMqtt('wss://broker.hivemq.com:8884/mqtt', [topic + '/state', topic + '/event', topic + '/cmd'], {
      ready(client) { link = client; delay = 2000; clearInterval(timer); timer = null; update({ broker: 'connected' }); },
      message: onMessage,
      closed() {
        link = null;
        recording({});
        timer ||= setInterval(() => document.hidden || poll(), 15000);      // blocked network: the server still knows the state of the board
        setTimeout(open, delay);
        delay = Math.min(delay * 2, 60000);
      },
    });
  };
  open();
  addEventListener('pagehide', () => mine && link?.publish(topic + '/cmd', JSON.stringify({ id: 'leave', action: 'stop', session: mine })));
}
