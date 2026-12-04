/**
 * @module flight/foot
 * @description On-foot mode: a first-person soldier who walks on the real
 * ground, cannot walk through walls taller than a step, and jumps. On the
 * empty combat ranges he carries a pistol, a rifle, a sniper rifle and
 * grenades, and fights enemy soldiers who hold a village the game builds
 * there: they hide behind the houses, lean out to shoot, and only shoot when
 * they can see him. Grenades can bring the village's houses down. In cities
 * he walks unarmed.
 */

import * as Cesium from 'cesium';
import { upAt, v } from './physics.js';
import {
  WEAPONS,
  ORDER,
  createArsenal,
  tick,
  reload,
  nextWeapon,
  hitscan,
} from './weapons.js';
import { inside, firstWall, toLocal } from './geometry.js';
import { createVillage } from './village.js';

const R = 6_371_000;
const EYE = 1.65;
const STEP = 0.9;
const WALK = 4;
const RUN = 7.5;
const GRAVITY = 9.8;
const ENEMY_GUN = { range: 170, damage: 6 };
const GRENADES = 4;
const GRENADE = { speed: 21, fuse: 2.2, radius: 9, damage: 130, house: 55 };

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const rand = (a, b) => a + Math.random() * (b - a);
const toC3 = (p) => new Cesium.Cartesian3(p.x, p.y, p.z);
const fromC3 = (c) => ({ x: c.x, y: c.y, z: c.z });
const ecef = (lon, lat, h) =>
  fromC3(Cesium.Cartesian3.fromRadians(lon, lat, h));

/**
 * @param {Cesium.Viewer} viewer
 * @param {{sampleGround: (carto: Cesium.Cartographic, exclude?: any[]) => number | undefined,
 *   groundAt: (lat: number, lon: number) => Promise<number>,
 *   blast?: (pos: {x:number,y:number,z:number}, big: boolean) => void,
 *   onEvent?: (kind: string, info?: object) => void}} deps
 */
