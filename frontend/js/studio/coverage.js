// Which part of a whiteboard a camera sees. Pure geometry: the camera looks along its local +Z.
import * as THREE from 'three';

function clip(polygon, inside) {                      // Sutherland-Hodgman against one plane; `inside` is a signed distance
  const out = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length], da = inside(a.p), db = inside(b.p);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); out.push({ p: a.p.clone().lerp(b.p, t), u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t }); }
  });
  return out;
}

/** corners: bottom left, bottom right, top right, top left of the board as seen from the front (world coordinates).
 *  Returns {fraction, polygon: [[u, v]], distance, angle, cut: [sides], reason}. */
export function boardCoverage(cameraMatrix, { fov, aspect, range }, corners) {
  const toCamera = cameraMatrix.clone().invert(), th = Math.tan(THREE.MathUtils.degToRad(fov) / 2), tw = th * aspect;
  const eye = new THREE.Vector3().setFromMatrixPosition(cameraMatrix);
  const centre = corners.reduce((s, c) => s.add(c), new THREE.Vector3()).multiplyScalar(0.25);
  const normal = corners[1].clone().sub(corners[0]).cross(corners[3].clone().sub(corners[0])).normalize(), toEye = eye.clone().sub(centre);
  const distance = toEye.length(), angle = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(normal.dot(toEye) / (distance || 1), -1, 1)));
  const none = (reason) => ({ fraction: 0, polygon: [], distance, angle, cut: [], reason });
  if (angle >= 90) return none('La caméra est derrière le tableau');
  let polygon = corners.map((c, i) => ({ p: c.clone().applyMatrix4(toCamera), u: [0, 1, 1, 0][i], v: [0, 0, 1, 1][i] }));
  for (const side of [(p) => p.z - 0.05, (p) => p.z * tw - p.x, (p) => p.z * tw + p.x, (p) => p.z * th - p.y, (p) => p.z * th + p.y]) { polygon = clip(polygon, side); if (!polygon.length) return none('Le tableau est hors du champ de vision'); }
  const uv = polygon.map((x) => [x.u, x.v]);
  const fraction = Math.min(1, Math.abs(uv.reduce((s, [u, v], i) => { const [a, b] = uv[(i + 1) % uv.length]; return s + u * b - a * v; }, 0)) / 2);
  const us = uv.map((p) => p[0]), vs = uv.map((p) => p[1]), cut = [];
  if (Math.min(...us) > 0.005) cut.push('left'); if (Math.max(...us) < 0.995) cut.push('right'); if (Math.max(...vs) < 0.995) cut.push('top'); if (Math.min(...vs) > 0.005) cut.push('bottom');
  if (!cut.length && fraction < 0.995) cut.push('corner');
  return { fraction, polygon: uv, distance, angle, cut, reason: distance > range ? 'Le tableau est plus loin que la portée choisie' : null };
}

export function insidePolygon([x, y], polygon) {
  let inside = false;
  polygon.forEach(([ax, ay], i) => { const [bx, by] = polygon[(i + 1) % polygon.length]; if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside; });
  return inside;
}
/** Height in pixels of a letter of `metres`, for a picture `width` pixels wide. */
export const letterPixels = (metres, distance, { fov, aspect, width }) => (metres * width) / (2 * distance * Math.tan(THREE.MathUtils.degToRad(fov) / 2) * aspect);
