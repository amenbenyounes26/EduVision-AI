// Surface finishes and daylight of the "amen office design" artifact, so its models look the same here.
// The GLB files of that artifact name the finish of each material (extras.finish); every other model keeps its own materials.
import * as THREE from 'three';

const NOISE = `
float h31(vec3 p){ p = fract(p*0.3183099+.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float vn3(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
`;
const GRAIN = {
  wood: `vec3 q = vOP; float g1 = vn3(vec3(q.x*3.0, q.y*90.0, q.z*70.0 + q.x*2.0)); float g2 = vn3(vec3(q.x*11.0, q.y*240.0, q.z*190.0));
    float ring = sin((q.z*42.0 + q.y*36.0) + g1*5.0)*0.5+0.5; diffuseColor.rgb *= 0.93 + 0.10*g1 + 0.05*g2 - 0.05*ring*g1;`,
  fabric: 'float w1 = vn3(vOP*520.0), w2 = vn3(vOP*170.0 + 7.0); diffuseColor.rgb *= 0.93 + 0.09*w1 + 0.06*w2;',
  leather: 'float w1 = vn3(vOP*60.0); diffuseColor.rgb *= 0.95 + 0.08*w1;',
  leaf: 'float w1 = vn3(vOP*14.0); diffuseColor.rgb *= 0.9 + 0.2*w1;',
  matte: 'float w1 = vn3(vOP*230.0); diffuseColor.rgb *= 0.975 + 0.04*w1;',
};
const REFLECTION = { gloss: 1.2, metal: 1.25, glass: 1.6, pane: 1.6 };

/** Completes what a GLB file cannot carry: grain, strength of reflections, glow. */
export function applyFinish(mesh) {
  const m = mesh.material, finish = m.userData?.finish;
  mesh.castShadow = !['glass', 'pane', 'glow'].includes(finish) && !m.transparent; mesh.receiveShadow = finish !== 'glow';
  if (!finish || m.userData.ready) return;
  m.userData.ready = true;
  if (finish === 'glow') { m.toneMapped = false; m.color.setRGB(1.25, 1.25, 1.25); }
  if (finish === 'glass' || finish === 'pane') { m.depthWrite = false; mesh.renderOrder = 5; }
  if (REFLECTION[finish]) m.envMapIntensity = REFLECTION[finish];
  if (!GRAIN[finish]) return;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vOP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvOP = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vOP;\n${NOISE}`).replace('#include <color_fragment>', `#include <color_fragment>\n${GRAIN[finish]}`);
  };
  m.customProgramCacheKey = () => `grain-${finish}`;
}

export const ENVIRONMENT = 0.36;
export function daylight(scene) {
  const sky = new THREE.HemisphereLight('#e6eef8', '#cfc6b6', 0.62), sun = new THREE.DirectionalLight('#fff1dc', 2.25), fill = new THREE.DirectionalLight('#cfe0ff', 0.35);
  sun.position.set(6.2, 10, 5); fill.position.set(-6.2, 6, -5);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.00035; sun.shadow.normalBias = 0.018; sun.shadow.radius = 2.2;
  scene.add(sky, sun, sun.target, fill);
  const strength = (k) => { sky.intensity = 0.62 * k; sun.intensity = 2.25 * k; fill.intensity = 0.35 * k; scene.environmentIntensity = ENVIRONMENT * k; };
  strength(1);
  return { sun, strength };
}
