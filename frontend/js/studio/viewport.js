// 3D view of a classroom. It draws the scene it is given and reports what the user does; the page owns the data.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { clone as cloneModel } from 'three/addons/utils/SkeletonUtils.js';
import { standIn, DEFAULT_CAMERA } from './catalog.js';
import { boardCoverage, insidePolygon } from './coverage.js';
import { applyFinish, daylight } from './finish.js';

const loaded = new Map();       // "id:path" -> Promise<{scene, size}>
export function loadModel(model) {
  const key = `${model.id}:${model.path}`;
  if (!loaded.has(key)) {
    loaded.set(key, new GLTFLoader().loadAsync(`/api/v2/models/${model.id}/file?v=${encodeURIComponent(model.path)}`).then(({ scene }) => {
      const bounds = new THREE.Box3().setFromObject(scene), size = bounds.getSize(new THREE.Vector3()), centre = bounds.getCenter(new THREE.Vector3());
      const { mount, elevation, lens } = scene.userData;                                    // library models know where they hang, and are already centred
      scene.position.sub(new THREE.Vector3(mount ? 0 : centre.x, bounds.min.y, mount ? 0 : centre.z));        // stands on its origin
      scene.traverse((o) => {
        if (!o.isMesh) return;
        if (!o.geometry.attributes.normal) {                 // drawing shadows without normals crashes the graphics layer of QtWebEngine
          if (o.geometry.index) o.geometry = o.geometry.toNonIndexed();
          o.geometry.computeVertexNormals();
        }
        applyFinish(o);
      });
      const holder = new THREE.Group();
      holder.add(scene);
      return { scene: holder, size, mount: mount || 'floor', elevation: elevation || 0, lens };
    }).catch((error) => { loaded.delete(key); throw error; }));
  }
  return loaded.get(key);
}

const disposeTree = (root) => root.traverse((o) => { o.geometry?.dispose(); [o.material].flat().filter(Boolean).forEach((m) => m.dispose?.()); });

// ------------------------------------------------------------ pictures for the library
const pictures = new Map();        // key -> Promise<data URL>
let studio = null, chain = Promise.resolve(), waiting = 0;
function openStudio() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }), scene = new THREE.Scene();
  renderer.setSize(208, 160, false); renderer.toneMapping = THREE.NeutralToneMapping;
  const pmrem = new THREE.PMREMGenerator(renderer), environment = scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.035).texture;
  pmrem.dispose(); daylight(scene);
  return { renderer, scene, camera: new THREE.PerspectiveCamera(26, 208 / 160, 0.05, 200), close() { environment.dispose(); renderer.dispose(); renderer.forceContextLoss(); } };
}
export function picture(model) {
  const key = `${model.id}:${model.path}`;
  if (!pictures.has(key)) {
    waiting += 1;
    const shot = chain.then(async () => {
      const { scene: shape } = await loadModel(model), copy = cloneModel(shape);
      studio ||= openStudio();
      const box = new THREE.Box3().setFromObject(copy), radius = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2), centre = box.getCenter(new THREE.Vector3());
      studio.scene.add(copy);
      studio.camera.position.copy(centre).addScaledVector(new THREE.Vector3(0.62, 0.5, 1).normalize(), (radius / Math.sin(THREE.MathUtils.degToRad(13))) * 1.02);
      studio.camera.near = radius / 10; studio.camera.lookAt(centre); studio.camera.updateProjectionMatrix();
      studio.renderer.render(studio.scene, studio.camera);
      studio.scene.remove(copy);
      return studio.renderer.domElement.toDataURL('image/png');
    });
    chain = shot.catch(() => {}).then(() => { waiting -= 1; if (!waiting && studio) { studio.close(); studio = null; } });
    pictures.set(key, shot);
    shot.catch(() => pictures.delete(key));
  }
  return pictures.get(key);
}

