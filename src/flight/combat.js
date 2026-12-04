/**
 * @module flight/combat
 * @description Combat missions for flight mode: the player's cannon and
 * guided missiles, hostile drones that chase and fire back, and ground
 * targets the game itself builds on an empty range, which blow apart when
 * hit. Nothing here touches the map's real buildings.
 */
import * as Cesium from 'cesium';
import { AIRCRAFT, attitude, createState, step, upAt, v } from './physics.js';

/** What each aircraft carries; others fly unarmed. */
export const ARMAMENT = {
  t38: { missiles: 6, gun: true },
  mq9: { missiles: 4, gun: false },
};

const DRONE = {
  name: 'drone',
  model: 'mq9',
  vmax: 170,
  vr: 40,
  stall: 34,
  accel: 6,
  pitch: 0.8,
  roll: 1.5,
  yaw: 0.4,
};
const GUN = { rate: 12, speed: 1000, life: 2.2, spread: 0.004, damage: 6 };
const MISSILE = {
  speed: 650,
  accel: 180,
  turn: 1.6,
  life: 14,
  cone: 0.35,
  range: 9000,
};
const DRONE_GUN = { rate: 4, speed: 800, life: 2, spread: 0.02, damage: 5 };

const toC3 = (p) => new Cesium.Cartesian3(p.x, p.y, p.z);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const rand = (a, b) => a + Math.random() * (b - a);

/** A soft round sprite for flames and smoke, drawn once. */
function puffImage() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/** The east, north and up axes at a position. */
function enu(pos) {
  const up = upAt(pos);
  let east = v.cross({ x: 0, y: 0, z: 1 }, up);
  if (v.len(east) < 1e-6) east = { x: 1, y: 0, z: 0 };
  east = v.norm(east);
  return { east, north: v.cross(up, east), up };
}

/**
 * @param {object} viewer the flight page's Cesium viewer
 * @param {{groundAt: (lat: number, lon: number) => Promise<number>,
 *   loadModel: (name: string) => Promise<object>,
 *   onEvent?: (kind: string, info?: object) => void}} ports
 */
