// Object types of the studio. Units are metres; every object stands on its origin and faces +Z.
// The shapes below are neutral stand-ins: importing a GLB model for a type and making it the default replaces them everywhere.
import * as THREE from 'three';

export const TYPES = {
  table: { label: 'Student table', icon: 'table-2', size: 1.3 },
  chair: { label: 'Chair', icon: 'armchair', size: 0.9 },
  teacher_desk: { label: 'Teacher desk', icon: 'lamp-desk', size: 1.6 },
  whiteboard: { label: 'Whiteboard', icon: 'presentation', size: 3, y: 0.9 },
  camera: { label: 'Camera', icon: 'cctv', size: 0.22, y: 2.2 },
  furniture: { label: 'Cabinet', icon: 'archive', size: 1.8 },
  door: { label: 'Door', icon: 'door-closed', size: 2.1 },
  window: { label: 'Window', icon: 'app-window', size: 1.5, y: 1 },
  other: { label: 'Other object', icon: 'box', size: 1 },
};
export const DEFAULT_CAMERA = { fov: 45, aspect: 16 / 9, range: 8, width: 1280 };
export const uid = () => Math.random().toString(36).slice(2, 10);

export function newObject(type, extra = {}) {
  return { id: uid(), type, name: TYPES[type].label, position: [0, TYPES[type].y || 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...(type === 'camera' && { camera: { ...DEFAULT_CAMERA } }), ...extra };
}
/** Empty room, or a furnished one the user can rearrange. */
export function newScene(kind) {
  const scene = { room: { width: 8, depth: 9, height: 3, walls: true, light: 1 }, objects: [] };
  if (kind === 'empty') return scene;
  const add = (type, name, position, turn = 0, extra) => scene.objects.push(newObject(type, { name, position, rotation: [0, turn, 0], ...extra }));
  add('whiteboard', 'Whiteboard', [0, 0.9, -4.44]);
  add('teacher_desk', 'Teacher desk', [2.3, 0, -3]);
  add('chair', 'Teacher chair', [2.3, 0, -3.7]);
  let n = 1;
  for (const z of [-1, 0.8, 2.6]) for (const x of [-2.4, 0, 2.4]) { add('table', `Table ${n}`, [x, 0, z]); add('chair', `Chair ${n}`, [x, 0, z + 0.62], Math.PI); n += 1; }
  add('camera', 'Board camera', [0, 2.4, -0.6], Math.PI, { rotation: [-0.24, Math.PI, 0] });
  add('door', 'Door', [-3.96, 0, 3.4], Math.PI / 2);
  for (const z of [-2, 0.8]) add('window', 'Window', [3.96, 1, z], -Math.PI / 2);
  return scene;
}

const paint = (color, options = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, ...options });
const M = {
  top: paint('#c9b79d', { roughness: 0.6 }), wood: paint('#a68b6b'), metal: paint('#7c818c', { roughness: 0.4, metalness: 0.6 }), seat: paint('#5b6a9a'),
  board: paint('#f7f8fa', { roughness: 0.25 }), frame: paint('#9aa0ac', { roughness: 0.4, metalness: 0.5 }), dark: paint('#2c2f38', { roughness: 0.5 }), light: paint('#e4e6ec'),
  glass: new THREE.MeshStandardMaterial({ color: '#b9d7ee', roughness: 0.05, transparent: true, opacity: 0.45 }),
};
function box(group, w, h, d, x, y, z, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  group.add(mesh);
  return mesh;
}
function legs(g, w, d, h, t = 0.04) { for (const x of [-1, 1]) for (const z of [-1, 1]) box(g, t, h, t, x * (w / 2 - t), h / 2, z * (d / 2 - t), M.metal); }

const BUILD = {
  table(g) { box(g, 1.3, 0.035, 0.55, 0, 0.74, 0, M.top); legs(g, 1.3, 0.55, 0.72); box(g, 1.2, 0.25, 0.015, 0, 0.55, -0.24, M.light); },
  chair(g) { box(g, 0.42, 0.03, 0.42, 0, 0.45, 0, M.seat); legs(g, 0.42, 0.42, 0.44, 0.028); box(g, 0.42, 0.3, 0.025, 0, 0.74, -0.2, M.seat); for (const x of [-0.18, 0.18]) box(g, 0.025, 0.42, 0.025, x, 0.64, -0.215, M.metal); },
  teacher_desk(g) { box(g, 1.6, 0.04, 0.75, 0, 0.75, 0, M.top); box(g, 0.42, 0.72, 0.7, -0.55, 0.37, 0, M.wood); box(g, 0.04, 0.73, 0.7, 0.77, 0.365, 0, M.wood); box(g, 1.1, 0.42, 0.03, 0.2, 0.52, 0.3, M.wood); },
  whiteboard(g) { const face = box(g, 3, 1.2, 0.02, 0, 0.65, 0.01, M.board); face.name = 'surface'; for (const y of [0.035, 1.265]) box(g, 3.07, 0.035, 0.04, 0, y, 0.01, M.frame); for (const x of [-1.518, 1.518]) box(g, 0.035, 1.25, 0.04, x, 0.65, 0.01, M.frame); box(g, 1, 0.02, 0.08, 0, 0.012, 0.05, M.frame); },
  camera(g) {
    box(g, 0.13, 0.1, 0.16, 0, 0.05, 0, M.dark);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.05, 24), M.metal);
    lens.rotation.x = Math.PI / 2; lens.position.set(0, 0.05, 0.1); g.add(lens);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.011, 12, 8), new THREE.MeshStandardMaterial({ color: '#555', emissive: '#000' }));
    led.name = 'led'; led.position.set(0.045, 0.085, 0.082); g.add(led);
    box(g, 0.03, 0.09, 0.03, 0, 0.14, -0.04, M.metal);
  },
  furniture(g) { box(g, 0.9, 1.8, 0.42, 0, 0.9, 0, M.wood); for (const x of [-0.222, 0.222]) { box(g, 0.43, 1.72, 0.015, x, 0.9, 0.215, M.top); box(g, 0.015, 0.16, 0.02, x * 0.18, 0.95, 0.228, M.metal); } },
  door(g) { box(g, 0.9, 2.06, 0.045, 0, 1.03, 0, M.wood); for (const x of [-0.48, 0.48]) box(g, 0.06, 2.12, 0.09, x, 1.06, 0, M.light); box(g, 1.02, 0.06, 0.09, 0, 2.09, 0, M.light); box(g, 0.12, 0.02, 0.05, 0.36, 1, 0.045, M.metal); },
  window(g) { box(g, 1.4, 1.2, 0.02, 0, 0.6, 0, M.glass); for (const x of [-0.7, 0, 0.7]) box(g, 0.05, 1.25, 0.07, x, 0.6, 0, M.light); for (const y of [0, 1.2]) box(g, 1.45, 0.05, 0.07, 0, y, 0, M.light); },
  other(g) { box(g, 0.6, 0.6, 0.6, 0, 0.3, 0, M.light); },
};
export function standIn(type) {
  const group = new THREE.Group();
  (BUILD[type] || BUILD.other)(group);
  group.traverse((o) => { if (o.isMesh) { o.castShadow = o.material !== M.glass; o.receiveShadow = true; } });
  return group;
}