export class Viewport {
  constructor(host, { onSelect, onTransform, onCoverage, onProblem, onMenu }) {
    Object.assign(this, { host, onSelect, onTransform, onCoverage, onProblem, onMenu });
    this.items = new Map();                 // id -> {group, data, shape}
    this.models = []; this.selected = null; this.room = null; this.pip = null; this.recording = false;
    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NeutralToneMapping;
    host.append(renderer.domElement);
    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.035).texture;
    this.scene.environment = this.environment;
    pmrem.dispose();
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    this.camera.position.set(7.5, 6.2, 9.5);
    this.light = daylight(this.scene); this.sun = this.light.sun;
    this.objects = new THREE.Group(); this.roomGroup = new THREE.Group(); this.helpers = new THREE.Group();
    this.scene.add(this.roomGroup, this.objects, this.helpers);
    this.grid = new THREE.GridHelper(40, 80); this.grid.material.transparent = true; this.grid.material.opacity = 0.35; this.grid.position.y = 0.004;
    this.outline = new THREE.Box3Helper(new THREE.Box3(), '#6d7cff'); this.outline.visible = false;
    this.cones = new THREE.Group(); this.patches = new THREE.Group();
    this.helpers.add(this.grid, this.outline, this.cones, this.patches);
    this.orbit = new OrbitControls(this.camera, renderer.domElement);
    this.orbit.target.set(0, 0.8, 0); this.orbit.maxPolarAngle = Math.PI * 0.53; this.orbit.minDistance = 0.4; this.orbit.maxDistance = 60; this.orbit.enableDamping = true; this.orbit.dampingFactor = 0.12;
    this.orbit.addEventListener('change', () => this.draw());
    this.gizmo = new TransformControls(this.camera, renderer.domElement);
    this.gizmo.setSize(0.85);
    this.gizmoHelper = this.gizmo.getHelper();
    this.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('change', () => this.draw());
    this.gizmo.addEventListener('dragging-changed', (e) => { this.orbit.enabled = !e.value; if (!e.value) this._report(); });
    this.gizmo.addEventListener('objectChange', () => { this._overlay(); });
    this.viewCamera = new THREE.PerspectiveCamera();
    this.raycaster = new THREE.Raycaster();
    this._pointer();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();
    this.colors(true);
  }

  dispose() {
    this.dead = true;
    this.observer.disconnect(); this.orbit.dispose(); this.gizmo.detach(); this.gizmo.dispose(); cancelAnimationFrame(this.frame);
    this.items.forEach((i) => this._drop(i));
    disposeTree(this.helpers); disposeTree(this.roomGroup); this.environment.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }

  colors(dark, accent = '#6d7cff') {
    this.scene.background = new THREE.Color(dark ? '#0e0a18' : '#dfe2ea');
    const [a, b] = dark ? ['#574f70', '#2c2540'] : ['#9aa0b0', '#c0c4cf'], strong = new THREE.Color(a), soft = new THREE.Color(b), colors = this.grid.geometry.attributes.color;
    for (let i = 0; i < colors.count; i += 1) { const c = Math.floor(i / 4) % 10 === 0 ? strong : soft; colors.setXYZ(i, c.r, c.g, c.b); }
    colors.needsUpdate = true;
    this.accent = accent; this.outline.material.color.set(accent);
    this._overlay();
  }

  // ------------------------------------------------------------ drawing
  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.draw();
  }
  draw() { if (!this.frame && !this.dead) this.frame = requestAnimationFrame(() => { this.frame = 0; this._render(); }); }
  _render() {
    if (this.orbit.update()) this.draw();                       // damping continues
    const r = this.renderer, w = this.host.clientWidth, h = this.host.clientHeight;
    r.setScissorTest(false); r.setViewport(0, 0, w, h); r.render(this.scene, this.camera);
    const item = this.pip && this.items.get(this.pip.id);
    if (!item) return;
    this._aim(item);
    const { x, y, width, height } = this.pip.rect;              // what the virtual camera sees, in a corner of the view
    this._withoutHelpers(item, () => { r.setScissorTest(true); r.setScissor(x, h - y - height, width, height); r.setViewport(x, h - y - height, width, height); r.render(this.scene, this.viewCamera); r.setScissorTest(false); });
  }
  _withoutHelpers(item, run) {
    const shown = [this.helpers, this.gizmoHelper].map((o) => [o, o.visible]), own = item?.group.visible;
    shown.forEach(([o]) => { o.visible = false; });
    if (item) item.group.visible = false;
    run();
    shown.forEach(([o, v]) => { o.visible = v; });
    if (item) item.group.visible = own;
  }
  _lens(item) {                                                 // the lens sits in front of the camera body
    item.group.updateWorldMatrix(true, false);
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    item.group.matrixWorld.decompose(p, q, s);
    p.add((item.lens ? item.lens.clone().multiply(s) : new THREE.Vector3(0, 0.05, 0.13)).applyQuaternion(q));
    return new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
  }
  _aim(item) {
    const c = { ...DEFAULT_CAMERA, ...item.data.camera };
    Object.assign(this.viewCamera, { fov: c.fov, aspect: c.aspect, near: 0.03, far: 100 });
    this.viewCamera.matrixAutoUpdate = false;
    this.viewCamera.matrix.copy(this._lens(item)).multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    this.viewCamera.matrixWorldNeedsUpdate = true;
    this.viewCamera.updateProjectionMatrix();
  }
  showView(id, rect) { this.pip = id ? { id, rect } : null; this.draw(); }

  // ------------------------------------------------------------ scene
  sync({ objects, room }, models) {
    this.models = models;
    if (JSON.stringify(room) !== JSON.stringify(this.room)) { this.room = room; this._buildRoom(); }
    const wanted = new Set(objects.map((o) => o.id));
    this.items.forEach((item, id) => { if (!wanted.has(id)) { if (this.gizmo.object === item.group) this.gizmo.detach(); this._drop(item); this.items.delete(id); } });
    objects.forEach((o) => {
      let item = this.items.get(o.id);
      if (!item) { item = { group: new THREE.Group() }; item.group.userData.id = o.id; this.objects.add(item.group); this.items.set(o.id, item); }
      item.data = o;
      if (this.gizmo.object !== item.group || !this.gizmo.dragging) { item.group.position.fromArray(o.position); item.group.rotation.set(...o.rotation); item.group.scale.fromArray(o.scale); }
      item.group.visible = !o.hidden;
      this._shape(item);
    });
    this.select(this.selected, true);
    this._overlay();
  }
  modelOf(o) {                                                  // 0 = always the stand-in; nothing = the default model of this type
    if (o.model_id) return this.models.find((m) => m.id === o.model_id);
    return o.model_id === 0 ? undefined : this.models.find((m) => m.category === o.type && m.is_default);
  }
  async _shape(item) {
    const model = this.modelOf(item.data), key = model ? `${model.id}:${model.path}:${model.scale}:${model.rotation_y}` : `stand-in:${item.data.type}:${item.data.color}`;
    if (item.key === key) return;
    item.key = key;
    item.lens = null;
    if (!model) { this._put(item, standIn(item.data.type, item.data.color), true); return; }
    try {
      const { scene, lens } = await loadModel(model);
      if (item.key !== key || this.dead) return;
      const holder = new THREE.Group();
      holder.add(cloneModel(scene)); holder.scale.setScalar(model.scale); holder.rotation.y = THREE.MathUtils.degToRad(model.rotation_y);
      if (lens) item.lens = new THREE.Vector3(...lens).multiplyScalar(model.scale).applyAxisAngle(new THREE.Vector3(0, 1, 0), holder.rotation.y);
      this._put(item, holder, false);
    } catch (error) {
      if (item.key === key && !this.dead) { this._put(item, standIn(item.data.type), true); this.onProblem(`Le modèle “${model.name}” n’a pas pu être ouvert : ${error.message}`); }
    }
  }
  _put(item, shape, own) {
    if (item.shape) { item.group.remove(item.shape); if (item.own) item.shape.traverse((o) => o.geometry?.dispose()); }
    Object.assign(item, { shape, own });
    this._light(item);
    item.group.add(shape);
    this._overlay();
  }
  _drop(item) { this.objects.remove(item.group); if (item.own) item.shape?.traverse((o) => o.geometry?.dispose()); }

  _buildRoom() {
    disposeTree(this.roomGroup); this.roomGroup.clear();
    const { width: w, depth: d, height: h, walls, light = 1 } = this.room;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: '#b8b2a8', roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; this.roomGroup.add(floor);
    if (walls) for (const [size, x, z, turn] of [[w, 0, -d / 2, 0], [w, 0, d / 2, Math.PI], [d, -w / 2, 0, Math.PI / 2], [d, w / 2, 0, -Math.PI / 2]]) {   // one-sided: the near walls never hide the room
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(size, h), new THREE.MeshStandardMaterial({ color: '#dcdde2', roughness: 0.95 }));
      wall.position.set(x, h / 2, z); wall.rotation.y = turn; wall.receiveShadow = true; this.roomGroup.add(wall);
    }
    this.light.strength(light);
    const s = Math.max(w, d) * 0.8; Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, far: 40 }); this.sun.shadow.camera.updateProjectionMatrix();
    this.draw();
  }

  // ------------------------------------------------------------ selection and tools
  select(id, quiet) {
    this.selected = id;
    const item = this.items.get(id);
    if (item && !item.data.hidden && this.mode) { if (this.gizmo.object !== item.group) this.gizmo.attach(item.group); } else this.gizmo.detach();
    if (!quiet) this._overlay();
  }
  tool(mode, snap) {
    this.mode = mode;
    if (mode) this.gizmo.setMode(mode);
    this.gizmo.setTranslationSnap(snap ? 0.1 : null); this.gizmo.setRotationSnap(snap ? Math.PI / 12 : null); this.gizmo.setScaleSnap(snap ? 0.05 : null);
    this.select(this.selected);
  }
  _report() {
    const g = this.gizmo.object;
    if (!g) return;
    const round = (v) => Math.round(v * 1e4) / 1e4;
    g.scale.set(...g.scale.toArray().map((s) => Math.max(0.01, Math.abs(s))));
    this.onTransform(g.userData.id, { position: g.position.toArray().map(round), rotation: [g.rotation.x, g.rotation.y, g.rotation.z].map(round), scale: g.scale.toArray().map(round) });
  }
  _pick(event) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1), this.camera);
    let hit = this.raycaster.intersectObjects([...this.items.values()].filter((i) => i.group.visible).map((i) => i.group), true)[0]?.object;
    while (hit && !hit.userData.id) hit = hit.parent;
    return hit?.userData.id || null;
  }
  floorPoint(event) {
    this._pick(event);
    const p = this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!p) return [0, 0];
    const w = this.room.width / 2, d = this.room.depth / 2;
    return [Math.round(THREE.MathUtils.clamp(p.x, -w, w) * 10) / 10, Math.round(THREE.MathUtils.clamp(p.z, -d, d) * 10) / 10];
  }
  _pointer() {
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY, this.gizmo.axis]; });
    el.addEventListener('pointerup', (e) => {                    // a click, not the end of an orbit or of a gizmo drag
      const still = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4 && !down[2];
      down = null;
      if (!still) return;
      const id = this._pick(e);
      if (e.button === 0) this.onSelect(id);
      if (e.button === 2) { this.onSelect(id); this.onMenu(e, id); }
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => { const id = this._pick(e); if (id) this.focus(id); });
  }

  // ------------------------------------------------------------ views
  _fly(position, target) {
    this.orbit.target.copy(target); this.camera.position.copy(position); this.orbit.update(); this.draw();
  }
  focus(id) {
    const item = this.items.get(id);
    if (!item) return;
    const box = new THREE.Box3().setFromObject(item.group), centre = box.getCenter(new THREE.Vector3()), size = Math.max(0.5, box.getSize(new THREE.Vector3()).length());
    this._fly(centre.clone().add(this.camera.position.clone().sub(this.orbit.target).normalize().multiplyScalar(size * 1.8)), centre);
  }
  view(name) {
    const { width: w, depth: d, height: h } = this.room, s = Math.max(w, d);
    const [p, t] = { home: [[w * 1.1, s * 0.86, d * 1.22], [0, 0.8, 0]], top: [[0, s * 1.45, 0.01], [0, 0, 0]], front: [[0, 1.7, d / 2 + 1.5], [0, 1.4, -d / 2]], side: [[-s * 1.2, 2.2, 0], [0, 1, 0]] }[name];
    const target = new THREE.Vector3(...t), away = new THREE.Vector3(...p).sub(target);
    if (name !== 'front') away.multiplyScalar(Math.max(1, 1.45 / this.camera.aspect));       // the whole room also fits in a narrow window
    this._fly(target.clone().add(away), target);
  }
  toggleGrid(on) { this.grid.visible = on; this.draw(); }
  size(id) { const item = this.items.get(id); return item?.shape ? new THREE.Box3().setFromObject(item.group).getSize(new THREE.Vector3()).toArray() : null; }
  aimAt(cameraId, boardId) {                                    // rotation that points the camera at the middle of a board
    const board = this._board(this.items.get(boardId)), item = this.items.get(cameraId);
    if (!board || !item) return null;
    const centre = board.reduce((s, c) => s.add(c), new THREE.Vector3()).multiplyScalar(0.25), probe = new THREE.Object3D();
    probe.rotation.order = 'XYZ'; probe.position.setFromMatrixPosition(this._lens(item)); probe.lookAt(centre);
    return [probe.rotation.x, probe.rotation.y, probe.rotation.z];
  }
  thumbnail() {
    const w = 640, h = 400, r = this.renderer, target = document.createElement('canvas'), ratio = this.camera.aspect;
    Object.assign(target, { width: w, height: h });
    this._withoutHelpers(null, () => { this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); r.setScissorTest(false); r.setViewport(0, 0, this.host.clientWidth, this.host.clientHeight); r.render(this.scene, this.camera); target.getContext('2d').drawImage(r.domElement, 0, 0, w, h); });
    this.camera.aspect = ratio; this.camera.updateProjectionMatrix(); this.draw();
    return target.toDataURL('image/jpeg', 0.8);
  }

  // ------------------------------------------------------------ cameras and boards
  _board(item) {                                                // front corners: bottom left, bottom right, top right, top left
    if (!item?.shape) return null;
    item.group.updateWorldMatrix(true, true);
    const surface = item.shape.getObjectByName('surface') || item.shape, inverse = item.group.matrixWorld.clone().invert(), box = new THREE.Box3(), part = new THREE.Box3();
    surface.traverse((o) => { if (o.isMesh) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(part.copy(o.geometry.boundingBox).applyMatrix4(inverse.clone().multiply(o.matrixWorld))); } });
    if (box.isEmpty()) return null;
    const { min, max } = box, z = max.z + 0.004;
    return [[min.x, min.y], [max.x, min.y], [max.x, max.y], [min.x, max.y]].map(([x, y]) => new THREE.Vector3(x, y, z).applyMatrix4(item.group.matrixWorld));
  }
  _coverage(item) {
    const matrix = this._lens(item), settings = { ...DEFAULT_CAMERA, ...item.data.camera }, eye = new THREE.Vector3().setFromMatrixPosition(matrix), out = [];
    this.items.forEach((board, id) => {
      if (board.data.type !== 'whiteboard' || board.data.hidden) return;
      const corners = this._board(board);
      if (!corners) return;
      const result = boardCoverage(matrix, settings, corners), at = (u, v) => corners[0].clone().lerp(corners[1], u).lerp(corners[3].clone().lerp(corners[2], u), v);
      let seen = 0, total = 0;                                  // objects standing between the camera and the board
      const others = [...this.items.values()].filter((i) => i !== item && i !== board && i.group.visible).map((i) => i.group);
      if (result.fraction && others.length) for (let i = 0; i < 12; i += 1) for (let j = 0; j < 6; j += 1) {
        const p = [(i + 0.5) / 12, (j + 0.5) / 6];
        if (!insidePolygon(p, result.polygon)) continue;
        const target = at(...p), way = target.clone().sub(eye);
        this.raycaster.set(eye, way.clone().normalize()); this.raycaster.far = way.length() - 0.03;
        total += 1; if (!this.raycaster.intersectObjects(others, true).length) seen += 1;
      }
      this.raycaster.far = Infinity;
      out.push({ ...result, id, name: board.data.name, hidden: total ? 1 - seen / total : 0, points: result.polygon.map(([u, v]) => at(u, v)) });
    });
    return out.sort((a, b) => b.fraction - a.fraction);
  }
  _overlay() {
    const item = this.items.get(this.selected);
    this.outline.visible = !!item?.shape && !item.data.hidden;
    if (this.outline.visible) this.outline.box.setFromObject(item.group);
    disposeTree(this.cones); this.cones.clear(); disposeTree(this.patches); this.patches.clear();
    let report = null;
    const anyIot = [...this.items.values()].some((i) => i.data.type === 'camera' && i.data.camera?.iot);     // none chosen: every camera shows the recording
    this.items.forEach((cam, id) => {
      if (cam.data.type !== 'camera' || cam.data.hidden || !cam.shape) return;
      const c = { ...DEFAULT_CAMERA, ...cam.data.camera }, chosen = id === this.selected, live = this.recording && (cam.data.camera?.iot || !anyIot);
      const led = cam.shape.getObjectByName('led');
      if (led) { led.material.emissive.set(live ? '#ff2a2a' : '#000'); led.material.emissiveIntensity = live ? 3 : 0; }
      if (!chosen && !live) return;
      const m = this._lens(cam), h = Math.tan(THREE.MathUtils.degToRad(c.fov) / 2) * c.range, w = h * c.aspect, eye = new THREE.Vector3().applyMatrix4(m);
      const far = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => new THREE.Vector3(x, y, c.range).applyMatrix4(m)), color = live ? '#ff5a5f' : this.accent;
      const lines = far.flatMap((p, i) => [eye, p, p, far[(i + 1) % 4]]);
      this.cones.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 })));
      this.cones.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(far.flatMap((p, i) => [eye, p, far[(i + 1) % 4]])), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false })));
      const boards = this._coverage(cam);
      boards.forEach((b) => {
        if (b.points.length < 3) return;
        const triangles = b.points.slice(1, -1).flatMap((p, i) => [b.points[0], p, b.points[i + 2]]);
        this.patches.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(triangles), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false })));
        this.patches.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(b.points), new THREE.LineBasicMaterial({ color })));
      });
      if (chosen) report = boards.map(({ points, polygon, ...b }) => b);
    });
    this.onCoverage(report);
    this.draw();
  }
  /** Lights of the devices, as the Wokwi board reports them. */
  setBoard(lit) { this.lit = lit; this.items.forEach((item) => this._light(item)); this.draw(); }
  _light(item) {
    if (!['esp32', 'led'].includes(item.data.type)) return;
    const on = !!this.lit?.[item.data.type === 'esp32' ? 'power' : item.data.color];
    item.shape?.traverse((o) => { if (o.name === 'glow' && o.material.emissive) o.material.emissiveIntensity = on ? 3.5 : 0; });
  }
  setRecording(on) { if (this.recording !== on) { this.recording = on; this._overlay(); } }
}