export function createFoot(
  viewer,
  { sampleGround, groundAt, blast = () => {}, onEvent = () => {} },
) {
  const { scene, camera } = viewer;
  const tracers = scene.primitives.add(new Cesium.PolylineCollection());
  const puffs = scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const village = createVillage(viewer, { groundAt });
  /** @type {{line: any, t: number}[]} */
  let lines = [];
  /** @type {{p: any, t: number, life: number, color: Cesium.Color}[]} */
  let dust = [];
  /** @type {any[]} */
  let soldiers = [];
  /** @type {any[]} */
  let grenades = [];
  let me = null;
  let arsenal = null;
  let armed = false;
  let score = 0;
  let zoomed = false;
  let baseFov = null;
  let frame = 0;
  let shake = 0;
  let walked = 0;

  const houses = () => village.houses;
  const exclude = () => [
    ...soldiers.flatMap((s) => s.parts),
    ...village.parts,
    ...grenades.map((g) => g.entity),
  ];

  function ground(lon, lat, fallback) {
    const h = sampleGround(new Cesium.Cartographic(lon, lat), exclude());
    return Number.isFinite(h) ? h : fallback;
  }

  /** Move a (lon, lat) point by east/north metres. */
  function offset(lon, lat, east, north) {
    const c = Math.max(1e-3, Math.cos(lat));
    return [lon + east / (R * c), clamp(lat + north / R, -1.5707, 1.5707)];
  }

  /** East/north metres from point a to point b. */
  function delta(a, b) {
    return [(b.lon - a.lon) * R * Math.cos(a.lat), (b.lat - a.lat) * R];
  }

  /** True when standing at (lon, lat, h) would put a body inside a house. */
  function blocked(lon, lat, h) {
    const p = ecef(lon, lat, h + 0.6);
    return houses().some((b) => !b.down && inside(b, p, 0.35));
  }

  function tracer(from, to, color) {
    const line = tracers.add({
      positions: [toC3(from), toC3(to)],
      width: 2,
      material: Cesium.Material.fromType('Color', { color }),
    });
    lines.push({ line, t: 0.07 });
  }

  function puff(pos, color = '#c9b48a', size = 9) {
    const c = Cesium.Color.fromCssColorString(color);
    dust.push({
      p: puffs.add({ position: toC3(pos), color: c, pixelSize: size }),
      t: 0.5,
      life: 0.5,
      color: c,
    });
  }

  function makeSoldier(lon, lat, h, heading, cover) {
    const s = {
      lon,
      lat,
      h,
      heading,
      hp: 100,
      fighting: false,
      cool: rand(1, 2),
      cover,
      peek: false,
      phase: rand(0.5, 2),
      strafe: Math.random() < 0.5 ? -1 : 1,
    };
    const at = (lift) =>
      new Cesium.CallbackPositionProperty(
        () => Cesium.Cartesian3.fromRadians(s.lon, s.lat, s.h + lift),
        false,
      );
    const orient = new Cesium.CallbackProperty(
      () =>
        Cesium.Transforms.headingPitchRollQuaternion(
          Cesium.Cartesian3.fromRadians(s.lon, s.lat, s.h),
          new Cesium.HeadingPitchRoll(s.heading, 0, 0),
        ),
      false,
    );
    const box = (lift, dims, color) =>
      viewer.entities.add({
        position: at(lift),
        orientation: orient,
        box: {
          dimensions: new Cesium.Cartesian3(...dims),
          material: Cesium.Color.fromCssColorString(color),
          shadows: Cesium.ShadowMode.ENABLED,
        },
      });
    s.parts = [
      box(0.42, [0.36, 0.24, 0.84], '#3b4430'),
      box(1.15, [0.5, 0.3, 0.62], '#4b5a3a'),
      box(1.2, [0.42, 0.34, 0.4], '#2f3826'),
      viewer.entities.add({
        position: at(1.62),
        ellipsoid: {
          radii: new Cesium.Cartesian3(0.14, 0.14, 0.16),
          material: Cesium.Color.fromCssColorString('#b08a6a'),
        },
      }),
      box(1.74, [0.32, 0.32, 0.1], '#3a4530'),
      box(1.15, [0.07, 0.8, 0.08], '#111111'),
      viewer.entities.add({
        position: at(2.3),
        point: {
          pixelSize: 6,
          color: Cesium.Color.RED,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1,
        },
      }),
    ];
    return s;
  }

  function aim(s) {
    const base = ecef(s.lon, s.lat, s.h);
    const up = upAt(base);
    return {
      body: v.add(base, v.mul(up, 1.05)),
      head: v.add(base, v.mul(up, 1.62)),
      hp: s.hp,
      s,
    };
  }

  function killSoldier(s, head) {
    s.hp = 0;
    for (const p of s.parts) p.show = false;
    score += head ? 150 : 100;
    me.health = Math.min(100, me.health + 15);
    onEvent('kill', { head });
  }

  function clearAll() {
    for (const s of soldiers)
      for (const p of s.parts) viewer.entities.remove(p);
    soldiers = [];
    for (const g of grenades) viewer.entities.remove(g.entity);
    grenades = [];
    village.clear();
    for (const l of lines) tracers.remove(l.line);
    lines = [];
    puffs.removeAll();
    dust = [];
  }

  function setZoom(on) {
    const f = camera.frustum;
    if (!(f instanceof Cesium.PerspectiveFrustum)) return;
    baseFov ??= f.fov;
    zoomed = on && WEAPONS[arsenal?.current]?.zoom > 1;
    f.fov = zoomed ? baseFov / WEAPONS[arsenal.current].zoom : baseFov;
  }

  function throwGrenade() {
    if (!me.grenades) return;
    me.grenades--;
    const eye = fromC3(camera.positionWC);
    const d = fromC3(camera.directionWC);
    const up = upAt(eye);
    const g = {
      pos: v.add(eye, v.mul(d, 0.6)),
      vel: v.add(v.mul(d, GRENADE.speed), v.mul(up, 3.5)),
      fuse: GRENADE.fuse,
      resting: false,
    };
    g.entity = viewer.entities.add({
      position: new Cesium.CallbackPositionProperty(() => toC3(g.pos), false),
      ellipsoid: {
        radii: new Cesium.Cartesian3(0.09, 0.09, 0.11),
        material: Cesium.Color.fromCssColorString('#3c4a2e'),
      },
    });
    grenades.push(g);
    onEvent('throw');
  }

  /** Distance from a point to the outside of a house (0 when inside). */
  function distToHouse(b, p) {
    const l = toLocal(b, p);
    const dx = Math.max(0, Math.abs(l.x) - b.w / 2);
    const dy = Math.max(0, Math.abs(l.y) - b.d / 2);
    const dz = Math.max(0, l.z - b.h, -l.z);
    return Math.hypot(dx, dy, dz);
  }

  function explode(g) {
    viewer.entities.remove(g.entity);
    blast(g.pos, false);
    const eye = fromC3(camera.positionWC);
    onEvent('blast', { dist: v.len(v.sub(g.pos, eye)), big: false });
    shake = Math.max(shake, clamp(1 - v.len(v.sub(g.pos, eye)) / 40, 0, 1));
    for (const s of soldiers) {
      if (s.hp <= 0) continue;
      const d = v.len(v.sub(aim(s).body, g.pos));
      if (d < 25) s.fighting = true;
      if (d < GRENADE.radius) {
        s.hp -= GRENADE.damage * (1 - d / GRENADE.radius);
        if (s.hp <= 0) killSoldier(s, false);
      }
    }
    const myDist = v.len(v.sub(eye, g.pos));
    if (myDist < GRENADE.radius - 1) {
      me.health -= 90 * (1 - myDist / (GRENADE.radius - 1));
      onEvent('hurt');
    }
    for (const b of houses()) {
      if (b.down || distToHouse(b, g.pos) > 4.5) continue;
      if (village.damage(b, GRENADE.house)) {
        const centre = v.add(b.base, v.mul(b.up, b.h / 2));
        blast(centre, true);
        score += 300;
        onEvent('blast', { dist: v.len(v.sub(centre, eye)), big: true });
        onEvent('collapse');
        shake = 1;
      }
    }
  }

  function updateGrenades(dt) {
    grenades = grenades.filter((g) => {
      g.fuse -= dt;
      if (!g.resting) {
        const up = upAt(g.pos);
        const next = v.add(g.pos, v.mul(g.vel, dt));
        const c = Cesium.Cartographic.fromCartesian(toC3(next));
        const gh = c ? ground(c.longitude, c.latitude, me.h) : -1e9;
        const inHouse = houses().some((b) => !b.down && inside(b, next));
        if (inHouse) {
          g.vel = v.mul(g.vel, -0.08);
        } else if (c && c.height <= gh + 0.1) {
          g.pos = ecef(c.longitude, c.latitude, gh + 0.1);
          g.resting = v.len(g.vel) < 3;
          g.vel = v.mul(v.sub(g.vel, v.mul(up, 2 * v.dot(g.vel, up))), 0.35);
        } else {
          g.pos = next;
          g.vel = v.sub(g.vel, v.mul(up, GRAVITY * dt));
        }
      }
      if (g.fuse > 0) return true;
      explode(g);
      return false;
    });
  }

  function soldierAI(s, i, dt, myBody) {
    const [de, dn] = delta(s, me);
    const dist = Math.hypot(de, dn);
    if (dist < 160) s.fighting = true;
    if (!s.fighting) return;
    s.heading = Math.atan2(de, dn);
    const ux = de / (dist || 1);
    const uy = dn / (dist || 1);
    let mx = 0;
    let my = 0;
    if (s.cover && !s.cover.house.down) {
      // Hide behind the house, then lean out sideways to shoot.
      s.phase -= dt;
      if (s.phase <= 0) {
        s.peek = !s.peek;
        s.phase = s.peek ? rand(1.2, 2.4) : rand(1.2, 3);
        if (s.peek) s.strafe = Math.random() < 0.5 ? -1 : 1;
      }
      const side = Math.max(s.cover.house.w, s.cover.house.d) / 2 + 1.4;
      const [tl, tt] = s.peek
        ? offset(
            s.cover.lon,
            s.cover.lat,
            -uy * side * s.strafe,
            ux * side * s.strafe,
          )
        : [s.cover.lon, s.cover.lat];
      const [te, tn] = delta(s, { lon: tl, lat: tt });
      const td = Math.hypot(te, tn);
      if (td > 0.4) [mx, my] = [(te / td) * 2.8, (tn / td) * 2.8];
    } else if (dist > 50) [mx, my] = [ux * 3.2, uy * 3.2];
    else if (dist < 16) [mx, my] = [-ux * 2.5, -uy * 2.5];
    else {
      if (Math.random() < dt * 0.4) s.strafe *= -1;
      [mx, my] = [-uy * 1.6 * s.strafe, ux * 1.6 * s.strafe];
    }
    if (mx || my) {
      const [lon, lat] = offset(s.lon, s.lat, mx * dt, my * dt);
      if (!blocked(lon, lat, s.h)) {
        s.lon = lon;
        s.lat = lat;
        if ((frame + i) % 12 === 0) {
          const sg = ground(lon, lat, s.h);
          if (sg - s.h <= STEP) s.h = sg;
        }
      } else s.strafe *= -1;
    }
    s.cool -= dt;
    if (s.cool > 0 || dist > ENEMY_GUN.range) return;
    const from = aim(s).head;
    const toMe = v.sub(myBody, from);
    const len = v.len(toMe);
    if (firstWall(houses(), from, v.mul(toMe, 1 / len), len - 0.5) != null) {
      s.cool = rand(0.2, 0.4); // no line of sight yet
      return;
    }
    s.cool = rand(0.7, 1.3);
    const chance = clamp(0.45 - dist / 260, 0.05, 0.45) * (me.moving ? 0.6 : 1);
    const missBy = Math.random() < chance ? 0 : rand(1, 3);
    const to = v.add(myBody, {
      x: rand(-missBy, missBy),
      y: rand(-missBy, missBy),
      z: rand(-missBy, missBy),
    });
    tracer(from, to, Cesium.Color.fromCssColorString('#ff7a5c'));
    onEvent('enemyShot', { dist, near: missBy > 0 && missBy < 2 });
    if (!missBy) {
      me.health -= ENEMY_GUN.damage;
      shake = Math.max(shake, 0.35);
      onEvent('hurt');
    }
  }

  return {
    get active() {
      return Boolean(me);
    },

    /** Put the soldier on the ground; with `mission`, arm him and build the village. */
    async start(latDeg, lonDeg, headingDeg, mission) {
      this.stop();
      const lat = Cesium.Math.toRadians(latDeg);
      const lon = Cesium.Math.toRadians(lonDeg);
      const yaw = Cesium.Math.toRadians(headingDeg);
      const g = await groundAt(latDeg, lonDeg);
      me = {
        lon,
        lat,
        h: g,
        vz: 0,
        yaw,
        pitch: 0,
        health: 100,
        moving: false,
        grenades: GRENADES,
      };
      armed = Boolean(mission);
      arsenal = armed ? createArsenal() : null;
      score = 0;
      shake = 0;
      if (!mission) return;
      // Right/ahead metres from the start, in radians.
      const toLonLat = (x, y) =>
        offset(
          lon,
          lat,
          Math.sin(yaw) * y + Math.cos(yaw) * x,
          Math.cos(yaw) * y - Math.sin(yaw) * x,
        );
      const spots = await village.build(toLonLat, yaw);
      const hs = await Promise.all(
        spots.map(({ x, y }) => {
          const [lo, la] = toLonLat(x, y);
          return groundAt(Cesium.Math.toDegrees(la), Cesium.Math.toDegrees(lo));
        }),
      );
      soldiers = spots.map(({ x, y, house }, i) => {
        const [lo, la] = toLonLat(x, y);
        return makeSoldier(lo, la, hs[i], yaw + Math.PI, {
          lon: lo,
          lat: la,
          house,
        });
      });
    },

    /**
     * One frame.
     * @param {number} dt
     * @param {{move: {x: number, y: number}, run: boolean, jump: boolean,
     *   look: {x: number, y: number}, fire: boolean, reload: boolean,
     *   swap: string | boolean, zoom: boolean, grenade: boolean}} c
     */
    update(dt, c) {
      frame++;
      const zoomFactor = zoomed ? WEAPONS[arsenal.current].zoom : 1;
      me.yaw += c.look.x / zoomFactor;
      me.pitch = clamp(me.pitch - c.look.y / zoomFactor, -1.45, 1.45);

      // Walk: try the whole step, then each axis alone to slide along walls.
      const speed = c.run ? RUN : WALK;
      const mag = Math.hypot(c.move.x, c.move.y);
      const k = mag > 1 ? 1 / mag : 1;
      const fwd = -c.move.y * k * speed * dt;
      const side = c.move.x * k * speed * dt;
      const east = Math.sin(me.yaw) * fwd + Math.cos(me.yaw) * side;
      const north = Math.cos(me.yaw) * fwd - Math.sin(me.yaw) * side;
      me.moving = mag > 0.1;
      const onGround = me.vz === 0;
      const feet = me.h;
      for (const [de, dn] of [
        [east, north],
        [east, 0],
        [0, north],
      ]) {
        if (!de && !dn) continue;
        const [lon, lat] = offset(me.lon, me.lat, de, dn);
        const g = ground(lon, lat, feet);
        if (g - feet > STEP || blocked(lon, lat, feet)) continue; // a wall
        me.lon = lon;
        me.lat = lat;
        if (onGround) walked += Math.hypot(de, dn);
        break;
      }
      if (walked > (c.run ? 2.2 : 1.6)) {
        walked = 0;
        onEvent('step', { run: c.run });
      }
      const g = ground(me.lon, me.lat, me.h);
      if (c.jump && onGround) me.vz = 4.6;
      if (me.vz !== 0 || me.h > g + 0.05) {
        me.vz -= GRAVITY * dt;
        me.h += me.vz * dt;
        if (me.h <= g) {
          if (me.vz < -15) me.health -= Math.round((-me.vz - 15) * 8);
          me.h = g;
          me.vz = 0;
        }
      } else {
        me.h = g;
      }

      // Camera, with a shake that dies away.
      shake *= Math.exp(-dt * 5);
      const jolt = shake * 0.02;
      camera.setView({
        destination: Cesium.Cartesian3.fromRadians(me.lon, me.lat, me.h + EYE),
        orientation: {
          heading: me.yaw + rand(-jolt, jolt),
          pitch: me.pitch + rand(-jolt, jolt),
          roll: rand(-jolt, jolt) * 0.5,
        },
      });

      for (const l of lines) l.t -= dt;
      for (const l of lines.filter((x) => x.t <= 0)) tracers.remove(l.line);
      lines = lines.filter((x) => x.t > 0);
      for (const d of dust) {
        d.t -= dt;
        d.p.color = d.color.withAlpha(Math.max(0, d.t / d.life));
        d.p.pixelSize += dt * 20;
      }
      for (const d of dust.filter((x) => x.t <= 0)) puffs.remove(d.p);
      dust = dust.filter((x) => x.t > 0);

      if (!armed) return { armed, health: me.health, dead: me.health <= 0 };

      if (c.swap) {
        if (typeof c.swap === 'string' && ORDER.includes(c.swap)) {
          arsenal.current = c.swap;
          arsenal.reloading = 0;
        } else nextWeapon(arsenal);
        setZoom(false);
      }
      if (c.reload && reload(arsenal)) {
        setZoom(false);
        onEvent('reload');
      }
      if (c.zoom) setZoom(!zoomed);
      if (c.grenade) throwGrenade();

      const eye = fromC3(camera.positionWC);
      const w = WEAPONS[arsenal.current];
      const wasReloading = arsenal.reloading > 0;
      if (tick(arsenal, dt, c.fire)) {
        const spread = w.spread * (me.moving ? 2.5 : 1) * (zoomed ? 0.3 : 1);
        const d = v.norm({
          x: camera.directionWC.x + rand(-spread, spread),
          y: camera.directionWC.y + rand(-spread, spread),
          z: camera.directionWC.z + rand(-spread, spread),
        });
        let hit = hitscan(eye, d, soldiers.map(aim), w.range);
        const wall = firstWall(houses(), eye, d, hit ? hit.t : w.range);
        if (wall != null) hit = null;
        const end = hit ? hit.t : (wall ?? Math.min(w.range, 150));
        const muzzle = v.add(
          v.add(eye, v.mul(d, 0.6)),
          v.add(
            v.mul(fromC3(camera.rightWC), 0.18),
            v.mul(fromC3(camera.upWC), -0.15),
          ),
        );
        tracer(
          muzzle,
          v.add(eye, v.mul(d, end)),
          Cesium.Color.fromCssColorString('#ffe08a'),
        );
        if (wall != null) puff(v.add(eye, v.mul(d, wall - 0.05)));
        me.pitch = clamp(me.pitch + w.kick, -1.45, 1.45);
        shake = Math.max(shake, w.kick * 4);
        onEvent('shot', { weapon: arsenal.current });
        if (hit) {
          const s = hit.target.s;
          s.hp -= w.damage * (hit.head ? 2.5 : 1);
          s.fighting = true;
          puff(v.add(eye, v.mul(d, hit.t)), '#7a1d14', 7);
          if (s.hp <= 0) killSoldier(s, hit.head);
          else onEvent('hit', { head: hit.head });
        }
      } else if (!wasReloading && arsenal.reloading > 0) {
        onEvent('reload');
      }

      updateGrenades(dt);

      // Enemy soldiers.
      const base = ecef(me.lon, me.lat, me.h);
      const myBody = v.add(base, v.mul(upAt(base), 1.2));
      for (const [i, s] of soldiers.entries())
        if (s.hp > 0) soldierAI(s, i, dt, myBody);

      const ammo = arsenal.ammo[arsenal.current];
      const left = soldiers.filter((s) => s.hp > 0).length;
      return {
        armed,
        health: Math.max(0, me.health),
        weapon: w.name,
        key: arsenal.current,
        mag: ammo.mag,
        reserve: ammo.reserve,
        reloading: arsenal.reloading > 0,
        grenades: me.grenades,
        zoomed,
        enemies: left,
        houses: houses().filter((b) => !b.down).length,
        score,
        dead: me.health <= 0,
        won: left === 0,
      };
    },

    /** For tests and debugging. */
    get debug() {
      return { me, soldiers, houses: houses(), grenades };
    },

    stop() {
      setZoom(false);
      clearAll();
      me = null;
    },
  };
}
