/**
 * @module flight/weapons
 * @description Hand weapons for the on-foot mode, and the pure maths they
 * need: magazines, reloading, fire rate, spread and hitscan against the
 * enemy soldiers. No Cesium here, so it runs under `node --test`.
 */

/**
 * @typedef {{name: string, auto: boolean, rate: number, mag: number,
 *   reserve: number, reload: number, damage: number, range: number,
 *   spread: number, kick: number, zoom: number}} Weapon
 */

/** @type {Record<string, Weapon>} */
export const WEAPONS = {
  pistol: {
    name: 'مسدس',
    auto: false,
    rate: 4,
    mag: 12,
    reserve: 60,
    reload: 1.2,
    damage: 34,
    range: 120,
    spread: 0.008,
    kick: 0.02,
    zoom: 1,
  },
  rifle: {
    name: 'رشاش',
    auto: true,
    rate: 10,
    mag: 30,
    reserve: 150,
    reload: 2,
    damage: 22,
    range: 300,
    spread: 0.012,
    kick: 0.012,
    zoom: 1,
  },
  sniper: {
    name: 'بندقية قنص',
    auto: false,
    rate: 0.8,
    mag: 5,
    reserve: 25,
    reload: 2.6,
    damage: 100,
    range: 1200,
    spread: 0.001,
    kick: 0.06,
    zoom: 6,
  },
};

export const ORDER = ['pistol', 'rifle', 'sniper'];

/** Fresh ammo state for every weapon. */
export function createArsenal() {
  /** @type {Record<string, {mag: number, reserve: number}>} */
  const ammo = {};
  for (const k of ORDER)
    ammo[k] = { mag: WEAPONS[k].mag, reserve: WEAPONS[k].reserve };
  return { current: 'pistol', ammo, cooldown: 0, reloading: 0, held: false };
}

/**
 * Advance timers and decide whether a shot leaves the barrel this frame.
 * @param {ReturnType<typeof createArsenal>} a
 * @param {number} dt seconds
 * @param {boolean} trigger trigger held this frame
 * @returns {boolean} true when a shot is fired
 */
export function tick(a, dt, trigger) {
  const w = WEAPONS[a.current];
  const ammo = a.ammo[a.current];
  a.cooldown = Math.max(0, a.cooldown - dt);
  if (a.reloading > 0) {
    a.reloading -= dt;
    if (a.reloading <= 0) {
      a.reloading = 0;
      const need = w.mag - ammo.mag;
      const take = Math.min(need, ammo.reserve);
      ammo.mag += take;
      ammo.reserve -= take;
    }
    a.held = trigger;
    return false;
  }
  const pressed = trigger && (w.auto || !a.held);
  a.held = trigger;
  if (!pressed || a.cooldown > 0) return false;
  if (ammo.mag <= 0) {
    reload(a);
    return false;
  }
  ammo.mag -= 1;
  a.cooldown = 1 / w.rate;
  return true;
}

/** Start reloading the current weapon if it can be reloaded. */
export function reload(a) {
  const w = WEAPONS[a.current];
  const ammo = a.ammo[a.current];
  if (a.reloading > 0 || ammo.mag >= w.mag || ammo.reserve <= 0) return false;
  a.reloading = w.reload;
  return true;
}

/** Switch to the next weapon (cancels a reload). */
export function nextWeapon(a) {
  a.current = ORDER[(ORDER.indexOf(a.current) + 1) % ORDER.length];
  a.reloading = 0;
  a.cooldown = Math.max(a.cooldown, 0.25);
  return a.current;
}

/**
 * Distance along a ray (origin o, unit direction d) to a sphere, or null.
 * Vectors are {x, y, z}.
 */
export function raySphere(o, d, c, r) {
  const ox = o.x - c.x;
  const oy = o.y - c.y;
  const oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t >= 0) return t;
  const t2 = -b + Math.sqrt(disc);
  return t2 >= 0 ? t2 : null;
}

/**
 * The nearest soldier a shot hits, if any.
 * @param {{x:number,y:number,z:number}} o
 * @param {{x:number,y:number,z:number}} d unit direction
 * @param {{body: {x:number,y:number,z:number}, head: {x:number,y:number,z:number}, hp: number}[]} targets
 * @param {number} range metres
 * @returns {{target: object, t: number, head: boolean} | null}
 */
export function hitscan(o, d, targets, range) {
  let best = null;
  for (const target of targets) {
    if (target.hp <= 0) continue;
    const th = raySphere(o, d, target.head, 0.18);
    const tb = raySphere(o, d, target.body, 0.42);
    const t = th != null && (tb == null || th <= tb) ? th : tb;
    if (t == null || t > range) continue;
    if (!best || t < best.t) best = { target, t, head: t === th };
  }
  return best;
}
