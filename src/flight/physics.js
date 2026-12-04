/**
 * @module flight/physics
 * @description An arcade flight model in Earth-fixed (ECEF) coordinates.
 * The aircraft is a position and three unit axes (forward, right, up), so it
 * flies over the poles without the singularity a heading-based frame has
 * there. Vectors are plain `{x, y, z}` objects, so the model runs without
 * Cesium and can be tested in Node.
 */

const G = 9.81;
/** WGS84 axes, for the geodetic surface normal. */
const A2 = 6378137 ** 2;
const B2 = 6356752.314245 ** 2;

export const v = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  mul: (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k }),
  dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
  cross: (a, b) => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }),
  len: (a) => Math.hypot(a.x, a.y, a.z),
  norm(a) {
    const l = Math.hypot(a.x, a.y, a.z) || 1;
    return { x: a.x / l, y: a.y / l, z: a.z / l };
  },
  /** Rotate `a` about the unit axis `k` by `t` radians (Rodrigues). */
  rot(a, k, t) {
    const c = Math.cos(t);
    const s = Math.sin(t);
    const kxa = v.cross(k, a);
    const kda = v.dot(k, a) * (1 - c);
    return {
      x: a.x * c + kxa.x * s + k.x * kda,
      y: a.y * c + kxa.y * s + k.y * kda,
      z: a.z * c + kxa.z * s + k.z * kda,
    };
  },
};

/** The WGS84 geodetic surface normal (local up) at an ECEF position. */
export const upAt = (p) => v.norm({ x: p.x / A2, y: p.y / A2, z: p.z / B2 });

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/**
 * Aircraft performance: speeds in m/s, acceleration in m/s² at full
 * throttle, control rates in rad/s.
 */
export const AIRCRAFT = {
  a320: {
    name: 'إيرباص A320',
    model: 'a320',
    vmax: 240,
    vr: 72,
    stall: 58,
    accel: 3.2,
    pitch: 0.45,
    roll: 0.9,
    yaw: 0.22,
  },
  b77w: {
    name: 'بوينغ 777',
    model: 'b77w',
    vmax: 250,
    vr: 82,
    stall: 64,
    accel: 2.8,
    pitch: 0.38,
    roll: 0.75,
    yaw: 0.18,
  },
  a388: {
    name: 'إيرباص A380',
    model: 'a388',
    vmax: 245,
    vr: 85,
    stall: 66,
    accel: 2.4,
    pitch: 0.32,
    roll: 0.6,
    yaw: 0.15,
  },
  c17: {
    name: 'نقل عسكري C-17',
    model: 'c17',
    vmax: 230,
    vr: 60,
    stall: 48,
    accel: 3.4,
    pitch: 0.5,
    roll: 0.9,
    yaw: 0.22,
  },
  t38: {
    name: 'نفاثة سريعة T-38',
    model: 't38',
    vmax: 420,
    vr: 75,
    stall: 55,
    accel: 11,
    pitch: 1.2,
    roll: 3.2,
    yaw: 0.45,
  },
  mq9: {
    name: 'مسيّرة MQ-9',
    model: 'mq9',
    vmax: 130,
    vr: 40,
    stall: 32,
    accel: 3.5,
    pitch: 0.75,
    roll: 1.4,
    yaw: 0.4,
  },
  c172: {
    name: 'سيسنا 172 صغيرة',
    model: 'c172',
    vmax: 72,
    vr: 28,
    stall: 23,
    accel: 2.6,
    pitch: 0.9,
    roll: 1.6,
    yaw: 0.5,
  },
};

/**
 * A new aircraft state at an ECEF position, facing `forward` (a unit
 * vector that need not be level).
 */
export function createState(
  pos,
  forward,
  { speed = 0, throttle = 0, onGround = false } = {},
) {
  const up = upAt(pos);
  const f = v.norm(v.sub(forward, v.mul(up, v.dot(forward, up))));
  return levelAxes({
    pos,
    f,
    r: v.norm(v.cross(f, up)),
    u: up,
    speed,
    throttle,
    onGround,
    crashed: false,
    stalled: false,
  });
}

/** Orthonormalise the axes, forward kept. */
function orthonormal(s) {
  const f = v.norm(s.f);
  const r = v.norm(v.cross(f, s.u));
  return { ...s, f, r, u: v.norm(v.cross(r, f)) };
}

/** Wings level and nose on the horizon, heading kept. */
function levelAxes(s) {
  const up = upAt(s.pos);
  let f = v.sub(s.f, v.mul(up, v.dot(s.f, up)));
  if (v.len(f) < 1e-6) f = v.cross(up, s.r);
  f = v.norm(f);
  return { ...s, f, r: v.norm(v.cross(f, up)), u: up };
}

