import * as THREE from 'three/webgpu';
import { cross, dFdx, dFdy, mix, mx_noise_float, normalView, positionGeometry, positionView, sin, smoothstep, vec3 } from 'three/tsl';

// Node graphs are typed loosely: the WGSL compiler is what actually checks these shaders.
type N = any;

// Rest-pose position (T pose: Y up, arms along X): patterns drawn in it stay glued to the cloth as it moves.
const p: N = positionGeometry;
const TAU = Math.PI * 2;
// Stitches are finer than a pixel from far away and would shimmer: fade them out with distance.
const near = smoothstep(4.5, 1.5, positionView.z.negate());
const sleeve = smoothstep(0.2, 0.3, p.x.abs());

/**
 * Normal of a surface raised by `height` metres. three's bumpMap only takes textures, so this is the same
 * screen-space method (Mikkelsen) for a procedural height, with real distances so slopes come out physical.
 */
const relief = (height: N): N => {
  const sx: N = dFdx(positionView), sy: N = dFdy(positionView), n: N = normalView;
  const r1 = cross(sy, n), r2 = cross(n, sx);
  const det = sx.dot(r1).toVar();
  const raised = det.abs().mul(n).sub(det.sign().mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))))).normalize();
  // Screen-space slopes blow up where the surface turns edge-on: ease back to the plain normal at silhouettes.
  return (mix(n, raised, smoothstep(0.15, 0.45, n.z.abs())) as N).normalize();
};

/** Soft wrinkles: noise squashed across the direction the cloth hangs, so creases run around the limb. */
const folds = (along: N, depth: number): N => mx_noise_float(mix(p.mul(7), along, 0.75)).mul(depth);

const looks: Record<string, (m: THREE.MeshPhysicalNodeMaterial) => N> = {
  // Chunky knit: wales running down the body and along the sleeves, broken into stitches.
  Sweater: (m) => {
    m.roughness = 0.95;
    m.sheen = 0.35;
    m.sheenRoughness = 0.55;
    m.sheenColor.set(0xc9dcff);
    // Blend the two finished patterns, never their coordinates: mixed coordinates turn into static at the shoulder.
    const knit = (around: N, down: N): N => sin(around.mul(TAU / 0.009)).mul(0.5).add(0.5).mul(sin(down.mul(TAU / 0.007)).mul(0.3).add(0.7));
    const stitches = mix(knit(p.x.add(p.z), p.y), knit(p.y.add(p.z), p.x), sleeve);
    const creases = mix(folds(vec3(p.x.mul(5), p.y.mul(22), p.z.mul(5)), 0.007), folds(vec3(p.x.mul(22), p.y.mul(6), p.z.mul(6)), 0.007), sleeve);
    return stitches.mul(0.0007).mul(near).add(creases);
  },
  Shorts: (m) => {
    m.roughness = 0.9;
    m.sheen = 0.4;
    m.sheenRoughness = 0.7;
    // Fade the creases out towards the leg opening: fake relief on a clean hem only makes it look dented.
    return folds(vec3(p.x.mul(18), p.y.mul(7), p.z.mul(7)), 0.004).mul(smoothstep(0.645, 0.73, p.y));
  },
  Sock: (m) => {
    m.roughness = 0.92;
    m.sheen = 0.6;
    return sin(p.x.mul(TAU / 0.006)).add(sin(p.z.mul(TAU / 0.006))).mul(0.0004).mul(near).add(folds(vec3(p.x.mul(6), p.y.mul(30), p.z.mul(6)), 0.003));
  },
  // Skin: a warm sheen at grazing angles stands in for light scattering under the surface.
  Skin: (m) => {
    m.roughness = 0.48;
    m.sheen = 0.7;
    m.sheenRoughness = 0.35;
    m.sheenColor.set(0xff7a2e);
    return mx_noise_float(p.mul(260)).mul(0.00025).mul(near);
  },
};
looks.SockBand = looks.Sock;

/** Swap the flat exported materials for cloth and skin with relief. Colours come from the model. */
export function dress(model: THREE.Object3D) {
  const made = new Map<THREE.Material, THREE.Material>();
  const remake = (old: THREE.Material) => {
    const look = looks[old.name];
    if (!look) return old;
    if (!made.has(old)) {
      const material = new THREE.MeshPhysicalNodeMaterial({ color: (old as THREE.MeshStandardMaterial).color });
      material.name = old.name;
      material.normalNode = relief(look(material));
      made.set(old, material);
    }
    return made.get(old)!;
  };
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) mesh.material = Array.isArray(mesh.material) ? mesh.material.map(remake) : remake(mesh.material);
  });
}
