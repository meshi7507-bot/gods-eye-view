/**
 * @module flight/main
 * @description Flight mode: take off from a real airport, or start anywhere
 * on Earth (the poles included), and fly over Google Photorealistic 3D Tiles
 * when a key or token is configured, else over Esri imagery and keyless
 * terrain. Uses the app's own viewer, tiles loader and fleet models.
 */
import * as Cesium from 'cesium';
import './flight.css';
import '../render/cesium/unbound.js';
import { createApplicationViewer } from '../render/cesium/applicationViewer.js';
import { inputFor } from '../input/dispatcher.js';
import { loadPhotorealisticTileset } from '../render/cesium/google3d.js';
import { createEsriImagery } from '../render/cesium/mapImagery.js';
import { KEYLESS_TERRAIN_URL } from '../maps/keylessTerrain.js';
import { createGoogleTokenSource } from '../maps/googleTokens.js';
import { AIRCRAFT, attitude, createState, step, upAt, v } from './physics.js';
import { REGIONS } from './places.js';
import { ARMAMENT, createCombat } from './combat.js';
import { setupInstall } from './install.js';
import { createFoot } from './foot.js';
import { createAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const KT = 1.94384;
const FT = 3.28084;

const viewer = createApplicationViewer({
  container: $('globe'),
  creditContainer: $('credits'),
  showRenderLoopErrors: false,
});
const { scene, camera } = viewer;
scene.requestRenderMode = false;

let tileset = null;
let catalog = {};
let plane = null; // { key, spec, model, clearance, length }
let state = null;
let view = 'chase';
let camPos = null;
let ground = 0;
let frame = 0;
let last = performance.now();
let mode = 'menu';
let startAir = false;
let picking = false;
let aircraftKey = 'a320';
let releaseCamera = null;
let missileQueued = false;
let combat = null;
let foot = null;
const FOOT = 'foot';
// On-foot controls gathered between frames.
const footCtl = {
  look: { x: 0, y: 0 },
  fire: false,
  jump: false,
  reload: false,
  swap: false,
  zoom: false,
  grenade: false,
};
const audio = createAudio();
let timeOfDay = 'now';
/** A new button from the page's template. */
const newButton = () =>
  $('buttonTpl').content.firstElementChild.cloneNode(true);

// ---------- world ----------
async function loadWorld() {
  const googleApiKey = import.meta.env.GOOGLE_MAPS_API_KEY || '';
  const result = await loadPhotorealisticTileset(
    Cesium,
    {
      googleApiKey,
      cesiumToken: import.meta.env.CESIUM_ION_TOKEN || '',
      googleTokens: googleApiKey ? null : createGoogleTokenSource(),
    },
    { requestRender: () => scene.requestRender() },
  );
  if (result.tileset) {
    tileset = result.tileset;
    scene.primitives.add(tileset);
    $('source').textContent = 'الخريطة: Google ثلاثية الأبعاد (واقعية)';
    return;
  }
  // No key: the whole globe from Esri imagery on keyless terrain.
  scene.globe.show = true;
  scene.globe.depthTestAgainstTerrain = true;
  scene.globe.baseColor = Cesium.Color.fromCssColorString('#1d3b52');
  try {
    viewer.imageryLayers.addImageryProvider(await createEsriImagery());
  } catch (error) {
    console.warn('[flight] Esri imagery unavailable', error);
  }
  try {
    scene.terrainProvider =
      await Cesium.CesiumTerrainProvider.fromUrl(KEYLESS_TERRAIN_URL);
  } catch (error) {
    console.warn('[flight] keyless terrain unavailable', error);
  }
  $('source').textContent =
    'الخريطة: صور الأقمار الصناعية + التضاريس (أضف مفتاح Google لمدن ثلاثية الأبعاد)';
}

async function loadCatalog() {
  try {
    const data = await (await fetch('/models/fleet/catalog.json')).json();
    catalog = data.models ?? data;
  } catch {
    catalog = {};
  }
}

// ---------- heights ----------
const toC3 = (p) => new Cesium.Cartesian3(p.x, p.y, p.z);

function sampleGround(carto, exclude) {
  if (tileset)
    return scene.sampleHeightSupported
      ? scene.sampleHeight(carto, exclude)
      : undefined;
  return scene.globe.getHeight(carto);
}

function heights(pos) {
  const carto = Cesium.Cartographic.fromCartesian(toC3(pos));
  if (!carto) return { ground, alt: 1e6 };
  if (frame % 3 === 0) {
    const h = sampleGround(carto, plane?.model ? [plane.model] : []);
    if (Number.isFinite(h)) ground = h;
  }
  return { ground, alt: carto.height };
}

async function groundAt(lat, lon) {
  const carto = Cesium.Cartographic.fromDegrees(lon, lat);
  try {
    if (tileset) {
      const [c] = await scene.sampleHeightMostDetailed([carto]);
      if (Number.isFinite(c?.height)) return c.height;
    } else {
      const [c] = await Cesium.sampleTerrainMostDetailed(
        scene.terrainProvider,
        [carto],
      );
      if (Number.isFinite(c?.height)) return c.height;
    }
  } catch (error) {
    console.warn('[flight] ground height unavailable', error);
  }
  return 0;
}

function waitForTiles(ms = 8000) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      remove?.();
      resolve();
    };
    const timer = setTimeout(done, ms);
    const remove = tileset
      ? tileset.allTilesLoaded.addEventListener(done)
      : scene.globe.tileLoadProgressEvent.addEventListener(
          (n) => n === 0 && done(),
        );
  });
}