/** Bank (+ right wing down) and pitch (+ nose up), radians. */
export function attitude(s) {
  const up = upAt(s.pos);
  return {
    pitch: Math.asin(clamp(v.dot(s.f, up), -1, 1)),
    bank: Math.asin(clamp(-v.dot(s.r, up), -1, 1)),
  };
}

/**
 * Advance the aircraft by `dt` seconds.
 *
 * @param {object} s state from `createState`
 * @param {{pitch: number, roll: number, yaw: number, throttle: number, brake?: boolean}} input
 *   `pitch` + nose up, `roll` + right, `yaw` + right, each -1..1; `throttle`
 *   is the change per second, -1..1.
 * @param {object} plane an `AIRCRAFT` entry
 * @param {number} dt seconds
 * @param {(pos: object) => {ground: number, alt: number}} heights the ground
 *   height under a position and its own height, both above the ellipsoid.
 * @param {number} clearance metres from the model's origin to its wheels.
 */
export function step(s, input, plane, dt, heights, clearance) {
  if (s.crashed) return s;
  let st = { ...s };
  st.throttle = clamp(st.throttle + input.throttle * dt * 0.5, 0, 1);
  const up = upAt(st.pos);
  const climb = v.dot(st.f, up);
  const ratio = st.speed / plane.vmax;
  let accel = plane.accel * (st.throttle - ratio * ratio) - G * climb * 0.55;
  if (st.onGround) accel -= (input.brake ? 6 : 0.35) * (st.speed > 0.5 ? 1 : 0);
  st.speed = Math.max(0, st.speed + accel * dt);

  const k = clamp(st.speed / plane.vr, 0, 1);
  const airborne = !st.onGround;
  if (airborne) {
    st.f = v.rot(st.f, st.r, input.pitch * plane.pitch * k * dt);
    st.u = v.rot(st.u, st.r, input.pitch * plane.pitch * k * dt);
    st.r = v.rot(st.r, st.f, input.roll * plane.roll * k * dt);
    st.u = v.rot(st.u, st.f, input.roll * plane.roll * k * dt);
    // A banked wing turns the aircraft: rotate about local up.
    const { bank } = attitude(st);
    const turn =
      clamp(
        (G * Math.tan(clamp(bank, -1.3, 1.3))) / Math.max(st.speed, 35),
        -0.6,
        0.6,
      ) * k;
    for (const a of ['f', 'r', 'u']) st[a] = v.rot(st[a], up, -turn * dt);
  } else {
    // On the ground: rudder steers, the nose rises only past rotation speed.
    const steer = input.yaw * Math.min(0.5, 6 / Math.max(st.speed, 8));
    for (const a of ['f', 'r', 'u']) st[a] = v.rot(st[a], up, -steer * dt);
    if (input.pitch > 0 && st.speed >= plane.vr) {
      st.f = v.rot(st.f, st.r, input.pitch * plane.pitch * dt);
      st.u = v.rot(st.u, st.r, input.pitch * plane.pitch * dt);
    }
  }
  if (airborne)
    for (const a of ['f', 'r', 'u'])
      st[a] = v.rot(st[a], st.u, -input.yaw * plane.yaw * k * dt);
  st = orthonormal(st);

  st.stalled = airborne && st.speed < plane.stall;
  let vel = v.mul(st.f, st.speed);
  if (airborne) {
    const lift = clamp(st.speed / plane.stall, 0, 1);
    vel = v.add(vel, v.mul(up, -(1 - lift) * 15));
    if (st.stalled) {
      st.f = v.rot(st.f, st.r, -0.5 * dt);
      st.u = v.rot(st.u, st.r, -0.5 * dt);
    }
  }
  st.pos = v.add(st.pos, v.mul(vel, dt));

  const { ground, alt } = heights(st.pos);
  const floor = ground + clearance;
  if (alt <= floor) {
    const { pitch, bank } = attitude(st);
    const sink = -v.dot(vel, up);
    const gentle =
      sink < 9 && Math.abs(bank) < 0.35 && pitch > -0.2 && pitch < 0.35;
    st.pos = v.add(st.pos, v.mul(up, floor - alt));
    if (!st.onGround && !gentle) return { ...st, crashed: true, speed: 0 };
    if (!(
      st.onGround &&
      input.pitch > 0 &&
      st.speed >= plane.vr &&
      pitch > 0.01
    )) {
      st = levelAxes(st);
      st.onGround = true;
    }
  } else if (
    st.onGround &&
    alt < floor + 6 &&
    !(input.pitch > 0 && st.speed >= plane.vr)
  ) {
    // Rolling over a dip: stay on the ground.
    st.pos = v.add(st.pos, v.mul(up, floor - alt));
  } else if (alt > floor + 1.5) {
    st.onGround = false;
  }
  return st;
}
