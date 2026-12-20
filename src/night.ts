import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, uv, time, mix, sin, cos, fract, floor, length, smoothstep, hash, instanceIndex,
  mx_noise_float, positionWorld, positionLocal, positionGeometry, positionView, normalWorldGeometry,
  step, screenUV, cameraNear, cameraFar, perspectiveDepthToViewZ,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Node graphs are typed loosely: the WGSL compiler is what actually checks these shaders.
type N = any;

/** Where the campfire burns: in front of the seat and a little to the side, so the camera sees both fires. */
export const CAMPFIRE = new THREE.Vector3(0.55, 0, 1.15);
const FOG = 0x05070d;
/** Low over the trees, to the right of the default view; the moonlight in main.ts comes from the same side. */
export const MOON = new THREE.Vector3(0.734, 0.156, -0.661);

/**
 * Night clearing: starry sky, a ring of pines in silhouette, grass, a log to sit on and a campfire with
 * its stones, embers, sparks, mist and fireflies. Glowing things go to `fxScene` so they bloom.
 */
export function createNight(scene: THREE.Scene, fxScene: THREE.Scene, headPosition: THREE.Vector3, sceneDepth: N) {
  scene.fog = new THREE.Fog(FOG, 4, 15);

  // Deterministic scatter so the scene looks the same on every load.
  let seed = 7;
  const rnd = (a = 0, b = 1) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return a + (b - a) * (seed / 4294967296);
  };
  const spot = new THREE.Object3D(), color = new THREE.Color();
  const place = (mesh: THREE.InstancedMesh, i: number) => {
    spot.updateMatrix();
    mesh.setMatrixAt(i, spot.matrix);
  };

  // Sky: a paler horizon so the trees read as silhouettes, and stars that twinkle.
  const dir = normalWorldGeometry;
  const cell = dir.mul(110);
  const id = hash(floor(cell).dot(vec3(127.1, 311.7, 74.7)));
  const star = smoothstep(0.14, 0.0, length(fract(cell).sub(0.5)))
    .mul(smoothstep(0.992, 1, id))
    .mul(sin(time.mul(id.mul(4).add(1)).add(id.mul(90))).mul(0.3).add(0.7))
    .mul(smoothstep(0.03, 0.25, dir.y));
  // Moon: a disc with faint seas and two halos, since the sky itself does not bloom.
  const toMoon = dir.dot(vec3(MOON.x, MOON.y, MOON.z)).max(0);
  const seas = mx_noise_float(dir.mul(55)).mul(0.18).add(0.82);
  const moonlight = vec3(1, 0.96, 0.86).mul(smoothstep(Math.cos(0.03), Math.cos(0.026), toMoon).mul(seas).mul(1.6))
    .add(vec3(0.5, 0.62, 1).mul(toMoon.pow(900).mul(0.3).add(toMoon.pow(50).mul(0.07))));
  scene.backgroundNode = mix(vec3(0.022, 0.035, 0.075), vec3(0.004, 0.006, 0.016), smoothstep(0, 0.55, dir.y))
    .add(star.mul(vec3(0.9, 0.95, 1.2)))
    .add(moonlight);

  const groundMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  const patches = mx_noise_float(positionWorld.mul(2.2)).mul(0.5).add(mx_noise_float(positionWorld.mul(9)).mul(0.25)).add(0.5);
  groundMaterial.colorNode = mix(vec3(0.05, 0.05, 0.035), vec3(0.16, 0.14, 0.1), patches.saturate());
  const ground = new THREE.Mesh(new THREE.CircleGeometry(30, 48).rotateX(-Math.PI / 2), groundMaterial);
  ground.receiveShadow = true;
  scene.add(ground);

  // Firs in tiers of drooping boughs: a near ring the fire still reaches and a far one that fog flattens into a treeline.
  const TREES = 130;
  const fir = mergeGeometries([[1.6, 3, 0.5], [1.3, 2.8, 2], [1, 2.4, 3.6], [0.7, 2.1, 5], [0.4, 1.8, 6.3]].map(([radius, height, base]) =>
    new THREE.ConeGeometry(radius, height, 9, 1, true).translate(0, base + height / 2, 0)));
  const boughs = new THREE.MeshStandardNodeMaterial({ roughness: 1, side: THREE.DoubleSide });
  // Ragged edges: every bough tip is pushed in or out a little, differently on each tree.
  boughs.positionNode = positionLocal.add(positionGeometry.mul(vec3(1, 0, 1)).mul(mx_noise_float(positionGeometry.mul(3).add(hash(instanceIndex).mul(40))).mul(0.3)));
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.2, 5, 6).translate(0, 2.5, 0), new THREE.MeshStandardNodeMaterial({ color: 0x1c140e, roughness: 1 }), TREES);
  const crowns = new THREE.InstancedMesh(fir, boughs, TREES);
  const moonAngle = Math.atan2(MOON.x, MOON.z);
  for (let i = 0; i < TREES; i++) {
    const radius = i < 50 ? rnd(8, 15) : rnd(15, 26), size = rnd(0.8, 1.5);
    let angle: number;
    do angle = rnd(0, Math.PI * 2); while (Math.abs(Math.atan2(Math.sin(angle - moonAngle), Math.cos(angle - moonAngle))) < 3.2 / radius); // a gap for the moon
    spot.position.set(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
    spot.rotation.set(rnd(-0.04, 0.04), rnd(0, 6), rnd(-0.04, 0.04));
    spot.scale.set(size, size * rnd(0.9, 1.3), size);
    place(trunks, i);
    place(crowns, i);
    crowns.setColorAt(i, color.setHSL(rnd(0.33, 0.42), rnd(0.3, 0.5), rnd(0.05, 0.1)));
  }

  // A dark band behind the last trunks, so no strip of horizon shows between them.
  const treeline = new THREE.CylinderGeometry(27, 27, 3, 400, 1, true).translate(0, 1.5, 0);
  const rim = treeline.getAttribute('position');
  for (let i = 0; i < rim.count; i++) if (rim.getY(i) > 1) rim.setY(i, 3 + (i % 2) * rnd(0.6, 2) + Math.sin(i * 0.11) * 0.5); // distant fir tops
  scene.add(new THREE.Mesh(treeline, new THREE.MeshBasicNodeMaterial({ color: 0x030508, side: THREE.BackSide, fog: false })));

  // Boulders half sunk in the ground break up the flat clearing.
  const ROCKS = 16;
  const rocks = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.3, 1), new THREE.MeshStandardNodeMaterial({ color: 0x4a4a48, roughness: 0.95, flatShading: true }), ROCKS);
  for (let i = 0; i < ROCKS; i++) {
    const angle = rnd(0, Math.PI * 2), radius = rnd(2.6, 7.5);
    spot.position.set(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
    spot.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6));
    spot.scale.set(rnd(0.5, 1.6), rnd(0.35, 0.8), rnd(0.5, 1.6));
    place(rocks, i);
  }
  rocks.castShadow = rocks.receiveShadow = true;
  rocks.frustumCulled = false;
  scene.add(rocks);

  // Grass that leans in the breeze; none under the fire or the log.
  const BLADES = 24000;
  const grassMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, side: THREE.DoubleSide });
  const tip = positionGeometry.y.div(0.22);
  const breeze = sin(time.mul(1.4).add(hash(instanceIndex).mul(6.28))).mul(0.035).add(sin(time.mul(0.5)).mul(0.02));
  grassMaterial.positionNode = positionLocal.add(vec3(breeze.mul(tip).mul(tip), 0, 0));
  const blade = new THREE.PlaneGeometry(0.022, 0.22, 1, 3).translate(0, 0.11, 0);
  const at = blade.getAttribute('position');
  for (let i = 0; i < at.count; i++) at.setX(i, at.getX(i) * (1 - at.getY(i) / 0.22)); // taper to a point
  const grass = new THREE.InstancedMesh(blade, grassMaterial, BLADES);
  for (let i = 0; i < BLADES; i++) {
    do {
      const angle = rnd(0, Math.PI * 2), radius = 0.4 + 5.5 * Math.sqrt(rnd());
      spot.position.set(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
    } while (spot.position.distanceTo(CAMPFIRE) < 0.5 || (Math.abs(spot.position.x) < 0.85 && Math.abs(spot.position.z + 0.075) < 0.24));
    spot.rotation.set(rnd(-0.35, 0.35), rnd(0, 6), rnd(-0.35, 0.35));
    spot.scale.set(1, rnd(0.5, 1.5), 1);
    place(grass, i);
    grass.setColorAt(i, color.setHSL(rnd(0.2, 0.3), rnd(0.35, 0.6), rnd(0.18, 0.4)));
  }

  // The log the character sits on (its top is where the old seat block's top was).
  const bark = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  const grain = mx_noise_float(positionWorld.mul(vec3(3, 40, 40))).mul(0.5).add(0.5);
  bark.colorNode = mix(vec3(0.05, 0.035, 0.025), vec3(0.2, 0.14, 0.09), grain.saturate());
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.2175, 0.2175, 1.6, 20).rotateZ(Math.PI / 2), [bark, new THREE.MeshStandardNodeMaterial({ color: 0x6b5236, roughness: 1 }), new THREE.MeshStandardNodeMaterial({ color: 0x6b5236, roughness: 1 })]);
  seat.position.set(0, 0.2175, -0.075);
  seat.castShadow = seat.receiveShadow = true;

  // Campfire: a ring of stones, charred logs leaning together and a bed of embers that breathes.
  const pit = new THREE.Group();
  pit.position.copy(CAMPFIRE);
  const STONES = 11;
  const stones = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.085, 1), new THREE.MeshStandardNodeMaterial({ color: 0x5a5852, roughness: 0.95, flatShading: true }), STONES);
  for (let i = 0; i < STONES; i++) {
    const angle = (i / STONES) * Math.PI * 2 + rnd(-0.1, 0.1);
    spot.position.set(Math.sin(angle) * 0.34, 0.03, Math.cos(angle) * 0.34);
    spot.rotation.set(rnd(0, 6), rnd(0, 6), rnd(0, 6));
    spot.scale.set(rnd(0.8, 1.3), rnd(0.55, 0.8), rnd(0.8, 1.3));
    place(stones, i);
  }
  const glow = mx_noise_float(positionWorld.mul(26).add(vec3(0, time.mul(0.25), 0))).mul(0.5).add(0.5);
  const hot = vec3(1, 0.32, 0.05).mul(glow.pow(2)).mul(sin(time.mul(2.3)).mul(0.15).add(0.85));
  const char = new THREE.MeshStandardNodeMaterial({ color: 0x0d0a08, roughness: 1 });
  char.emissiveNode = hot.mul(smoothstep(0.3, 0.02, positionWorld.y)).mul(2.5);
  const LOGS = 6;
  const logs = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.04, 0.52, 7), char, LOGS);
  for (let i = 0; i < LOGS; i++) {
    const angle = (i / LOGS) * Math.PI * 2 + rnd(-0.2, 0.2);
    spot.position.set(Math.sin(angle) * 0.11, 0.17, Math.cos(angle) * 0.11);
    spot.rotation.set(0, 0, 0);
    spot.scale.setScalar(1);
    spot.rotateY(angle).rotateX(-rnd(0.75, 0.95));
    place(logs, i);
  }
  const coals = new THREE.MeshStandardNodeMaterial({ color: 0x050403, roughness: 1 });
  coals.emissiveNode = hot.mul(4);
  const bed = new THREE.Mesh(new THREE.CircleGeometry(0.24, 20).rotateX(-Math.PI / 2).translate(0, 0.02, 0), coals);
  pit.add(stones, logs, bed);

  for (const mesh of [trunks, crowns, grass, stones, logs]) mesh.frustumCulled = false;
  for (const mesh of [stones, logs]) mesh.castShadow = mesh.receiveShadow = true;
  grass.receiveShadow = true;
  scene.add(trunks, crowns, grass, seat, pit);

  const fireLight = new THREE.PointLight(0xff8a3a, 5, 0, 1.7);
  fireLight.position.copy(CAMPFIRE).setY(0.42);
  fireLight.castShadow = true;
  fireLight.shadow.camera.near = 0.1;
  fireLight.shadow.camera.far = 10;
  fireLight.shadow.mapSize.set(1024, 1024);
  fireLight.shadow.bias = -0.001;
  fireLight.shadow.normalBias = 0.03;
  fireLight.shadow.radius = 5;
  scene.add(fireLight);

  // Camera-facing dots whose motion lives in the shader: `at(seed)` gives centre, radius and rgb+alpha.
  // fxScene has no depth buffer, so each dot checks the main scene's depth itself to hide behind things.
  const motes = (count: number, at: (h: (k: number) => N) => { position: N; size: N; color: N }) => {
    const material = new THREE.SpriteNodeMaterial({ depthWrite: false, depthTest: false, fog: false });
    const mote = at((k) => hash(instanceIndex.add(k * 7919)));
    material.positionNode = mote.position;
    material.scaleNode = mote.size;
    const inFront = step(perspectiveDepthToViewZ(sceneDepth.sample(screenUV), cameraNear, cameraFar), positionView.z);
    const soft = smoothstep(0.5, 0.1, length(uv().sub(0.5))).mul(mote.color.a).mul(inFront);
    material.outputNode = vec4(mote.color.rgb.mul(soft), soft); // premultiplied, like the flame
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, count);
    mesh.frustumCulled = false;
    return mesh;
  };
  // Sparks: born in a fire, carried up on a wobbling path, cooling from yellow to red as they die.
  const sparks = (count: number, origin: N, spread: number, height: number) => motes(count, (h) => {
    const life = fract(time.mul(mix(0.18, 0.5, h(1))).add(h(2))).toVar();
    const wobble = vec3(sin(time.mul(2.1).add(h(3).mul(40))), 0, cos(time.mul(1.7).add(h(4).mul(40)))).mul(life).mul(0.12);
    const start = vec3(h(5).sub(0.5).mul(spread), 0, h(6).sub(0.5).mul(spread));
    return {
      position: origin.add(start).add(wobble).add(vec3(0, life.pow(0.8).mul(height).mul(mix(0.5, 1, h(7))), 0)),
      size: mix(0.006, 0.016, h(8)),
      color: vec4(mix(vec3(1, 0.75, 0.3), vec3(1, 0.18, 0.02), life).mul(3), smoothstep(0, 0.08, life).mul(life.oneMinus().pow(1.5))),
    };
  });
  const head = uniform(headPosition);
  // Smoke: big faint puffs that swell, cool from fire-lit orange to grey and lean with the breeze as they climb.
  const smoke = (count: number, origin: N, spread: number, height: number, size: number, alpha: number) => motes(count, (h) => {
    const life = fract(time.mul(mix(0.05, 0.09, h(1))).add(h(2))).toVar();
    const lean = vec3(sin(time.mul(0.4).add(h(3).mul(40))).mul(0.12).add(0.22), 0, cos(time.mul(0.3).add(h(4).mul(40))).mul(0.12)).mul(life.pow(1.5)).mul(height);
    const ragged = mx_noise_float(vec3(uv().mul(3), h(5).mul(50).add(time.mul(0.15)))).mul(0.5).add(0.5);
    return {
      position: origin.add(vec3(h(6).sub(0.5).mul(spread), life.mul(height), h(7).sub(0.5).mul(spread))).add(lean),
      size: mix(0.3, 1.4, life).mul(mix(0.7, 1.3, h(8))).mul(size),
      color: vec4(mix(vec3(0.7, 0.32, 0.11), vec3(0.17, 0.18, 0.22), smoothstep(0, 0.45, life)), smoothstep(0, 0.12, life).mul(life.oneMinus().pow(1.5)).mul(ragged).mul(alpha)),
    };
  });
  // Fireflies drifting through the clearing, each blinking on its own rhythm.
  const fireflies = motes(36, (h) => {
    const angle = h(1).mul(6.28).add(time.mul(h(2).sub(0.5)).mul(0.12));
    const radius = mix(1.8, 6, h(3));
    return {
      position: vec3(sin(angle).mul(radius), mix(0.3, 1.9, h(4)).add(sin(time.mul(0.7).add(h(5).mul(30))).mul(0.15)), cos(angle).mul(radius)),
      size: float(0.03),
      color: vec4(vec3(0.75, 1, 0.3).mul(2), smoothstep(0.2, 0.9, sin(time.mul(mix(0.6, 1.6, h(6))).add(h(7).mul(30))))),
    };
  });
  // A wide soft glow stands in for the light the smoke and mist scatter around the campfire.
  const halo = motes(1, () => ({ position: vec3(CAMPFIRE.x, 0.45, CAMPFIRE.z), size: float(2.6), color: vec4(1, 0.45, 0.15, 0.1) }));
  fxScene.add(smoke(44, vec3(CAMPFIRE.x, 0.95, CAMPFIRE.z), 0.15, 3.2, 0.8, 0.36), smoke(10, head.add(vec3(0, 0.55, 0)), 0.05, 1.4, 0.3, 0.35), sparks(90, vec3(CAMPFIRE.x, 0.25, CAMPFIRE.z), 0.22, 1.9), sparks(26, head.add(vec3(0, 0.3, 0)), 0.2, 0.9), fireflies, halo);

  // Low mist: flat billboards hugging the ground that pick up the fire's colour near it.
  const mistMaterial = new THREE.SpriteNodeMaterial({ depthWrite: false });
  const m = (k: number): N => hash(instanceIndex.add(k * 7919));
  const mistAngle = m(1).mul(6.28).add(time.mul(0.015));
  const mistAt = vec3(sin(mistAngle).mul(mix(1.6, 7, m(2))), 0.24, cos(mistAngle).mul(mix(1.6, 7, m(2)))).toVar() as N;
  mistMaterial.positionNode = mistAt;
  mistMaterial.scaleNode = vec2(mix(2.2, 4, m(3)), 0.5);
  const warmth = float(1).div(length(mistAt.sub(vec3(CAMPFIRE.x, 0, CAMPFIRE.z))).pow(2).mul(0.5).add(1));
  mistMaterial.colorNode = mix(vec3(0.1, 0.13, 0.2), vec3(1, 0.5, 0.2), warmth);
  const puff = Fn(() => {
    const p: N = uv();
    return smoothstep(1, 0.1, length(p.sub(0.5).mul(2))).mul(mx_noise_float(vec3(p.x.mul(3).add(m(4).mul(20)), p.y.mul(1.5), time.mul(0.05))).mul(0.5).add(0.5));
  });
  mistMaterial.opacityNode = puff().mul(0.32);
  const mist = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mistMaterial, 34);
  mist.frustumCulled = false;
  mist.renderOrder = 1;
  scene.add(mist);

  return { fireLight, intensity: fireLight.intensity };
}