export function createCombat(
  viewer,
  { groundAt, loadModel, onEvent = () => {} },
) {
  const { scene } = viewer;
  const points = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const sprite = puffImage();
  let bullets = [];
  let missiles = [];
  let smoke = [];
  let drones = [];
  let targets = [];
  let effects = [];
  let debris = [];
  let gunCooldown = 0;
  let score = 0;
  let health = 100;
  let missilesLeft = 0;
  let armed = null;
  let floor = 0;
  let lock = null;
  let active = false;

  function addPoint(pos, color, size) {
    return points.add({ position: toC3(pos), color, pixelSize: size });
  }

  function explosion(pos, big) {
    const frame = Cesium.Transforms.eastNorthUpToFixedFrame(toC3(pos));
    const fire = scene.primitives.add(
      new Cesium.ParticleSystem({
        image: sprite,
        modelMatrix: frame,
        startColor: Cesium.Color.fromCssColorString('#ffd27a').withAlpha(0.95),
        endColor: Cesium.Color.fromCssColorString('#3a2a22').withAlpha(0),
        startScale: big ? 3 : 1.5,
        endScale: big ? 9 : 4,
        minimumParticleLife: 0.6,
        maximumParticleLife: big ? 2.4 : 1.2,
        minimumSpeed: big ? 15 : 8,
        maximumSpeed: big ? 45 : 20,
        imageSize: new Cesium.Cartesian2(big ? 26 : 14, big ? 26 : 14),
        emissionRate: 0,
        bursts: [
          new Cesium.ParticleBurst({
            time: 0,
            minimum: big ? 140 : 50,
            maximum: big ? 180 : 70,
          }),
        ],
        lifetime: 3,
        loop: false,
        emitter: new Cesium.SphereEmitter(big ? 12 : 4),
      }),
    );
    effects.push({ primitive: fire, t: 4 });
    onEvent('explosion', { big, pos });
  }

  // ---------- ground targets ----------
  async function buildTargets(center, heading) {
    const { east, north } = enu(center);
    const h0 = heading;
    const sites = [];
    for (let i = 0; i < 6; i++) {
      const a = h0 + rand(-0.9, 0.9);
      const d = rand(3500, 8000);
      const dir = v.add(v.mul(north, Math.cos(a)), v.mul(east, Math.sin(a)));
      const flat = v.add(center, v.mul(dir, d));
      const c = Cesium.Cartographic.fromCartesian(toC3(flat));
      sites.push({
        lat: Cesium.Math.toDegrees(c.latitude),
        lon: Cesium.Math.toDegrees(c.longitude),
        rot: rand(0, Math.PI),
      });
    }
    const heights = await Promise.all(sites.map((s) => groundAt(s.lat, s.lon)));
    floor = Math.min(...heights);
    targets = sites.map((s, i) => buildSite(s, heights[i]));
  }

  function buildSite({ lat, lon, rot }, height) {
    const base = Cesium.Cartesian3.fromDegrees(lon, lat, height);
    const pos = { x: base.x, y: base.y, z: base.z };
    const { east, north, up } = enu(pos);
    const parts = [];
    const blocks = [
      [0, 0, 40, 26, 14, '#8a8f7a'],
      [34, 10, 18, 18, 10, '#7b7f6b'],
      [-30, -12, 22, 14, 8, '#6d725f'],
      [8, -26, 8, 8, 26, '#5e6352'],
    ];
    for (const [dx, dy, w, l, h, col] of blocks) {
      const x = dx * Math.cos(rot) - dy * Math.sin(rot);
      const y = dx * Math.sin(rot) + dy * Math.cos(rot);
      const at = v.add(
        v.add(v.add(pos, v.mul(east, x)), v.mul(north, y)),
        v.mul(up, h / 2),
      );
      const entity = viewer.entities.add({
        position: toC3(at),
        orientation: Cesium.Transforms.headingPitchRollQuaternion(
          toC3(at),
          new Cesium.HeadingPitchRoll(-rot, 0, 0),
        ),
        box: {
          dimensions: new Cesium.Cartesian3(w, l, h),
          material: Cesium.Color.fromCssColorString(col),
          outline: true,
          outlineColor: Cesium.Color.BLACK.withAlpha(0.4),
        },
      });
      parts.push({ entity, at, size: [w, l, h], col });
    }
    const marker = viewer.entities.add({
      position: toC3(v.add(pos, v.mul(up, 60))),
      point: {
        pixelSize: 9,
        color: Cesium.Color.fromCssColorString('#ff4d3d'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    return {
      pos: v.add(pos, v.mul(up, 8)),
      parts,
      marker,
      hp: 100,
      alive: true,
      kind: 'site',
    };
  }

  function destroySite(t) {
    t.alive = false;
    viewer.entities.remove(t.marker);
    const up = upAt(t.pos);
    for (const p of t.parts) {
      viewer.entities.remove(p.entity);
      for (let i = 0; i < 4; i++) {
        const piece = {
          pos: p.at,
          vel: v.add(v.mul(up, rand(15, 45)), {
            x: rand(-20, 20),
            y: rand(-20, 20),
            z: rand(-20, 20),
          }),
          t: rand(2.5, 4),
        };
        const size = p.size.map((s) => Math.max(2, s / rand(2.5, 4)));
        piece.entity = viewer.entities.add({
          position: new Cesium.CallbackPositionProperty(
            () => toC3(piece.pos),
            false,
          ),
          box: {
            dimensions: new Cesium.Cartesian3(...size),
            material: Cesium.Color.fromCssColorString(p.col).darken(
              0.3,
              new Cesium.Color(),
            ),
          },
        });
        debris.push(piece);
      }
    }
    // What is left: a scorched slab where the site stood.
    viewer.entities.add({
      position: toC3(t.pos),
      ellipse: {
        semiMajorAxis: 55,
        semiMinorAxis: 45,
        height: Cesium.Cartographic.fromCartesian(toC3(t.pos)).height - 7,
        material: Cesium.Color.fromCssColorString('#1d1a17').withAlpha(0.85),
      },
    });
    explosion(t.pos, true);
    score += 250;
    onEvent('kill', { kind: 'site' });
  }

  // ---------- drones ----------
  async function spawnDrones(player) {
    const { f, u, pos } = player;
    const r = v.cross(f, u);
    drones = [];
    for (let i = 0; i < 4; i++) {
      const at = v.add(
        v.add(
          v.add(pos, v.mul(f, rand(3500, 6000))),
          v.mul(r, rand(-2500, 2500)),
        ),
        v.mul(u, rand(-150, 350)),
      );
      const toward = v.norm(v.sub(pos, at));
      const model = await loadModel(DRONE.model);
      model.color = Cesium.Color.fromCssColorString('#ff6a5a');
      model.colorBlendMode = Cesium.ColorBlendMode.MIX;
      model.colorBlendAmount = 0.45;
      drones.push({
        state: createState(at, toward, { speed: 140, throttle: 1 }),
        model,
        hp: 30,
        alive: true,
        cool: rand(1, 3),
        kind: 'drone',
      });
    }
  }

  function placeModel(model, s) {
    const { f, r, u, pos } = s;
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
    model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(
      rot,
      toC3(pos),
      model.modelMatrix,
    );
  }

  const heightOf = (p) =>
    Cesium.Cartographic.fromCartesian(toC3(p))?.height ?? 0;

  function droneAI(d, player, dt) {
    const s = d.state;
    const lead = v.add(player.pos, v.mul(player.f, player.speed * 0.6));
    const to = v.sub(lead, s.pos);
    const dist = v.len(to);
    const dir = v.norm(to);
    const x = v.dot(dir, s.r);
    const y = v.dot(dir, s.u);
    const z = v.dot(dir, s.f);
    const { bank } = attitude(s);
    let input = {
      pitch: clamp(y * 4, -1, 1),
      roll: clamp(x * 3 - bank * 0.5, -1, 1),
      yaw: clamp(x * 2, -1, 1),
      throttle: 1,
    };
    if (heightOf(s.pos) < floor + 250)
      input = { pitch: 1, roll: clamp(-bank * 2, -1, 1), yaw: 0, throttle: 1 };
    d.state = step(
      s,
      input,
      DRONE,
      dt,
      (p) => ({ ground: floor, alt: heightOf(p) }),
      1.6,
    );
    if (d.state.crashed) {
      killDrone(d, false);
      return;
    }
    placeModel(d.model, d.state);
    d.cool -= dt;
    if (d.cool <= 0 && z > 0.97 && dist < 1600) {
      d.cool = 1 / DRONE_GUN.rate;
      fireBullet(d.state, DRONE_GUN, 'enemy');
      onEvent('enemyGun', { pos: d.state.pos });
    }
  }

  function killDrone(d, byPlayer = true) {
    d.alive = false;
    explosion(d.state.pos, false);
    scene.primitives.remove(d.model);
    if (byPlayer) {
      score += 150;
      onEvent('kill', { kind: 'drone' });
    }
  }

  // ---------- weapons ----------
  function fireBullet(s, gun, owner) {
    const spread = () => rand(-gun.spread, gun.spread);
    const dir = v.norm(
      v.add(s.f, v.add(v.mul(s.r, spread()), v.mul(s.u, spread()))),
    );
    const pos = v.add(s.pos, v.mul(s.f, 12));
    const vel = v.add(v.mul(dir, gun.speed), v.mul(s.f, s.speed));
    const color =
      owner === 'player'
        ? Cesium.Color.fromCssColorString('#ffe27a')
        : Cesium.Color.fromCssColorString('#ff5a4a');
    bullets.push({
      pos,
      vel,
      t: gun.life,
      owner,
      damage: gun.damage,
      point: addPoint(pos, color, 4),
    });
  }

  function candidates() {
    return [
      ...drones
        .filter((d) => d.alive)
        .map((d) => ({ obj: d, pos: d.state.pos })),
      ...targets.filter((t) => t.alive).map((t) => ({ obj: t, pos: t.pos })),
    ];
  }

  function findLock(player) {
    let best = null;
    let bestCos = Math.cos(MISSILE.cone);
    for (const c of candidates()) {
      const to = v.sub(c.pos, player.pos);
      const d = v.len(to);
      if (d > MISSILE.range) continue;
      const cos = v.dot(v.norm(to), player.f);
      if (cos > bestCos) {
        bestCos = cos;
        best = c.obj;
      }
    }
    return best;
  }

  function fireMissile(player) {
    if (missilesLeft <= 0) return;
    missilesLeft--;
    const pos = v.add(
      v.sub(player.pos, v.mul(player.u, 2)),
      v.mul(player.f, 6),
    );
    missiles.push({
      pos,
      dir: player.f,
      speed: player.speed + 40,
      t: MISSILE.life,
      target: lock,
      puff: 0,
      point: addPoint(pos, Cesium.Color.WHITE, 7),
    });
    onEvent('missile');
  }

  const posOf = (obj) => (obj.kind === 'drone' ? obj.state.pos : obj.pos);

  function hit(obj, damage) {
    obj.hp -= damage;
    if (obj.hp > 0 || !obj.alive) return;
    if (obj.kind === 'drone') killDrone(obj);
    else destroySite(obj);
  }

  // ---------- public ----------
  return {
    /** Start a mission around the player's state; `key` is the aircraft. */
    async start(player, key) {
      this.clear();
      armed = ARMAMENT[key] ?? null;
      missilesLeft = armed?.missiles ?? 0;
      health = 100;
      score = 0;
      active = true;
      const { east, north } = enu(player.pos);
      const heading = Math.atan2(v.dot(player.f, east), v.dot(player.f, north));
      await Promise.all([
        buildTargets(player.pos, heading),
        spawnDrones(player),
      ]);
    },

    get active() {
      return active;
    },

    /** Advance one frame. `controls`: {gun, missile} pressed this frame. */
    update(dt, player, controls) {
      if (!active) return null;
      lock = armed?.missiles ? findLock(player) : null;
      gunCooldown -= dt;
      if (armed?.gun && controls.gun && gunCooldown <= 0) {
        gunCooldown = 1 / GUN.rate;
        fireBullet(player, GUN, 'player');
        onEvent('gun');
      }
      if (controls.missile) fireMissile(player);
      for (const d of drones) if (d.alive) droneAI(d, player, dt);

      bullets = bullets.filter((b) => {
        b.t -= dt;
        b.pos = v.add(b.pos, v.mul(b.vel, dt));
        b.point.position = toC3(b.pos);
        let done = b.t <= 0;
        if (!done && b.owner === 'player') {
          for (const c of candidates()) {
            if (
              v.len(v.sub(c.pos, b.pos)) < (c.obj.kind === 'drone' ? 14 : 30)
            ) {
              hit(c.obj, b.damage);
              done = true;
              break;
            }
          }
        } else if (!done && v.len(v.sub(player.pos, b.pos)) < 14) {
          health -= b.damage;
          onEvent('hurt');
          done = true;
        }
        if (done) points.remove(b.point);
        return !done;
      });

      missiles = missiles.filter((m) => {
        m.t -= dt;
        m.speed = Math.min(
          MISSILE.speed + player.speed,
          m.speed + MISSILE.accel * dt,
        );
        if (m.target?.alive) {
          const want = v.norm(v.sub(posOf(m.target), m.pos));
          const angle = Math.acos(clamp(v.dot(want, m.dir), -1, 1));
          const turn = Math.min(angle, MISSILE.turn * dt);
          if (angle > 1e-4) {
            const axis = v.norm(v.cross(m.dir, want));
            m.dir = v.norm(v.rot(m.dir, axis, turn));
          }
        }
        m.pos = v.add(m.pos, v.mul(m.dir, m.speed * dt));
        m.point.position = toC3(m.pos);
        m.puff -= dt;
        if (m.puff <= 0) {
          m.puff = 0.04;
          smoke.push({
            point: addPoint(m.pos, Cesium.Color.LIGHTGRAY.withAlpha(0.7), 9),
            t: 1.6,
          });
        }
        let done = m.t <= 0 || heightOf(m.pos) < floor - 5;
        if (!done) {
          for (const c of candidates()) {
            if (
              v.len(v.sub(c.pos, m.pos)) < (c.obj.kind === 'drone' ? 30 : 50)
            ) {
              hit(c.obj, 200);
              done = true;
              break;
            }
          }
        }
        if (done) {
          if (m.t > 0) explosion(m.pos, false);
          points.remove(m.point);
        }
        return !done;
      });

      smoke = smoke.filter((s) => {
        s.t -= dt;
        if (s.t <= 0) {
          points.remove(s.point);
          return false;
        }
        s.point.color = Cesium.Color.LIGHTGRAY.withAlpha(0.7 * (s.t / 1.6));
        s.point.pixelSize = 9 + (1.6 - s.t) * 10;
        return true;
      });

      debris = debris.filter((p) => {
        p.t -= dt;
        const up = upAt(p.pos);
        p.vel = v.add(p.vel, v.mul(up, -9.81 * dt));
        p.pos = v.add(p.pos, v.mul(p.vel, dt));
        if (p.t <= 0) viewer.entities.remove(p.entity);
        return p.t > 0;
      });

      effects = effects.filter((e) => {
        e.t -= dt;
        if (e.t <= 0) scene.primitives.remove(e.primitive);
        return e.t > 0;
      });

      const left = targets.filter((t) => t.alive).length;
      const dronesLeft = drones.filter((d) => d.alive).length;
      return {
        health: Math.max(0, health),
        score,
        missiles: missilesLeft,
        gun: Boolean(armed?.gun),
        armed: Boolean(armed),
        targets: left,
        drones: dronesLeft,
        lock: lock ? toC3(posOf(lock)) : null,
        dead: health <= 0,
        won: left === 0 && dronesLeft === 0,
      };
    },

    /** An explosion at an ECEF position: the player's crash, grenades, houses. */
    blast(pos, big = true) {
      explosion(pos, big);
    },

    /** Remove everything the mission built. */
    clear() {
      active = false;
      for (const d of drones) if (d.alive) scene.primitives.remove(d.model);
      for (const t of targets) {
        for (const p of t.parts) viewer.entities.remove(p.entity);
        viewer.entities.remove(t.marker);
      }
      for (const p of debris) viewer.entities.remove(p.entity);
      for (const e of effects) scene.primitives.remove(e.primitive);
      viewer.entities.removeAll();
      points.removeAll();
      bullets = [];
      missiles = [];
      smoke = [];
      drones = [];
      targets = [];
      effects = [];
      debris = [];
      lock = null;
    },
  };
}

export { AIRCRAFT };
