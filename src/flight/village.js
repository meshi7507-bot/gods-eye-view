/**
 * @module flight/village
 * @description A village of houses the game itself builds on an empty combat
 * range: plastered walls with windows, doors and flat concrete roofs, drawn
 * on canvases at start-up. Houses give cover, block bullets and walking, and
 * collapse into rubble after enough grenade damage. Only these houses can be
 * destroyed: buildings that are part of the real map never are.
 */

import * as Cesium from 'cesium';

const fromC3 = (c) => ({ x: c.x, y: c.y, z: c.z });
const rand = (a, b) => a + Math.random() * (b - a);

/** Layout around the village centre: x to the right, y ahead (metres). */
const LAYOUT = [
  [-32, -22],
  [0, -26],
  [30, -18],
  [-36, 10],
  [-4, 6],
  [28, 12],
  [-16, 36],
  [20, 40],
];

const WALLS = ['#d8c4a0', '#cdb68e', '#e2d3b5', '#c9a97f', '#d6cbb8'];

/** A wall texture: plaster with stains, shuttered windows and a door. */
function wallTexture(color, storeys) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128 * storeys;
  const g = c.getContext('2d');
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  // Plaster grain and rain stains.
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '60,45,30' : '255,250,240'},${rand(0.03, 0.09)})`;
    g.fillRect(rand(0, 256), rand(0, c.height), rand(1, 4), rand(1, 4));
  }
  const stain = g.createLinearGradient(0, 0, 0, c.height);
  stain.addColorStop(0, 'rgba(70,55,40,0.18)');
  stain.addColorStop(0.15, 'rgba(70,55,40,0)');
  stain.addColorStop(0.85, 'rgba(70,55,40,0)');
  stain.addColorStop(1, 'rgba(70,55,40,0.25)');
  g.fillStyle = stain;
  g.fillRect(0, 0, c.width, c.height);
  for (let s = 0; s < storeys; s++) {
    const top = c.height - (s + 1) * 128;
    for (const x of [30, 180]) {
      if (s === 0 && x === 180) continue;
      g.fillStyle = '#3d2f22';
      g.fillRect(x - 3, top + 34, 52, 50);
      g.fillStyle = '#1b2228';
      g.fillRect(x, top + 37, 46, 44);
      g.fillStyle = 'rgba(140,170,190,0.35)';
      g.fillRect(x + 3, top + 40, 18, 18);
      g.fillStyle = '#5a4634';
      g.fillRect(x, top + 59, 46, 2);
      g.fillRect(x + 22, top + 37, 2, 44);
    }
    if (s === 0) {
      g.fillStyle = '#4a3523';
      g.fillRect(165, top + 46, 56, 82);
      g.fillStyle = '#6b4c31';
      g.fillRect(170, top + 51, 46, 77);
      g.fillStyle = '#c8a050';
      g.fillRect(206, top + 92, 5, 5);
    }
  }
  return c;
}

function roofTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#a49a8c';
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(40,35,30,${rand(0.03, 0.12)})`;
    g.fillRect(rand(0, 128), rand(0, 128), rand(1, 3), rand(1, 3));
  }
  return c;
}

/**
 * @param {Cesium.Viewer} viewer
 * @param {{groundAt: (lat: number, lon: number) => Promise<number>}} deps
 */