// ---------- aircraft ----------
async function loadPlane(key) {
  const spec = AIRCRAFT[key];
  const entry = catalog[spec.model] ?? {};
  if (plane?.model) scene.primitives.remove(plane.model);
  const model = await Cesium.Model.fromGltfAsync({
    url: `/models/fleet/${entry.file ?? `aircraft/${spec.model}.glb`}`,
    shadows: Cesium.ShadowMode.ENABLED,
  });
  scene.primitives.add(model);
  plane = {
    key,
    spec,
    model,
    clearance: entry.clearance ?? 2,
    length: entry.length ?? 30,
  };
}

function placeModel() {
  const { f, r, u, pos } = state;
  const rot = Cesium.Matrix3.fromColumnMajorArray([
    -f.x,
    -f.y,
    -f.z,
    r.x,
    r.y,
    r.z,
    u.x,
    u.y,
    u.z,
  ]);
  plane.model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(
    rot,
    toC3(pos),
    plane.model.modelMatrix,
  );
}

async function spawn(lat, lon, heading, air, mission = false) {
  if (aircraftKey === FOOT) return spawnFoot(lat, lon, heading, mission);
  mode = 'loading';
  $('menu').hidden = true;
  $('crash').hidden = true;
  $('loading').hidden = false;
  releaseCamera ??= inputFor(viewer).suspendCamera('flight');
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(lon, lat, (air ?? 0) + 1800),
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
  });
  await Promise.all([
    plane?.key === aircraftKey ? null : loadPlane(aircraftKey),
    waitForTiles(),
  ]);
  applyTime(lon);
  const g = await groundAt(lat, lon);
  ground = g;
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(
    Cesium.Cartesian3.fromDegrees(lon, lat, 0),
  );
  const east = Cesium.Matrix4.getColumn(enu, 0, new Cesium.Cartesian3());
  const north = Cesium.Matrix4.getColumn(enu, 1, new Cesium.Cartesian3());
  const h = Cesium.Math.toRadians(heading);
  const forward = v.add(v.mul(north, Math.cos(h)), v.mul(east, Math.sin(h)));
  const height = air != null ? Math.max(air, g + 600) : g + plane.clearance;
  const pos = Cesium.Cartesian3.fromDegrees(lon, lat, height);
  const spec = plane.spec;
  state = createState(
    { x: pos.x, y: pos.y, z: pos.z },
    forward,
    air != null
      ? { speed: spec.vmax * 0.62, throttle: 0.65 }
      : { onGround: true },
  );
  plane.model.show = true;
  placeModel();
  camPos = null;
  combat.clear();
  if (mission) await combat.start(state, aircraftKey);
  $('combatHud').hidden = !mission;
  $('fireBtn').hidden = !(mission && ARMAMENT[aircraftKey]?.gun);
  $('missileBtn').hidden = !mission;
  $('loading').hidden = true;
  $('hud').hidden = false;
  mode = 'fly';
}

