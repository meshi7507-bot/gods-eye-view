import assert from 'node:assert/strict';
import test from 'node:test';
import { AIRCRAFT, attitude, createState, step, upAt, v } from './physics.js';

const A = 6378137;
const E2 = 6.69437999014e-3;
/** ECEF from degrees and height above the ellipsoid. */
function ecef(lat, lon, h = 0) {
  const p = (lat * Math.PI) / 180;
  const l = (lon * Math.PI) / 180;
  const n = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2);
  return {
    x: (n + h) * Math.cos(p) * Math.cos(l),
    y: (n + h) * Math.cos(p) * Math.sin(l),
    z: (n * (1 - E2) + h) * Math.sin(p),
  };
}
/** Height above the ellipsoid, close enough near the surface. */
function heightOf(p) {
  const up = upAt(p);
  let lo = -1000;
  let hi = 20000;
  const lat = (Math.asin(up.z) * 180) / Math.PI;
  const lon = (Math.atan2(up.y, up.x) * 180) / Math.PI;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const q = ecef(lat, lon, mid);
    if (v.dot(v.sub(p, q), up) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const flat = (p) => ({ ground: 0, alt: heightOf(p) });
const north = (lat, lon) => {
  const a = ecef(lat, lon);
  const b = ecef(lat + 0.001, lon);
  return v.norm(v.sub(b, a));
};

function run(s, input, plane, seconds) {
  for (let t = 0; t < seconds; t += 1 / 60)
    s = step(s, input, plane, 1 / 60, flat, 2);
  return s;
}

test('an airliner takes off, climbs and stays intact', () => {
  const plane = AIRCRAFT.a320;
  let s = createState(ecef(25, 55, 2), north(25, 55), { onGround: true });
  s = run(s, { pitch: 0, roll: 0, yaw: 0, throttle: 1 }, plane, 40);
  assert.ok(s.speed > plane.vr, `speed ${s.speed}`);
  assert.equal(s.onGround, true);
  s = run(s, { pitch: 0.6, roll: 0, yaw: 0, throttle: 0 }, plane, 4);
  s = run(s, { pitch: 0, roll: 0, yaw: 0, throttle: 0 }, plane, 20);
  assert.equal(s.crashed, false);
  assert.equal(s.onGround, false);
  assert.ok(heightOf(s.pos) > 100, `height ${heightOf(s.pos)}`);
});

test('banking right turns the aircraft right', () => {
  const plane = AIRCRAFT.t38;
  let s = createState(ecef(10, 10, 3000), north(10, 10), {
    speed: 200,
    throttle: 0.7,
  });
  s = run(s, { pitch: 0, roll: 1, yaw: 0, throttle: 0 }, plane, 0.25);
  assert.ok(attitude(s).bank > 0.3, `bank ${attitude(s).bank}`);
  const before = s.f;
  s = run(s, { pitch: 0, roll: 0, yaw: 0, throttle: 0 }, plane, 3);
  const east = v.norm(v.cross(before, upAt(s.pos)));
  assert.ok(v.dot(s.f, east) > 0.1, 'heading moved toward the right wing');
});

test('flying straight over the North Pole keeps a valid frame', () => {
  const plane = AIRCRAFT.t38;
  let s = createState(ecef(89.5, 0, 3000), north(89.5, 0), {
    speed: 300,
    throttle: 0.75,
  });
  s = run(s, { pitch: 0, roll: 0, yaw: 0, throttle: 0 }, plane, 400);
  const up = upAt(s.pos);
  const lat = (Math.asin(up.z) * 180) / Math.PI;
  assert.equal(s.crashed, false);
  assert.ok(lat < 89.5 && lat > 80, `crossed the pole, now at ${lat}`);
  for (const a of ['f', 'r', 'u']) assert.ok(Math.abs(v.len(s[a]) - 1) < 1e-6);
});

test('a steep dive into the ground is a crash', () => {
  const plane = AIRCRAFT.a320;
  let s = createState(ecef(0, 0, 300), north(0, 0), {
    speed: 150,
    throttle: 0.5,
  });
  s = run(s, { pitch: -1, roll: 0, yaw: 0, throttle: 0 }, plane, 20);
  assert.equal(s.crashed, true);
});
