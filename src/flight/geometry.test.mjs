import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inside, rayBox, firstWall } from './geometry.js';

// A 10 x 6 x 4 m house centred at x=20, rotated so its width runs along y.
const house = {
  base: { x: 20, y: 0, z: 0 },
  ax: { x: 0, y: 1, z: 0 },
  ay: { x: -1, y: 0, z: 0 },
  up: { x: 0, y: 0, z: 1 },
  w: 10,
  d: 6,
  h: 4,
};

test('points inside and outside a rotated house', () => {
  assert.ok(inside(house, { x: 20, y: 4.9, z: 1 }));
  assert.ok(!inside(house, { x: 20, y: 5.5, z: 1 }));
  assert.ok(inside(house, { x: 20, y: 5.5, z: 1 }, 0.6));
  assert.ok(!inside(house, { x: 23.5, y: 0, z: 1 }));
  assert.ok(!inside(house, { x: 20, y: 0, z: 4.5 }), 'above the roof');
});

test('a ray enters the near wall', () => {
  const o = { x: 0, y: 0, z: 1.6 };
  const t = rayBox(house, o, { x: 1, y: 0, z: 0 });
  assert.ok(Math.abs(t - 17) < 1e-9, `t=${t}`);
  assert.equal(rayBox(house, o, { x: -1, y: 0, z: 0 }), null);
  assert.equal(rayBox(house, { x: 0, y: 0, z: 6 }, { x: 1, y: 0, z: 0 }), null);
  assert.equal(rayBox(house, { x: 20, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }), 0);
});

test('firstWall ignores destroyed houses and respects the limit', () => {
  const o = { x: 0, y: 0, z: 1.6 };
  const d = { x: 1, y: 0, z: 0 };
  assert.ok(Math.abs(firstWall([house], o, d) - 17) < 1e-9);
  assert.equal(firstWall([house], o, d, 10), null);
  assert.equal(firstWall([{ ...house, down: true }], o, d), null);
});