// ---------- input ----------
const keys = new Set();
const touch = { stick: null, throttle: null, thrValue: null };
addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (mode === 'foot') return footKey(e);
  if (mode !== 'fly') return;
  if (e.code === 'KeyC') toggleView();
  if (e.code === 'Escape') openMenu();
  if (e.code === 'KeyM' || e.code === 'Enter') missileQueued = true;
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function input() {
  const k = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);
  // Stick convention: forward (W / up) lowers the nose.
  let pitch = k('KeyS', 'ArrowDown') - k('KeyW', 'ArrowUp');
  let roll = k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft');
  const yaw = k('KeyE') - k('KeyQ');
  let throttle =
    k('ShiftLeft', 'ShiftRight', 'KeyR') -
    k('ControlLeft', 'ControlRight', 'KeyF');
  if (touch.stick) {
    const dx = (touch.stick.x - touch.stick.ox) / 60;
    const dy = (touch.stick.y - touch.stick.oy) / 60;
    roll = Math.max(-1, Math.min(1, dx));
    pitch = Math.max(-1, Math.min(1, dy));
  }
  if (touch.thrValue != null && state) {
    state.throttle = touch.thrValue;
    throttle = 0;
  }
  return {
    pitch,
    roll,
    yaw,
    throttle,
    brake: keys.has('KeyB') || touch.brake === true,
  };
}

