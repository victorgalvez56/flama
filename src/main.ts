import * as THREE from 'three/webgpu';
import { pass, renderOutput, vec4, vec3, vec2, positionLocal, fract, sin, step, mix, uniform, screenUV, time, smoothstep, length, mx_noise_float } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createFire, type PaletteName } from './fire';
import { createNight, CAMPFIRE, MOON } from './night';
import { dress } from './cloth';
import { createFireSound } from './sound';

// Clip names authored in blender/moves.py.
const MOVES = ['Think', 'Relax', 'Wave'] as const;
const LIGHT_INTENSITY = 3;
const LIGHT_COLORS = { fire: 0xffe2c4, cold: 0x8fc4ff }; // pale enough that lit cloth keeps its blue

const status = document.getElementById('status')!;
const bar = document.getElementById('bar')!;

// Dev aid: GPU shader errors only reach the console, so mirror the first one onto the page.
let failed = false;
if (import.meta.env.DEV) {
  const log = console.error;
  console.error = (...args: unknown[]) => {
    log(...args);
    if (!failed) status.textContent = args.map(String).join(' ').slice(0, 800);
    failed = true;
  };
}

async function start() {
  const params = new URLSearchParams(location.search);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Dev aid: ?shot=flame|tour plays a scripted camera move on a 1080x1920 canvas (1920x1080 with &wide), records it and downloads the clip.
  const shot = import.meta.env.DEV ? params.get('shot') : null;

  const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: params.has('webgl') });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.shadowMap.enabled = true;
  await renderer.init();
  renderer.domElement.setAttribute('role', 'img');
  renderer.domElement.setAttribute('aria-label', 'Real-time 3D scene: a character in a blue sweater whose head is a flame, wearing a black visor, sitting on a log by a campfire in a forest clearing at night');
  document.querySelector('main')!.append(renderer.domElement);

  const scene = new THREE.Scene();
  const fxScene = new THREE.Scene(); // flames and sparks only: no background, so the pass keeps a clean alpha
  const headPosition = new THREE.Vector3(), headRotation = new THREE.Quaternion();

  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.1, 50);
  camera.position.set(-1.9, 1.05, 3.5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0.2, 0.72, 0.35); // between the character and the campfire
  controls.enableDamping = true;
  controls.minDistance = 1;
  controls.maxDistance = 5.5; // stay inside the ring of trees
  controls.maxPolarAngle = Math.PI * 0.47; // never down among the grass blades

  // Enough cool fill that the clothes keep their own colours; the flame adds the warm key.
  scene.add(new THREE.HemisphereLight(0x8295b6, 0x2a2420, 0.6));
  const moon = new THREE.DirectionalLight(0x9db4ff, 0.5);
  moon.position.copy(MOON).setY(0.5); // higher than the disc in the sky, so it still lights shoulders and ground
  scene.add(moon);

  // Everything that rides on the head: the flame's light and the mask.
  const headRig = new THREE.Group();
  scene.add(headRig);

  const flameLight = new THREE.PointLight(LIGHT_COLORS.fire, LIGHT_INTENSITY, 0, 1.6);
  // In front of the face: from inside the head the collar would shadow the whole torso.
  flameLight.position.set(0, 0.18, 0.3);
  flameLight.castShadow = true;
  // The fist passes 0.2 m from the light: the default 0.5 m near plane would clip its shadow.
  flameLight.shadow.camera.near = 0.1;
  flameLight.shadow.camera.far = 8;
  flameLight.shadow.mapSize.set(1024, 1024);
  flameLight.shadow.bias = -0.0005; // about 1 mm at the chest, 2 cm on the ground: contact shadows survive
  flameLight.shadow.normalBias = 0.02;
  flameLight.shadow.radius = 4;
  flameLight.shadow.intensity = 0.5; // leaning forward, the torso shadows the whole lap: at full strength the shorts read as bare skin
  headRig.add(flameLight);

  // Angular shades: two wings meeting in a point over the nose, tips up and out.
  const wing = [[0, -0.056], [0.094, -0.015], [0.188, 0.106], [0.075, 0.044], [0, 0.022]];
  const outline = [...wing, ...wing.slice(1, -1).reverse().map(([x, y]) => [-x, y])];
  const visorShape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  const visorMaterial = new THREE.MeshBasicNodeMaterial(); // unlit: the flame light 15 cm away would bleach a glossy one
  const streak = step(0.55, fract(positionLocal.x.mul(0.8).sub(positionLocal.y.mul(0.6)).mul(30)))
    .mul(step(0.035, positionLocal.x.abs()))
    .mul(step(positionLocal.x.abs(), 0.115));
  // Alpha 0 marks the visor in the scene pass so the flame's bloom is not added over it (it must stay black).
  visorMaterial.outputNode = vec4(mix(vec3(0.004), vec3(0.62, 0.68, 0.74), streak), 0);
  const visorGeometry = new THREE.ExtrudeGeometry(visorShape, { depth: 0.01, bevelEnabled: false, curveSegments: 1, steps: 1 });
  // Wrap it around the face instead of leaving a flat plate.
  const bend = visorGeometry.getAttribute('position');
  for (let i = 0; i < bend.count; i++) bend.setZ(i, bend.getZ(i) - 1.0 * bend.getX(i) ** 2);
  const visor = new THREE.Mesh(visorGeometry, visorMaterial);
  visor.position.set(0, 0.15, 0.152);
  headRig.add(visor);

  const gltf = await new GLTFLoader().loadAsync('models/character.glb');
  const model = gltf.scene;
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
  });
  dress(model);
  model.getObjectByName('Seat')!.visible = false; // the clearing provides a log instead of the studio block
  scene.add(model);

  const head = model.getObjectByName('Head') as THREE.Bone | undefined;
  if (!head?.isBone) throw new Error('Model contract: no bone named "Head"');
  model.updateMatrixWorld(true);
  // Bone axes are arbitrary; this turns the head's rotation into "upright, facing forward" at rest.
  const restOffset = head.getWorldQuaternion(new THREE.Quaternion()).invert();

  // The clips are held poses, so breathing and a slow head sway are layered on top each frame.
  const alive = ([['spine_02', 0.016, 1.5], ['Head', 0.03, 0.7]] as const).map(([name, amount, rate]) => ({
    bone: model.getObjectByName(name)!,
    amount,
    rate,
    pose: new THREE.Quaternion(),
  }));

  const mixer = new THREE.AnimationMixer(model);
  let current: THREE.AnimationAction | undefined;
  let busyUntil = 0; // a click in the middle of a fade would restart both weights and pop the pose
  const moveButtons = MOVES.map((name) => {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name);
    const button = document.createElement('button');
    button.textContent = name;
    button.onclick = () => {
      if (!clip || mixer.time < busyUntil) return;
      const next = mixer.clipAction(clip);
      if (next !== current) {
        next.reset().play();
        // The first move starts at full weight: fading it in would show the T pose sinking into the seat.
        if (current) {
          next.fadeIn(0.5);
          current.fadeOut(0.5);
          busyUntil = mixer.time + 0.5;
        }
        current = next;
      }
      for (const b of moveButtons) b.setAttribute('aria-pressed', String(b === button));
    };
    button.disabled = !clip;
    return button;
  });

  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  const sceneDepth = scenePass.getTextureNode('depth');
  const night = createNight(scene, fxScene, headPosition, sceneDepth);
  const fire = createFire(sceneDepth);
  const campfire = createFire(sceneDepth, 'campfire');
  campfire.mesh.scale.setScalar(1.5);
  fxScene.add(fire.mesh, campfire.mesh);
  const fx = pass(fxScene, camera, { depthBuffer: false, samples: 0 }).getTextureNode();
  // The flame is premultiplied, so it composites with "over"; bloom is fed by the flame alone and skips the visor.
  // Heat haze: the air above the campfire bends whatever lies behind it.
  const heatAt = uniform(new THREE.Vector2()), heatSize = uniform(new THREE.Vector2(1, 1)), heatDepth = uniform(1e6);
  const around = screenUV.sub(heatAt).div(heatSize);
  const ripple = vec3(around.x.mul(3), around.y.mul(4).add(time.mul(1.6)), time.mul(0.5));
  const behind = smoothstep(heatDepth.negate(), heatDepth.negate().sub(0.3), scenePass.getViewZNode());
  const haze = vec2(mx_noise_float(ripple), mx_noise_float(ripple.add(17))).mul(smoothstep(1, 0.2, length(around))).mul(behind).mul(heatSize.y).mul(0.03);
  const base = scenePass.getTextureNode().sample(screenUV.add(haze));
  // Contact shadows: occlusion from depth alone (normals are rebuilt), at half resolution.
  const occlusion = ao(sceneDepth, null as never, camera) // no normal pass: the node rebuilds normals from depth;
  occlusion.resolutionScale = 0.5;
  occlusion.radius.value = 0.2;
  const grounded = base.rgb.mul(mix(1, occlusion.getTextureNode().r, 0.55)); // full strength draws dark outlines round the limbs
  const lit = grounded.mul(fx.a.oneMinus()).add(fx.rgb).add(bloom(fx, 0.22, 0.45, 1).rgb.mul(base.a));
  // Depth of field: sharp at the orbit target, soft trees and foreground grass.
  const focus = uniform(4);
  // Trees and sky share one clamped depth: a depth edge between them makes the blur blocky.
  const filmed = dof(vec4(lit, 1), scenePass.getViewZNode().max(-9), focus, 6, 0.6);
  pipeline.outputColorTransform = false;
  // Grade on the finished picture: cool shadows against warm highlights, darker corners, a little film grain.
  const picture = vec4(fxaa(renderOutput(filmed as never)) as never).rgb;
  const luma = picture.dot(vec3(0.2126, 0.7152, 0.0722));
  const toned = picture.mul(mix(vec3(0.93, 1, 1.09), vec3(1.05, 1, 0.94), smoothstep(0, 0.6, luma)));
  const corners = mix(0.5, 1, smoothstep(0.85, 0.3, length(screenUV.sub(0.5))));
  const grainTime = uniform(0);
  const grain = fract(sin(screenUV.add(grainTime).dot(vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).mul(0.035);
  pipeline.outputNode = vec4(toned.mul(corners).add(grain), 1);

  let palette: PaletteName = 'fire';
  const cold = document.createElement('button');
  cold.textContent = 'Cold flame';
  cold.setAttribute('aria-pressed', 'false');
  cold.onclick = () => {
    palette = palette === 'fire' ? 'cold' : 'fire';
    fire.setPalette(palette);
    flameLight.color.set(LIGHT_COLORS[palette]);
    cold.setAttribute('aria-pressed', String(palette === 'cold'));
  };
  const setSound = createFireSound();
  const sound = document.createElement('button');
  sound.textContent = 'Sound';
  sound.setAttribute('aria-pressed', 'false');
  sound.onclick = () => {
    const on = sound.getAttribute('aria-pressed') !== 'true';
    sound.setAttribute('aria-pressed', String(on));
    void setSound(on);
  };
  bar.append(...moveButtons, document.createElement('span'), cold, sound);
  if (calm) fire.uniforms.speed.value = campfire.uniforms.speed.value = 0.3;

  // Keep the whole seated figure in frame, flame tip included: about 2.1 m tall and 1.65 m wide at the orbit distance.
  const frame = () => {
    const [width, height] = shot ? (params.has('wide') ? [1280, 720] : [720, 1280]) : [innerWidth, innerHeight];
    camera.aspect = width / height;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(0.32, 0.252 / camera.aspect)));
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  };
  if (shot) renderer.setPixelRatio(1.5);
  frame();
  addEventListener('resize', frame);

  // Presentation camera: glide in from above the clearing, then drift round the scene whenever it is left alone.
  const home = camera.position.clone(), above = new THREE.Vector3(-3.6, 2.6, 4.6);
  let intro = calm ? 1 : 0, idle = 0, slow = 0, frames = 0, ratio = renderer.getPixelRatio();
  controls.autoRotateSpeed = 0.35;
  for (const type of ['pointerdown', 'wheel']) renderer.domElement.addEventListener(type, () => { intro = 1; idle = 0; controls.autoRotate = false; });

  const SHOT_SECONDS = shot === 'flame' ? 16 : 22, orbitTarget = controls.target.clone(), aim = new THREE.Vector3();
  const ease = (x: number) => { const k = THREE.MathUtils.clamp(x, 0, 1); return k * k * k * (k * (6 * k - 15) + 10); };
  let shotTime = -1;
  const film = (dt: number) => {
    if (shotTime < 0) {
      shotTime = 0;
      const recorder = new MediaRecorder(renderer.domElement.captureStream(30), { mimeType: 'video/mp4;codecs=avc1.640033', videoBitsPerSecond: 40e6 });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.onstop = () => {
        const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(chunks, { type: 'video/mp4' })), download: `flama-${shot}.mp4` });
        link.click();
        status.textContent = 'shot saved';
      };
      recorder.start();
      setTimeout(() => recorder.stop(), SHOT_SECONDS * 1000);
      if (shot === 'tour') [[8, moveButtons[2]], [13, moveButtons[1]], [16, cold], [20, cold]].forEach(([at, button]) => setTimeout(() => (button as HTMLButtonElement).click(), (at as number) * 1000));
    }
    shotTime += dt;
    // flame: start on the burning head and draw back until the campfire is in frame. tour: glide in, then walk round the clearing.
    const k = shot === 'flame' ? ease(shotTime / 14) : ease((shotTime - 4) / 18);
    const azimuth = shot === 'flame' ? -0.3 - 0.3 * k : -0.588 + 1.0 * k;
    const distance = shot === 'flame' ? 1.5 + 3.5 * k : 3.8 - 0.5 * Math.sin(Math.PI * k);
    const height = shot === 'flame' ? 0.05 + 0.1 * k : 0.087;
    if (shot === 'flame') aim.copy(headPosition).setY(headPosition.y + 0.12).lerp(orbitTarget, k);
    else aim.copy(orbitTarget);
    camera.position.set(aim.x + distance * Math.sin(azimuth) * Math.cos(height), aim.y + distance * Math.sin(height), aim.z + distance * Math.cos(azimuth) * Math.cos(height));
    if (shot === 'tour' && shotTime < 4) camera.position.lerpVectors(above, camera.position, 1 - (1 - shotTime / 4) ** 3);
    camera.lookAt(aim);
    focus.value = camera.position.distanceTo(aim);
  };

  const timer = new THREE.Timer();
  const parentWorld = new THREE.Quaternion(), turn = new THREE.Quaternion(), yaw = new THREE.Quaternion();
  const upright = new THREE.Quaternion(), firePosition = CAMPFIRE.clone().setY(0.2);
  const hot = new THREE.Vector3(), HOT = CAMPFIRE.clone().setY(1.05);
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05), t = timer.getElapsed();
    mixer.update(dt);
    if (!calm) for (const a of alive) a.pose.copy(a.bone.quaternion), a.bone.rotateX(Math.sin(t * a.rate) * a.amount);
    if (!calm) {
      // Every so often the head drifts towards the campfire (to its left) and back: a slow, uneven glance.
      const glance = 0.2 * THREE.MathUtils.smoothstep(Math.sin(t * 0.23) + 0.5 * Math.sin(t * 0.61), 0.2, 1.2);
      head.parent!.getWorldQuaternion(parentWorld);
      head.quaternion.premultiply(turn.copy(parentWorld).invert().multiply(yaw.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, glance)).multiply(parentWorld));
    }
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(headPosition);
    head.getWorldQuaternion(headRotation).multiply(restOffset);
    headRig.position.copy(headPosition);
    headRig.quaternion.copy(headRotation);
    fire.update(headPosition, headRotation, dt);
    const flicker = calm ? 1 : 0.82 + 0.12 * Math.sin(t * 5.1) * Math.sin(t * 1.7) + 0.06 * Math.sin(t * 23);
    flameLight.intensity = LIGHT_INTENSITY * flicker;
    campfire.update(firePosition, upright, dt);
    night.fireLight.intensity = night.intensity * (calm ? 1 : 0.8 + 0.14 * Math.sin(t * 6.3) * Math.sin(t * 2.1) + 0.06 * Math.sin(t * 19));
    if (!calm) {
      night.fireLight.position.set(CAMPFIRE.x + 0.03 * Math.sin(t * 7.3), 0.42, CAMPFIRE.z + 0.03 * Math.sin(t * 5.9 + 1)); // shadows dance
      const far = camera.position.distanceTo(HOT), span = 2 * far * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      hot.copy(HOT).project(camera);
      heatAt.value.set(hot.x * 0.5 + 0.5, 0.5 - hot.y * 0.5);
      heatSize.value.set(0.35 / (span * camera.aspect), 0.7 / span);
      heatDepth.value = hot.z < 1 ? far : 1e6; // behind the camera: no haze
    }
    if (shot) film(dt);
    else if (intro < 1) {
      intro = Math.min(1, intro + dt / 4);
      camera.position.lerpVectors(above, home, 1 - (1 - intro) ** 3);
      camera.lookAt(controls.target);
    } else {
      if (!calm && (idle += dt) > 8) controls.autoRotate = true;
      controls.update();
    }
    if (!shot) focus.value = camera.position.distanceTo(controls.target);
    if (!calm) grainTime.value = t % 1;
    // Quality: when a stretch of frames averages under 40 fps, render fewer pixels (down to 0.75x).
    slow += dt;
    if (++frames === 90) {
      if (!shot && slow / frames > 1 / 40 && ratio > 0.75) renderer.setPixelRatio((ratio -= 0.25)), frame();
      slow = frames = 0;
    }
    pipeline.render();
    // The mixer only rewrites a bone when its clip value changes: hand back the pose it expects.
    if (!calm) for (const a of alive) a.bone.quaternion.copy(a.pose);
  });

  moveButtons[0].click();
  if (!failed) status.textContent = '';
  bar.hidden = false;
}

start().catch((error) => {
  console.error(error);
  status.textContent = `Could not start: ${error?.message ?? error}`;
});
