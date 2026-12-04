import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEAPONS,
  createArsenal,
  tick,
  reload,
  nextWeapon,
  raySphere,
  hitscan,
} from './weapons.js';

test('pistol fires once per trigger pull, rifle keeps firing', () => {
  const a = createArsenal();
  assert.equal(tick(a, 0.016, true), true);
  // Held trigger, cooldown long gone: a pistol still needs a new pull.
  assert.equal(tick(a, 1, true), false);
  tick(a, 0.016, false);
  assert.equal(tick(a, 0.016, true), true);

  nextWeapon(a);
  assert.equal(a.current, 'rifle');
  let shots = 0;
  for (let i = 0; i < 60; i++) if (tick(a, 1 / 60, true)) shots++;
  // 10 rounds a second, minus the short switch delay.
  assert.ok(shots >= 7 && shots <= 10, `rifle shots ${shots}`);
});

test('an empty magazine reloads from the reserve', () => {
  const a = createArsenal();
  a.ammo.pistol.mag = 1;
  assert.equal(tick(a, 0.016, true), true);
  tick(a, 0.016, false);
  assert.equal(tick(a, 0.5, true), false); // empty: starts the reload
  assert.ok(a.reloading > 0);
  tick(a, WEAPONS.pistol.reload + 0.1, false);
  assert.equal(a.ammo.pistol.mag, 12);
  assert.equal(a.ammo.pistol.reserve, 60 - 12);
  assert.equal(reload(a), false, 'full magazine needs no reload');
});

test('ray hits the head before the body and respects range', () => {
  const o = { x: 0, y: 0, z: 1.65 };
  const d = { x: 1, y: 0, z: 0 };
  assert.ok(
    Math.abs(raySphere(o, d, { x: 10, y: 0, z: 1.65 }, 0.5) - 9.5) < 1e-9,
  );
  assert.equal(raySphere(o, d, { x: -10, y: 0, z: 1.65 }, 0.5), null);

  const soldier = {
    body: { x: 50, y: 0, z: 1.0 },
    head: { x: 50, y: 0, z: 1.65 },
    hp: 100,
  };
  const hit = hitscan(o, d, [soldier], 120);
  assert.ok(hit && hit.head);
  assert.equal(hitscan(o, d, [soldier], 30), null);
  soldier.hp = 0;
  assert.equal(hitscan(o, d, [soldier], 120), null);
});