const canvas = scene.canvas;
canvas.addEventListener('pointerdown', (e) => {
  if (picking) return pickStart(e);
  if (mode === 'foot') return footPointerDown(e);
  if (mode !== 'fly' || e.pointerType === 'mouse') return;
  if (e.clientX < innerWidth * 0.6 && !touch.stick) {
    touch.stick = {
      id: e.pointerId,
      ox: e.clientX,
      oy: e.clientY,
      x: e.clientX,
      y: e.clientY,
    };
    $('stick').hidden = false;
    $('stick').style.transform =
      `translate(${e.clientX - 60}px, ${e.clientY - 60}px)`;
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (touch.stick?.id === e.pointerId) {
    touch.stick.x = e.clientX;
    touch.stick.y = e.clientY;
    const dx = Math.max(-50, Math.min(50, e.clientX - touch.stick.ox));
    const dy = Math.max(-50, Math.min(50, e.clientY - touch.stick.oy));
    $('knob').style.transform = `translate(${dx}px, ${dy}px)`;
  }
});
const release = (e) => {
  if (touch.stick?.id === e.pointerId) {
    touch.stick = null;
    $('stick').hidden = true;
    $('knob').style.transform = '';
  }
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

const thr = $('thr');
function setThrottleFrom(e) {
  const box = thr.getBoundingClientRect();
  touch.thrValue = Math.max(
    0,
    Math.min(1, 1 - (e.clientY - box.top) / box.height),
  );
}
thr.addEventListener('pointerdown', (e) => {
  thr.setPointerCapture(e.pointerId);
  setThrottleFrom(e);
});
thr.addEventListener('pointermove', (e) => {
  if (thr.hasPointerCapture(e.pointerId)) setThrottleFrom(e);
});
const brake = $('brake');
brake.addEventListener('pointerdown', () => (touch.brake = true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel'])
  brake.addEventListener(ev, () => (touch.brake = false));
$('camBtn').addEventListener('click', toggleView);
const fireBtn = $('fireBtn');
fireBtn.addEventListener('pointerdown', () => (touch.fire = true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel'])
  fireBtn.addEventListener(ev, () => (touch.fire = false));
$('missileBtn').addEventListener('click', () => (missileQueued = true));
$('menuBtn').addEventListener('click', openMenu);
setupInstall({
  button: /** @type {HTMLButtonElement} */ ($('install')),
  iosHint: $('iosHint'),
});
$('retry').addEventListener('click', () => lastSpawn && spawn(...lastSpawn));
$('crashMenu').addEventListener('click', openMenu);

function toggleView() {
  view = view === 'chase' ? 'cockpit' : 'chase';
  camPos = null;
}

// ---------- camera ----------
function updateCamera(dt) {
  const { pos, f, u } = state;
  const L = plane.length;
  let target;
  let dir;
  let up;
  if (view === 'cockpit') {
    target = v.add(
      v.add(pos, v.mul(f, L * 0.42)),
      v.mul(u, Math.max(1.2, L * 0.05)),
    );
    dir = f;
    up = u;
    camPos = target;
  } else {
    const back = Math.max(25, L * 1.9);
    target = v.add(v.sub(pos, v.mul(f, back)), v.mul(u, Math.max(6, L * 0.38)));
    camPos = camPos
      ? v.add(camPos, v.mul(v.sub(target, camPos), 1 - Math.exp(-dt * 7)))
      : target;
    dir = v.norm(v.sub(v.add(pos, v.mul(f, L)), camPos));
    up = v.norm(v.add(v.mul(u, 0.6), v.mul(upAt(pos), 0.4)));
  }
  camera.setView({
    destination: toC3(camPos),
    orientation: { direction: toC3(dir), up: toC3(up) },
  });
}

// ---------- HUD ----------
function headingOf(s) {
  const up = upAt(s.pos);
  const northPole = { x: 0, y: 0, z: 1 };
  const north = v.sub(northPole, v.mul(up, v.dot(northPole, up)));
  if (v.len(north) < 1e-4) return null;
  const n = v.norm(north);
  const e = v.cross(n, up);
  const deg = (Math.atan2(v.dot(s.f, e), v.dot(s.f, n)) * 180) / Math.PI;
  return (deg + 360) % 360;
}

let lastAlt = null;
function updateHud(dt) {
  const s = state;
  const carto = Cesium.Cartographic.fromCartesian(toC3(s.pos));
  const alt = carto.height;
  const vs = lastAlt == null ? 0 : (alt - lastAlt) / Math.max(dt, 1e-3);
  lastAlt = alt;
  const hdg = headingOf(s);
  const { pitch, bank } = attitude(s);
  $('spd').textContent = Math.round(s.speed * KT);
  $('alt').textContent = Math.round(alt * FT).toLocaleString('en');
  $('agl').textContent = Math.max(
    0,
    Math.round((alt - ground - plane.clearance) * FT),
  ).toLocaleString('en');
  $('hdg').textContent =
    hdg == null ? '—' : String(Math.round(hdg)).padStart(3, '0');
  $('vs').textContent = Math.round(vs * FT * 60).toLocaleString('en');
  $('thrFill').style.height = `${Math.round(s.throttle * 100)}%`;
  $('thrPct').textContent = `${Math.round(s.throttle * 100)}%`;
  const lat = Cesium.Math.toDegrees(carto.latitude);
  const lon = Cesium.Math.toDegrees(carto.longitude);
  $('pos').textContent =
    `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'شمال' : 'جنوب'} · ${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'شرق' : 'غرب'}`;
  $('horizon').style.transform =
    `rotate(${(-bank * 180) / Math.PI}deg) translateY(${((pitch * 180) / Math.PI) * 3}px)`;
  const warn = $('warn');
  const agl = alt - ground - plane.clearance;
  const msg = s.stalled
    ? 'انهيار السرعة! زِد السرعة وأنزل المقدمة'
    : s.onGround
      ? s.speed < 1
        ? 'على المدرج: زِد قوة المحرك للإقلاع'
        : s.speed >= plane.spec.vr
          ? 'السرعة كافية: ارفع المقدمة الآن'
          : 'تسارع على الأرض'
      : agl < 150 && vs < -8
        ? 'ارتفاع منخفض!'
        : '';
  warn.textContent = msg;
  warn.hidden = !msg;
  warn.classList.toggle('danger', s.stalled || (agl < 150 && vs < -8));
}

// ---------- loop ----------
scene.preRender.addEventListener(() => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  frame++;
  if (mode !== 'fly' || !state) audio.engine(null);
  if (mode === 'foot') return footFrame(dt);
  if (mode !== 'fly' || !state) return;
  audio.engine(
    aircraftKey === 'c172' ? 'prop' : 'jet',
    state.throttle,
    state.speed,
  );
  state = step(state, input(), plane.spec, dt, heights, plane.clearance);
  placeModel();
  updateCamera(dt);
  updateHud(dt);
  if (combat.active) {
    const r = combat.update(dt, state, {
      gun: keys.has('Space') || touch.fire === true,
      missile: missileQueued,
    });
    missileQueued = false;
    updateCombatHud(r);
    if (r.dead)
      return crash(
        'أُسقطت طائرتك',
        'تجنّب أن تبقى أمام المسيّرات طويلاً، وانعطف بحدّة.',
      );
    if (r.won) return finish(r.score);
  }
  if (state.crashed) crash();
});

function updateCombatHud(r) {
  $('hpFill').style.width = `${r.health}%`;
  $('score').textContent = r.score.toLocaleString('en');
  $('left').textContent = `${r.targets} منشآت · ${r.drones} مسيّرات`;
  $('ammo').textContent = r.missiles;
  const lockEl = $('lock');
  const at =
    r.lock && Cesium.SceneTransforms.worldToWindowCoordinates(scene, r.lock);
  lockEl.hidden = !at;
  if (at) lockEl.style.transform = `translate(${at.x - 22}px, ${at.y - 22}px)`;
}

function finish(score) {
  mode = 'crashed';
  combat.clear();
  $('hud').hidden = true;
  $('crashTitle').textContent = 'أنجزت المهمة!';
  $('crashText').textContent =
    `دمّرت كل الأهداف. نتيجتك: ${score.toLocaleString('en')} نقطة.`;
  $('crash').hidden = false;
}

function crash(
  title = 'تحطّمت الطائرة',
  text = 'اهبط بزاوية خفيفة، والأجنحة مستوية، وسرعة نزول بطيئة.',
) {
  mode = 'crashed';
  explodePlane();
  $('crashTitle').textContent = title;
  $('crashText').textContent = text;
  plane.model.show = false;
  $('hud').hidden = true;
  $('crash').hidden = false;
}

// ---------- menu ----------
let lastSpawn = null;
function openMenu() {
  mode = 'menu';
  $('hud').hidden = true;
  $('crash').hidden = true;
  $('menu').hidden = false;
  if (plane?.model) plane.model.show = false;
  combat.clear();
  leaveFoot();
  releaseCamera?.();
  releaseCamera = null;
}

function selectAircraft(key) {
  aircraftKey = key;
  for (const x of $('aircraft').children)
    x.setAttribute('aria-pressed', String(x.dataset.key === key));
}

function buildMenu() {
  const kinds = $('aircraft');
  kinds.replaceChildren(
    ...Object.entries(AIRCRAFT).map(([key, a]) => {
      const b = newButton();
      b.textContent = a.name;
      b.setAttribute('aria-pressed', String(key === aircraftKey));
      b.dataset.key = key;
      b.addEventListener('click', () => selectAircraft(key));
      return b;
    }),
  );
  const soldier = newButton();
  soldier.textContent = 'جندي على الأقدام';
  soldier.setAttribute('aria-pressed', 'false');
  soldier.dataset.key = FOOT;
  soldier.addEventListener('click', () => selectAircraft(FOOT));
  kinds.append(soldier);
  const tabs = $('regions');
  const list = $('places');
  const show = (i) => {
    for (const [j, t] of [...tabs.children].entries())
      t.setAttribute('aria-pressed', String(i === j));
    list.replaceChildren(
      ...REGIONS[i].places.map((p) => {
        const b = newButton();
        b.className = 'place';
        const name = document.createElement('b');
        name.textContent = p.name;
        const sub = document.createElement('span');
        sub.textContent = p.air
          ? `في الجو · ${p.air.toLocaleString('en')} م`
          : p.id;
        b.append(name, sub);
        b.addEventListener('click', () => {
          const mission = Boolean(REGIONS[i].combat);
          if (mission && aircraftKey !== FOOT && !ARMAMENT[aircraftKey])
            selectAircraft('t38');
          lastSpawn = [
            p.lat,
            p.lon,
            p.heading,
            p.air ?? (startAir ? 1500 : null),
            mission,
          ];
          spawn(...lastSpawn);
        });
        return b;
      }),
    );
  };
  tabs.replaceChildren(
    ...REGIONS.map((r, i) => {
      const b = newButton();
      b.textContent = r.region;
      b.addEventListener('click', () => show(i));
      return b;
    }),
  );
  show(0);
  const setAir = (air) => {
    startAir = air;
    $('onGround').setAttribute('aria-pressed', String(!air));
    $('inAir').setAttribute('aria-pressed', String(air));
  };
  $('onGround').addEventListener('click', () => setAir(false));
  $('inAir').addEventListener('click', () => setAir(true));
  $('pick').addEventListener('click', () => {
    picking = true;
    $('menu').hidden = true;
    $('pickHint').hidden = false;
  });
  $('pickCancel').addEventListener('click', () => {
    picking = false;
    $('pickHint').hidden = true;
    $('menu').hidden = false;
  });
}

function pickStart(e) {
  const box = canvas.getBoundingClientRect();
  const xy = new Cesium.Cartesian2(e.clientX - box.left, e.clientY - box.top);
  const hit =
    (tileset && scene.pickPositionSupported && scene.pickPosition(xy)) ||
    camera.pickEllipsoid(xy);
  if (!hit) return;
  picking = false;
  $('pickHint').hidden = true;
  const c = Cesium.Cartographic.fromCartesian(hit);
  const heading = (Cesium.Math.toDegrees(camera.heading) + 360) % 360;
  lastSpawn = [
    Cesium.Math.toDegrees(c.latitude),
    Cesium.Math.toDegrees(c.longitude),
    heading,
    Math.max(1500, c.height + 1200),
  ];
  spawn(...lastSpawn);
}

async function loadModel(name) {
  const entry = catalog[name] ?? {};
  const model = await Cesium.Model.fromGltfAsync({
    url: `/models/fleet/${entry.file ?? `aircraft/${name}.glb`}`,
  });
  scene.primitives.add(model);
  return model;
}

/** A burst of flame where the aircraft was. */
function explodePlane() {
  combatFx?.(state.pos);
}
let combatFx = null;

// ---------- start ----------
combat = createCombat(viewer, {
  groundAt,
  loadModel,
  onEvent: (kind, info) => {
    const away = (pos) => (pos && state ? v.len(v.sub(pos, state.pos)) : 0);
    if (kind === 'hurt') {
      flashOnce($('hud'), 'hurt');
      audio.hurt();
    }
    if (kind === 'gun') audio.shot('cannon');
    if (kind === 'enemyGun') audio.shot('rifle', away(info?.pos));
    if (kind === 'missile') audio.missile();
    if (kind === 'explosion') audio.explosion(away(info?.pos), info?.big);
    if (kind === 'kill') audio.hitMarker(true);
  },
});
combatFx = (pos) => combat.blast(pos);
foot = createFoot(viewer, {
  sampleGround,
  groundAt,
  blast: (pos, big) => combat.blast(pos, big),
  onEvent: (kind, info) => {
    if (kind === 'shot') {
      flashOnce($('flash'), 'on');
      audio.shot(info?.weapon);
    }
    if (kind === 'hurt') {
      flashOnce($('footHud'), 'hurt');
      audio.hurt();
    }
    if (kind === 'hit') {
      flashOnce($('hitMark'), 'on');
      audio.hitMarker(false);
    }
    if (kind === 'kill') {
      $('hitMark').classList.remove('on');
      flashOnce($('hitMark'), 'kill');
      audio.hitMarker(true);
    }
    if (kind === 'enemyShot') {
      audio.shot('rifle', info?.dist ?? 50);
      if (info?.near) audio.whiz();
    }
    if (kind === 'reload') audio.reload();
    if (kind === 'step') audio.step(info?.run);
    if (kind === 'throw') audio.grenadeThrow();
  },
});
// Combat's own explosion event already sounds grenades and houses.
buildMenu();
camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(45, 25, 14_000_000),
});
Promise.all([loadWorld(), loadCatalog()])
  .catch((error) => {
    console.error('[flight] world failed to load', error);
    $('source').textContent = 'تعذّر تحميل الخريطة. تحقق من اتصالك بالإنترنت.';
  })
  .finally(() => {
    $('start').disabled = false;
    $('start').textContent = 'اختر مكان الانطلاق';
  });
$('start').addEventListener('click', () =>
  $('placesBox').scrollIntoView({ behavior: 'smooth' }),
);
window.__flight = {
  get state() {
    return state;
  },
  get mode() {
    return mode;
  },
  get foot() {
    return foot;
  },
  footCtl,
  spawn,
};

// ---------- on foot ----------
function flashOnce(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

async function spawnFoot(lat, lon, heading, mission) {
  mode = 'loading';
  $('menu').hidden = true;
  $('crash').hidden = true;
  $('hud').hidden = true;
  $('loading').hidden = false;
  releaseCamera ??= inputFor(viewer).suspendCamera('flight');
  if (plane?.model) plane.model.show = false;
  combat.clear();
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(lon, lat, 1800),
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
  });
  await waitForTiles();
  await foot.start(lat, lon, heading, mission);
  applyTime(lon);
  for (const id of [
    'grenadeBtn',
    'footWeapon',
    'swapBtn',
    'reloadBtn',
    'zoomBtn',
    'shootBtn',
  ])
    $(id).hidden = !mission;
  $('scope').hidden = true;
  $('cross').hidden = false;
  $('loading').hidden = true;
  $('footHud').hidden = false;
  Object.assign(footCtl, {
    fire: false,
    jump: false,
    reload: false,
    swap: false,
    zoom: false,
    grenade: false,
  });
  mode = 'foot';
}

function leaveFoot() {
  foot?.stop();
  $('footHud').hidden = true;
  if (document.pointerLockElement) document.exitPointerLock();
}

function footKey(e) {
  if (e.code === 'Escape') return openMenu();
  if (e.code === 'KeyR') footCtl.reload = true;
  if (e.code === 'KeyQ') footCtl.swap = true;
  if (e.code === 'KeyZ') footCtl.zoom = true;
  if (e.code === 'KeyG') footCtl.grenade = true;
  const n = ['Digit1', 'Digit2', 'Digit3'].indexOf(e.code);
  if (n >= 0) footCtl.swap = ['pistol', 'rifle', 'sniper'][n];
  if (e.code === 'Space') {
    footCtl.jump = true;
    e.preventDefault();
  }
  if (e.code.startsWith('Arrow')) e.preventDefault();
}

const look = { id: null, x: 0, y: 0 };
function footPointerDown(e) {
  if (e.pointerType === 'mouse') {
    if (document.pointerLockElement !== canvas) {
      canvas.requestPointerLock?.();
      return;
    }
    if (e.button === 0) footCtl.fire = true;
    if (e.button === 2) footCtl.zoom = true;
    return;
  }
  if (e.clientX < innerWidth * 0.5 && !touch.stick) {
    touch.stick = {
      id: e.pointerId,
      ox: e.clientX,
      oy: e.clientY,
      x: e.clientX,
      y: e.clientY,
    };
    $('stick').hidden = false;
    $('stick').style.transform =
      `translate(${e.clientX - 60}px, ${e.clientY - 60}px)`;
  } else if (look.id == null) {
    Object.assign(look, { id: e.pointerId, x: e.clientX, y: e.clientY });
  }
}
canvas.addEventListener('pointermove', (e) => {
  if (mode !== 'foot') return;
  if (e.pointerType === 'mouse' && document.pointerLockElement === canvas) {
    footCtl.look.x += e.movementX * 0.0022;
    footCtl.look.y += e.movementY * 0.0022;
  } else if (look.id === e.pointerId) {
    footCtl.look.x += (e.clientX - look.x) * 0.006;
    footCtl.look.y += (e.clientY - look.y) * 0.006;
    look.x = e.clientX;
    look.y = e.clientY;
  }
});
const lookRelease = (e) => {
  if (look.id === e.pointerId) look.id = null;
  if (e.pointerType === 'mouse' && e.button === 0) footCtl.fire = false;
};
canvas.addEventListener('pointerup', lookRelease);
canvas.addEventListener('pointercancel', lookRelease);
canvas.addEventListener('contextmenu', (e) => {
  if (mode === 'foot') e.preventDefault();
});
const shootBtn = $('shootBtn');
shootBtn.addEventListener('pointerdown', () => (footCtl.fire = true));
for (const ev of ['pointerup', 'pointercancel', 'pointerleave'])
  shootBtn.addEventListener(ev, () => (footCtl.fire = false));
$('swapBtn').addEventListener('click', () => (footCtl.swap = true));
$('reloadBtn').addEventListener('click', () => (footCtl.reload = true));
$('zoomBtn').addEventListener('click', () => (footCtl.zoom = true));
$('jumpBtn').addEventListener('click', () => (footCtl.jump = true));
$('grenadeBtn').addEventListener('click', () => (footCtl.grenade = true));
$('footMenuBtn').addEventListener('click', openMenu);

function footFrame(dt) {
  const k = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);
  const move = { x: k('KeyD') - k('KeyA'), y: k('KeyS') - k('KeyW') };
  if (touch.stick) {
    move.x = Math.max(-1, Math.min(1, (touch.stick.x - touch.stick.ox) / 50));
    move.y = Math.max(-1, Math.min(1, (touch.stick.y - touch.stick.oy) / 50));
  }
  footCtl.look.x += (k('ArrowRight') - k('ArrowLeft')) * 1.8 * dt;
  footCtl.look.y += (k('ArrowDown') - k('ArrowUp')) * 1.2 * dt;
  const r = foot.update(dt, {
    move,
    run:
      k('ShiftLeft', 'ShiftRight') === 1 ||
      (Math.hypot(move.x, move.y) > 0.95 && !!touch.stick),
    jump: footCtl.jump,
    look: { ...footCtl.look },
    fire: footCtl.fire,
    reload: footCtl.reload,
    swap: footCtl.swap,
    zoom: footCtl.zoom,
    grenade: footCtl.grenade,
  });
  footCtl.look.x = footCtl.look.y = 0;
  footCtl.jump = footCtl.reload = footCtl.swap = footCtl.zoom = false;
  footCtl.grenade = false;

  $('footHpFill').style.width = `${r.health}%`;
  if (r.armed) {
    $('footInfo').textContent =
      `${r.enemies} جنود متبقّون · ${r.score.toLocaleString('en')} نقطة`;
    $('weaponName').textContent = r.weapon;
    $('mag').textContent = r.reloading ? 'تعبئة…' : `${r.mag} / ${r.reserve}`;
    $('zoomBtn').hidden = r.key !== 'sniper';
    $('nades').textContent = `قنابل: ${r.grenades} · بيوت قائمة: ${r.houses}`;
    $('grenadeBtn').disabled = r.grenades <= 0;
    $('scope').hidden = !r.zoomed;
    $('cross').hidden = r.zoomed;
  } else {
    $('footInfo').textContent =
      'تجوّل على الأقدام · الأسلحة في ميادين القتال فقط';
  }
  if (r.dead)
    return endFoot(
      'قُتلت',
      'تحرّك باستمرار، فالحركة تصعّب إصابتك، وابدأ بالأقرب.',
    );
  if (r.armed && r.won)
    return endFoot(
      'أنجزت المهمة!',
      `قضيت على كل الجنود. نتيجتك: ${r.score.toLocaleString('en')} نقطة.`,
    );
}

function endFoot(title, text) {
  mode = 'crashed';
  leaveFoot();
  $('crashTitle').textContent = title;
  $('crashText').textContent = text;
  $('crash').hidden = false;
}

// ---------- light, time of day and sound ----------
/** Real sunlight and shadows; the sun follows the clock. */
function setupLighting() {
  scene.globe.enableLighting = true;
  scene.fog.enabled = true;
  viewer.clock.shouldAnimate = true;
  viewer.clock.multiplier = 1;
  const phone = matchMedia('(pointer: coarse)').matches;
  viewer.shadows = !phone;
  if (!phone) {
    scene.shadowMap.softShadows = false;
    scene.shadowMap.maximumDistance = 1500;
    scene.shadowMap.darkness = 0.45;
  }
}

/** Set the clock so the sun stands where the chosen time of day puts it. */
function applyTime(lonDeg) {
  if (timeOfDay === 'now') {
    viewer.clock.currentTime = Cesium.JulianDate.now();
    return;
  }
  const localHour = { day: 11, dusk: 16.9, night: 23 }[timeOfDay];
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  const utc = (((localHour - lonDeg / 15) % 24) + 24) % 24;
  d.setTime(d.getTime() + utc * 3600_000);
  viewer.clock.currentTime = Cesium.JulianDate.fromDate(d);
}

for (const b of $('timeOfDay').querySelectorAll('button'))
  b.addEventListener('click', () => {
    timeOfDay = b.dataset.time;
    for (const x of $('timeOfDay').querySelectorAll('button'))
      x.setAttribute('aria-pressed', String(x === b));
  });

const soundLabel = () =>
  ($('soundBtn').textContent = audio.muted ? 'الصوت: مكتوم' : 'الصوت: يعمل');
soundLabel();
$('soundBtn').addEventListener('click', () => {
  audio.toggleMute();
  soundLabel();
});
// Browsers only start sound after a tap or key press.
for (const ev of ['pointerdown', 'keydown'])
  addEventListener(ev, () => audio.unlock(), { capture: true });
setupLighting();
