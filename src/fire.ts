import * as THREE from 'three/webgpu';
import {
  Fn, Loop, Break, If, float, vec3, vec4, uniform, texture3D, time, screenUV, screenCoordinate,
  interleavedGradientNoise, positionGeometry, positionView, cameraPosition, cameraNear, cameraFar,
  modelWorldMatrixInverse, perspectiveDepthToViewZ, smoothstep, mix, min, max, clamp, length, exp, varying,
} from 'three/tsl';

// Node graphs are typed loosely: the WGSL compiler is what actually checks this shader.
type N = any;

export const PALETTES = {
  fire: { core: 0xfff4d6, body: 0xffb52e, tip: 0xff4a0a },
  cold: { core: 0xf0fbff, body: 0x3aa0ff, tip: 0x1b2bff },
};
export type PaletteName = keyof typeof PALETTES;

// Proxy box in head space: origin at the Head bone, +Y up, +Z towards the face. Units are metres.
const BOX = { min: [-0.4, -0.2, -0.4], max: [0.4, 0.8, 0.4] } as const;
const NECK_Y = -0.14;
const HEIGHT = 0.75;
const STEPS = 40;
const LAG_GAIN = 4; // the head pivot only moves centimetres; exaggerate so the flame visibly trails

/** Tileable value noise, baked once. RGB = three warp fields, A = erosion. */
function bakeNoise(size = 64): THREE.Data3DTexture {
  const periods = [4, 8]; // lattice cells per tile; both divide the cube so it wraps
  const lattices = periods.map((p) => [0, 1, 2, 3].map(() => Float32Array.from({ length: p ** 3 }, Math.random)));
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const sample = (lat: Float32Array, p: number, x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const u = fade(x - xi), v = fade(y - yi), w = fade(z - zi);
    const at = (i: number, j: number, k: number) => lat[(i % p) + p * ((j % p) + p * (k % p))];
    return lerp(
      lerp(lerp(at(xi, yi, zi), at(xi + 1, yi, zi), u), lerp(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), u), v),
      lerp(lerp(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), u), lerp(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), u), v),
      w,
    );
  };
  const data = new Uint8Array(size ** 3 * 4);
  let o = 0;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let c = 0; c < 4; c++) {
    const [a, b] = periods.map((p, i) => sample(lattices[i][c], p, (x / size) * p, (y / size) * p, (z / size) * p));
    data[o++] = (a * 0.65 + b * 0.35) * 255;
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGBAFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const sphere = (p: N, c: readonly number[], r: number): N => length(p.sub(vec3(c[0], c[1], c[2]))).sub(r);
const smin = (a: N, b: N, k: number): N => {
  const h = clamp(b.sub(a).mul(0.5 / k).add(0.5), 0, 1).toVar();
  return mix(b, a, h).sub(h.mul(h.oneMinus()).mul(k));
};

// Tapered capsule from a (radius r) to b (a fine point): one tongue of the flame-shaped head.
const spike = (p: N, a: readonly number[], b: readonly number[], r: number): N => {
  const pa = p.sub(vec3(a[0], a[1], a[2])).toVar();
  const ba = vec3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const h = pa.dot(ba).div(ba.dot(ba)).clamp(0, 1).toVar();
  return length(pa.sub(ba.mul(h))).sub(mix(r, 0.012, h));
};
// Like the campfire: one fat teardrop rising from the skull, with tongues peeling off it (not thin horns on a ball).
const SPIKES = [
  [[0, 0.2, -0.02], [-0.05, 0.66, -0.1], 0.125],
  [[0.08, 0.22, -0.02], [0.2, 0.5, -0.06], 0.085],
  [[-0.09, 0.2, -0.01], [-0.23, 0.44, -0.05], 0.08],
  [[0, 0.2, -0.07], [0.03, 0.48, -0.2], 0.08],
] as const;

/** Flame-shaped head: an oversized skull, the neck into the collar, and spikes the noise turns ragged. */
const sdHead = (q: N): N => {
  const skull = length(q.sub(vec3(0, 0.15, 0)).div(vec3(0.155, 0.165, 0.14))).sub(1).mul(0.14);
  const neck = length(q.sub(vec3(0, q.y.clamp(NECK_Y, 0.05), 0))).sub(0.05);
  let d = smin(skull, neck, 0.04);
  for (const [a, b, r] of SPIKES) d = smin(d, spike(q, a, b, r), 0.06);
  return d;
};

/** Campfire: a fat teardrop with two side tongues, rooted among the logs. */
const sdCampfire = (q: N): N => {
  let d = spike(q, [0, -0.12, 0], [0, 0.5, 0], 0.17);
  d = smin(d, spike(q, [0.09, -0.1, 0.03], [0.17, 0.3, 0.06], 0.1), 0.05);
  return smin(d, spike(q, [-0.09, -0.1, -0.04], [-0.16, 0.36, -0.02], 0.1), 0.05);
};

/**
 * Raymarched flame in its own scene. `sceneDepth` is the depth texture node of the main scene pass,
 * so the fire stops at opaque geometry (collar, fist, mask).
 */
export function createFire(sceneDepth: N, shape: 'head' | 'campfire' = 'head') {
  const noise = bakeNoise();
  const u = {
    lag1: uniform(new THREE.Vector3()),
    lag2: uniform(new THREE.Vector3()),
    up: uniform(new THREE.Vector3(0, 1, 0)),
    core: uniform(new THREE.Color(PALETTES.fire.core)),
    body: uniform(new THREE.Color(PALETTES.fire.body)),
    tip: uniform(new THREE.Color(PALETTES.fire.tip)),
    speed: uniform(1),
  };

  const field = (p: N): N => {
    const h = p.y.sub(NECK_Y).div(HEIGHT).saturate().toVar(); // 0 at the neck, 1 at the tip
    // The base stays pinned to the neck; the tip trails behind where the head was.
    const q = p.sub(u.lag1.mul(h.oneMinus().mul(h).mul(2)).add(u.lag2.mul(h.mul(h)))).toVar();
    const clock = time.mul(u.speed).toVar();
    const rise = u.up.mul(clock).toVar();
    // Real flames lick: the tongues bend sideways and stretch, more the higher they are, while the base stays put.
    const tall = smoothstep(0.35, 1, h).toVar();
    const gust = texture3D(noise, vec3(clock.mul(0.31), 0.37, 0.61)).level(float(0)).rgb.sub(0.5).toVar();
    const sway = texture3D(noise, q.sub(rise.mul(0.55)).mul(vec3(1.1, 0.7, 1.1))).level(float(0)).rgb.sub(0.5);
    q.xz.addAssign(sway.xz.mul(0.3).add(gust.xy.mul(0.16)).mul(tall));
    q.y.subAssign(gust.z.add(sway.y).mul(0.22).mul(tall));
    // Two scales of turbulence, both carried upwards; the fine one runs faster, like the flicker at the edges.
    const warp = texture3D(noise, q.sub(rise.mul(0.5)).mul(1.3)).level(float(0)).rgb.sub(0.5).mul(0.12);
    const big = texture3D(noise, q.add(warp).sub(rise.mul(1.0)).mul(vec3(4, 2.2, 4))).level(float(0)).a;
    const fine = texture3D(noise, q.add(warp).sub(rise.mul(1.7)).mul(vec3(9, 5, 9))).level(float(0)).a;
    const n = big.mul(0.7).add(fine.mul(0.3));
    // Calm plate on the face so the mask reads; shaggy on the crown and sides.
    const calm = shape === 'campfire' ? float(0) : smoothstep(0.2, 0.9, q.sub(vec3(0, 0.15, 0)).normalize().z).mul(smoothstep(0.45, 0.7, h).oneMinus());
    const amp = mix(0.03, 0.13, h).mul(calm.mul(0.6).oneMinus());
    return (shape === 'campfire' ? sdCampfire(q) : sdHead(q)).add(n.mul(2).oneMinus().mul(amp));
  };

  const fragment = Fn(() => {
    const ro = varying(vec3(modelWorldMatrixInverse.mul(vec4(cameraPosition, 1))));
    const toBack = varying(positionGeometry.sub(ro));
    const tBack = length(toBack).toVar();
    const rd = toBack.div(tBack).toVar();

    const inv = rd.reciprocal();
    const lo = min(vec3(...BOX.min).sub(ro).mul(inv), vec3(...BOX.max).sub(ro).mul(inv));
    const tNear = max(max(lo.x, max(lo.y, lo.z)), 0);

    // View z is linear along a camera ray, so the scene depth converts to a distance on this ray.
    const sceneZ = perspectiveDepthToViewZ(sceneDepth.sample(screenUV), cameraNear, cameraFar);
    const tEnd = min(tBack, tBack.mul(sceneZ.div(positionView.z))).toVar();

    const t = tNear.add(interleavedGradientNoise(screenCoordinate).mul(0.02)).toVar();
    const heat = float(0).toVar();

    Loop(STEPS, () => {
      If(t.greaterThanEqual(tEnd), () => {
        Break();
      });
      const p = ro.add(rd.mul(t)).toVar();
      const d = field(p).toVar();
      const density = smoothstep(0, 0.035, d.negate())
        .mul(smoothstep(NECK_Y, NECK_Y + 0.1, p.y))
        .mul(tEnd.sub(t).div(0.03).saturate()); // soft fade where the fire meets geometry
      const step = clamp(d.abs().mul(0.7), 0.01, 0.06).toVar();
      heat.addAssign(density.mul(step));
      t.addAssign(step);
    });

    // Colour from the integrated heat: thick chords go white, thin tongues stay orange, from any angle.
    const x = exp(heat.mul(-14)).oneMinus().toVar();
    const color = mix(mix(u.tip, u.body, smoothstep(0.05, 0.45, x)), u.core, smoothstep(0.8, 0.99, x));
    const alpha = smoothstep(0, 0.25, x).toVar();
    return vec4(color.mul(mix(1, 1.8, smoothstep(0.5, 1, x))).mul(alpha), alpha);
  });

  const material = new THREE.NodeMaterial();
  material.fragmentNode = fragment();
  material.side = THREE.BackSide;
  material.transparent = true;
  material.depthTest = material.depthWrite = false;
  material.fog = false;
  // The output is premultiplied: emission must not be scaled by alpha a second time.
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;

  const size = BOX.max.map((v, i) => v - BOX.min[i]);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]).translate(0, (BOX.max[1] + BOX.min[1]) / 2, 0), material);
  mesh.frustumCulled = false;

  const lag1 = new THREE.Vector3(), lag2 = new THREE.Vector3(), inverse = new THREE.Quaternion();
  let primed = false;

  return {
    mesh,
    uniforms: u,
    setPalette(name: PaletteName) {
      const p = PALETTES[name];
      u.core.value.set(p.core);
      u.body.value.set(p.body);
      u.tip.value.set(p.tip);
    },
    /** Follow the head (position and rotation only, never scale) and update the trailing lag. */
    update(position: THREE.Vector3, quaternion: THREE.Quaternion, dt: number) {
      mesh.position.copy(position);
      mesh.quaternion.copy(quaternion);
      if (!primed) {
        lag1.copy(position);
        lag2.copy(position);
        primed = true;
      }
      lag1.lerp(position, 1 - Math.exp(-dt / 0.1));
      lag2.lerp(position, 1 - Math.exp(-dt / 0.28));
      inverse.copy(quaternion).invert();
      u.lag1.value.copy(lag1).sub(position).applyQuaternion(inverse).multiplyScalar(LAG_GAIN).clampLength(0, 0.25);
      u.lag2.value.copy(lag2).sub(position).applyQuaternion(inverse).multiplyScalar(LAG_GAIN).clampLength(0, 0.3);
      u.up.value.set(0, 1, 0).applyQuaternion(inverse);
    },
  };
}
