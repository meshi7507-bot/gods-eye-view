/**
 * @module flight/foot
 * @description On-foot mode: a first-person soldier who walks on the real
 * ground, cannot walk through walls taller than a step, and on the empty
 * combat ranges fights enemy soldiers that the game itself places there.
 * Weapons are only carried on combat ranges; in cities you just walk.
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

const R = 6_371_000;
const EYE = 1.65;
const STEP = 0.9;
const WALK = 4;
const RUN = 7.5;
const GRAVITY = 9.8;
const ENEMIES = 8;
const ENEMY_GUN = { range: 170, damage: 7 };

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
 *   onEvent?: (kind: string) => void}} deps
 */
export function createFoot(
  viewer,
  { sampleGround, groundAt, onEvent = () => {} },
) {
  const { scene, camera } = viewer;
  const tracers = scene.primitives.add(new Cesium.PolylineCollection());
  /** @type {{line: any, t: number}[]} */
  let lines = [];
  /** @type {any[]} */
  let soldiers = [];
  let me = null;
  let arsenal = null;
  let armed = false;
  let score = 0;
  let zoomed = false;
  let baseFov = null;
  let frame = 0;

  const exclude = () => soldiers.flatMap((s) => s.parts);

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

  function tracer(from, to, color) {
    const line = tracers.add({
      positions: [toC3(from), toC3(to)],
      width: 2,
      material: Cesium.Material.fromType('Color', { color }),
    });
    lines.push({ line, t: 0.07 });
  }

  function makeSoldier(lon, lat, h, heading) {
    const s = {
      lon,
      lat,
      h,
      heading,
      hp: 100,
      fighting: false,
      cool: rand(1, 2),
    };
    s.strafe = Math.random() < 0.5 ? -1 : 1;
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
    const olive = Cesium.Color.fromCssColorString('#4b5a3a');
    s.parts = [
      viewer.entities.add({
        position: at(0.42),
        orientation: orient,
        box: {
          dimensions: new Cesium.Cartesian3(0.34, 0.22, 0.84),
          material: Cesium.Color.fromCssColorString('#3b4430'),
        },
      }),
      viewer.entities.add({
        position: at(1.15),
        orientation: orient,
        box: {
          dimensions: new Cesium.Cartesian3(0.5, 0.28, 0.62),
          material: olive,
        },
      }),
      viewer.entities.add({
        position: at(1.62),
        ellipsoid: {
          radii: new Cesium.Cartesian3(0.14, 0.14, 0.16),
          material: Cesium.Color.fromCssColorString('#2a2f22'),
        },
      }),
      viewer.entities.add({
        position: at(1.15),
        orientation: orient,
        box: {
          dimensions: new Cesium.Cartesian3(0.08, 0.75, 0.08),
          material: Cesium.Color.BLACK,
        },
      }),
      viewer.entities.add({
        position: at(2.25),
        point: {
          pixelSize: 7,
          color: Cesium.Color.RED,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1,
        },
      }),
    ];
    return s;
  }

  function aim(s) {
    const up = upAt(ecef(s.lon, s.lat, s.h));
    const base = ecef(s.lon, s.lat, s.h);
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
    onEvent('kill');
  }

  function clearSoldiers() {
    for (const s of soldiers)
      for (const p of s.parts) viewer.entities.remove(p);
    soldiers = [];
  }

  function setZoom(on) {
    const f = camera.frustum;
    if (!(f instanceof Cesium.PerspectiveFrustum)) return;
    baseFov ??= f.fov;
    zoomed = on && WEAPONS[arsenal?.current]?.zoom > 1;
    f.fov = zoomed ? baseFov / WEAPONS[arsenal.current].zoom : baseFov;
  }

  return {
    get active() {
      return Boolean(me);
    },

    /** Put the soldier on the ground; with `mission`, arm him and place enemies. */
    async start(latDeg, lonDeg, headingDeg, mission) {
      this.stop();
      const lat = Cesium.Math.toRadians(latDeg);
      const lon = Cesium.Math.toRadians(lonDeg);
      const g = await groundAt(latDeg, lonDeg);
      me = {
        lon,
        lat,
        h: g,
        vz: 0,
        yaw: Cesium.Math.toRadians(headingDeg),
        pitch: 0,
        health: 100,
        moving: false,
      };
      armed = Boolean(mission);
      arsenal = armed ? createArsenal() : null;
      score = 0;
      if (!mission) return;
      const spots = [];
      for (let i = 0; i < ENEMIES; i++) {
        const bearing = me.yaw + rand(-1.2, 1.2);
        const dist = rand(70, 230);
        spots.push(
          offset(lon, lat, Math.sin(bearing) * dist, Math.cos(bearing) * dist),
        );
      }
      const hs = await Promise.all(
        spots.map(([lo, la]) =>
          groundAt(Cesium.Math.toDegrees(la), Cesium.Math.toDegrees(lo)),
        ),
      );
      soldiers = spots.map(([lo, la], i) =>
        makeSoldier(lo, la, hs[i], me.yaw + Math.PI + rand(-0.5, 0.5)),
      );
    },

    /**
     * One frame.
     * @param {number} dt
     * @param {{move: {x: number, y: number}, run: boolean, jump: boolean,
     *   look: {x: number, y: number}, fire: boolean, reload: boolean,
     *   swap: string | boolean, zoom: boolean}} c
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
        if (g - feet > STEP) continue; // a wall
        me.lon = lon;
        me.lat = lat;
        break;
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

      camera.setView({
        destination: Cesium.Cartesian3.fromRadians(me.lon, me.lat, me.h + EYE),
        orientation: { heading: me.yaw, pitch: me.pitch, roll: 0 },
      });

      for (const l of lines) l.t -= dt;
      for (const l of lines.filter((x) => x.t <= 0)) tracers.remove(l.line);
      lines = lines.filter((x) => x.t > 0);

      if (!armed) return { armed, health: me.health, dead: me.health <= 0 };

      if (c.swap) {
        if (typeof c.swap === 'string' && ORDER.includes(c.swap)) {
          arsenal.current = c.swap;
          arsenal.reloading = 0;
        } else nextWeapon(arsenal);
        setZoom(false);
      }
      if (c.reload && reload(arsenal)) setZoom(false);
      if (c.zoom) setZoom(!zoomed);

      const eye = fromC3(camera.positionWC);
      const w = WEAPONS[arsenal.current];
      if (tick(arsenal, dt, c.fire)) {
        const spread = w.spread * (me.moving ? 2.5 : 1) * (zoomed ? 0.3 : 1);
        const d = v.norm({
          x: camera.directionWC.x + rand(-spread, spread),
          y: camera.directionWC.y + rand(-spread, spread),
          z: camera.directionWC.z + rand(-spread, spread),
        });
        const hit = hitscan(eye, d, soldiers.map(aim), w.range);
        const muzzle = v.add(
          v.add(eye, v.mul(d, 0.6)),
          v.add(
            v.mul(fromC3(camera.rightWC), 0.18),
            v.mul(fromC3(camera.upWC), -0.15),
          ),
        );
        tracer(
          muzzle,
          v.add(eye, v.mul(d, hit ? hit.t : Math.min(w.range, 150))),
          Cesium.Color.fromCssColorString('#ffe08a'),
        );
        me.pitch = clamp(me.pitch + w.kick, -1.45, 1.45);
        onEvent('shot');
        if (hit) {
          const s = hit.target.s;
          s.hp -= w.damage * (hit.head ? 2.5 : 1);
          s.fighting = true;
          onEvent('hit');
          if (s.hp <= 0) killSoldier(s, hit.head);
        }
      }

      // Enemy soldiers.
      const myUp = upAt(ecef(me.lon, me.lat, me.h));
      const myBody = v.add(ecef(me.lon, me.lat, me.h), v.mul(myUp, 1.2));
      for (const [i, s] of soldiers.entries()) {
        if (s.hp <= 0) continue;
        const [de, dn] = delta(s, me);
        const dist = Math.hypot(de, dn);
        if (dist < 150) s.fighting = true;
        if (!s.fighting) continue;
        s.heading = Math.atan2(de, dn);
        const ux = de / (dist || 1);
        const uy = dn / (dist || 1);
        let mx = 0;
        let my = 0;
        if (dist > 55) [mx, my] = [ux * 3.2, uy * 3.2];
        else if (dist < 18) [mx, my] = [-ux * 2.5, -uy * 2.5];
        else {
          if (Math.random() < dt * 0.4) s.strafe *= -1;
          [mx, my] = [-uy * 1.6 * s.strafe, ux * 1.6 * s.strafe];
        }
        const [lon, lat] = offset(s.lon, s.lat, mx * dt, my * dt);
        if ((frame + i) % 12 === 0) {
          const sg = ground(lon, lat, s.h);
          if (sg - s.h <= STEP) {
            s.lon = lon;
            s.lat = lat;
            s.h = sg;
          } else s.strafe *= -1;
        } else {
          s.lon = lon;
          s.lat = lat;
        }
        s.cool -= dt;
        if (s.cool <= 0 && dist < ENEMY_GUN.range) {
          s.cool = rand(0.7, 1.3);
          const chance =
            clamp(0.55 - dist / 260, 0.06, 0.55) * (me.moving ? 0.6 : 1);
          const from = aim(s).head;
          const missBy = Math.random() < chance ? 0 : rand(1, 3);
          const to = v.add(myBody, {
            x: rand(-missBy, missBy),
            y: rand(-missBy, missBy),
            z: rand(-missBy, missBy),
          });
          tracer(from, to, Cesium.Color.fromCssColorString('#ff7a5c'));
          if (!missBy) {
            me.health -= ENEMY_GUN.damage;
            onEvent('hurt');
          }
        }
      }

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
        zoomed,
        enemies: left,
        score,
        dead: me.health <= 0,
        won: left === 0,
      };
    },

    /** For tests and debugging. */
    get debug() {
      return { me, soldiers };
    },

    stop() {
      setZoom(false);
      clearSoldiers();
      for (const l of lines) tracers.remove(l.line);
      lines = [];
      me = null;
    },
  };
}