export function createVillage(viewer, { groundAt }) {
  const roof = roofTexture();
  /** @type {any[]} */
  let houses = [];

  function clear() {
    for (const h of houses) for (const p of h.parts) viewer.entities.remove(p);
    houses = [];
  }

  return {
    get houses() {
      return houses;
    },
    get parts() {
      return houses.flatMap((h) => h.parts);
    },
    clear,

    /**
     * Build the village with its centre `ahead` metres in front of a point.
     * `toLonLat(x, y)` turns right/ahead metres into radians.
     * @returns {Promise<{x: number, y: number, house: any}[]>} cover spots
     */
    async build(toLonLat, yaw, ahead = 110) {
      clear();
      const specs = LAYOUT.map(([x, y]) => {
        const storeys = Math.random() < 0.35 ? 2 : 1;
        return {
          x: x + rand(-4, 4),
          y: y + ahead + rand(-4, 4),
          w: rand(8, 14),
          d: rand(7, 11),
          h: storeys * 3.2 + rand(0, 0.4),
          storeys,
          turn: (Math.floor(rand(0, 4)) * Math.PI) / 2 + rand(-0.06, 0.06),
        };
      });
      const grounds = await Promise.all(
        specs.map((s) => {
          const [lon, lat] = toLonLat(s.x, s.y);
          return groundAt(
            Cesium.Math.toDegrees(lat),
            Cesium.Math.toDegrees(lon),
          );
        }),
      );
      houses = specs.map((s, i) => {
        const [lon, lat] = toLonLat(s.x, s.y);
        const g = grounds[i];
        const base = Cesium.Cartesian3.fromRadians(lon, lat, g);
        const q = Cesium.Transforms.headingPitchRollQuaternion(
          base,
          new Cesium.HeadingPitchRoll(yaw + s.turn, 0, 0),
        );
        const m = Cesium.Matrix3.fromQuaternion(q);
        const col = (k) =>
          fromC3(Cesium.Matrix3.getColumn(m, k, new Cesium.Cartesian3()));
        const up = col(2);
        const at = (lift) => Cesium.Cartesian3.fromRadians(lon, lat, g + lift);
        const wall = new Cesium.ImageMaterialProperty({
          image: wallTexture(WALLS[i % WALLS.length], s.storeys),
          repeat: new Cesium.Cartesian2(Math.max(1, Math.round(s.w / 6)), 1),
        });
        const parts = [
          viewer.entities.add({
            position: at(s.h / 2),
            orientation: q,
            box: {
              dimensions: new Cesium.Cartesian3(s.w, s.d, s.h),
              material: wall,
              shadows: Cesium.ShadowMode.ENABLED,
            },
          }),
          viewer.entities.add({
            position: at(s.h + 0.15),
            orientation: q,
            box: {
              dimensions: new Cesium.Cartesian3(s.w + 0.4, s.d + 0.4, 0.3),
              material: new Cesium.ImageMaterialProperty({ image: roof }),
              shadows: Cesium.ShadowMode.ENABLED,
            },
          }),
          viewer.entities.add({
            position: at(s.h + 0.55),
            orientation: q,
            box: {
              dimensions: new Cesium.Cartesian3(s.w + 0.4, 0.2, 0.5),
              material: Cesium.Color.fromCssColorString('#b5a58c'),
            },
          }),
        ];
        return {
          lon,
          lat,
          g,
          x: s.x,
          y: s.y,
          base: fromC3(base),
          ax: col(0),
          ay: col(1),
          up,
          w: s.w,
          d: s.d,
          h: s.h + 0.3,
          hp: 100,
          down: false,
          parts,
          q,
        };
      });
      // A cover spot behind each house, on the side away from the player.
      return houses.map((house) => {
        const len = Math.hypot(house.x, house.y) || 1;
        const r = Math.max(house.w, house.d) / 2 + 1.6;
        return {
          x: house.x + (house.x / len) * r,
          y: house.y + (house.y / len) * r,
          house,
        };
      });
    },

    /** Damage a house; at zero it collapses into rubble. Returns true then. */
    damage(house, amount) {
      if (house.down) return false;
      house.hp -= amount;
      if (house.hp > 0) return false;
      house.down = true;
      for (const p of house.parts) p.show = false;
      const at = (lift) =>
        Cesium.Cartesian3.fromRadians(house.lon, house.lat, house.g + lift);
      house.parts.push(
        viewer.entities.add({
          position: at(0.6),
          orientation: house.q,
          box: {
            dimensions: new Cesium.Cartesian3(
              house.w * 1.1,
              house.d * 1.1,
              1.2,
            ),
            material: Cesium.Color.fromCssColorString('#6e6252'),
          },
        }),
        viewer.entities.add({
          position: at(1.4),
          orientation: house.q,
          box: {
            dimensions: new Cesium.Cartesian3(
              house.w * 0.5,
              house.d * 0.6,
              1.2,
            ),
            material: Cesium.Color.fromCssColorString('#4d443a'),
          },
        }),
      );
      return true;
    },
  };
}
