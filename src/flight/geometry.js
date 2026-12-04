/**
 * @module flight/geometry
 * @description Oriented boxes on the globe (the game's own houses): whether a
 * point is inside one and where a ray first enters one. Pure maths on
 * {x, y, z} vectors, so it runs under `node --test`.
 */

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/**
 * A box standing on the ground: `base` is the centre of its floor, `ax` and
 * `ay` unit vectors along its width and depth, `up` the local vertical.
 * @typedef {{base: {x:number,y:number,z:number}, ax: {x:number,y:number,z:number},
 *   ay: {x:number,y:number,z:number}, up: {x:number,y:number,z:number},
 *   w: number, d: number, h: number}} Box
 */

/** A point in the box's own frame: x across, y deep, z up from the floor. */
export function toLocal(box, p) {
  const q = sub(p, box.base);
  return { x: dot(q, box.ax), y: dot(q, box.ay), z: dot(q, box.up) };
}

/** True when `p` is inside the box grown by `margin` metres sideways. */
export function inside(box, p, margin = 0) {
  const l = toLocal(box, p);
  return (
    Math.abs(l.x) <= box.w / 2 + margin &&
    Math.abs(l.y) <= box.d / 2 + margin &&
    l.z >= -0.5 &&
    l.z <= box.h
  );
}

/**
 * Distance along the ray (origin o, unit direction d) to where it enters the
 * box, or null when it misses. A ray starting inside returns 0.
 */
export function rayBox(box, o, d) {
  const lo = toLocal(box, o);
  const ld = { x: dot(d, box.ax), y: dot(d, box.ay), z: dot(d, box.up) };
  const min = { x: -box.w / 2, y: -box.d / 2, z: 0 };
  const max = { x: box.w / 2, y: box.d / 2, z: box.h };
  let t0 = 0;
  let t1 = Infinity;
  for (const k of ['x', 'y', 'z']) {
    if (Math.abs(ld[k]) < 1e-12) {
      if (lo[k] < min[k] || lo[k] > max[k]) return null;
      continue;
    }
    let a = (min[k] - lo[k]) / ld[k];
    let b = (max[k] - lo[k]) / ld[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0;
}

/** The nearest standing box the ray enters before `limit`, as a distance. */
export function firstWall(boxes, o, d, limit = Infinity) {
  let best = null;
  for (const b of boxes) {
    if (b.down) continue;
    const t = rayBox(b, o, d);
    if (t != null && t < limit && (best == null || t < best)) best = t;
  }
  return best;
}
