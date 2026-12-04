/**
 * @module flight/audio
 * @description Every sound in the game, synthesised with the Web Audio API
 * (no recorded files): jet and propeller engines, wind, gunshots, explosions
 * with the delay of sound over distance, missiles, footsteps, reloads, hit
 * and kill markers. Browsers only allow sound after a tap or key press, so
 * `unlock()` is called from the first user gesture.
 */

const SPEED_OF_SOUND = 343;

export function createAudio() {
  /** @type {AudioContext | null} */
  let ctx = null;
  let master = null;
  let noise = null;
  let muted = localStorage.getItem('flight.muted') === '1';
  let engine = null;
  let wind = null;

  function setup() {
    const AC =
      window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.8;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return true;
  }

  function noiseSource(loop = false) {
    const s = ctx.createBufferSource();
    s.buffer = noise;
    s.loop = loop;
    return s;
  }

  /** Gain for a sound `dist` metres away. */
  const fall = (dist, ref = 25) => 1 / (1 + Math.max(0, dist) / ref);

  /** A burst of filtered noise with a fast attack and exponential decay. */
  function burst({
    at = 0,
    freq = 1200,
    q = 0.7,
    type = 'bandpass',
    gain = 1,
    decay = 0.1,
  }) {
    const t = ctx.currentTime + at;
    const src = noiseSource();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(f).connect(g).connect(master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + decay + 0.05);
  }

  /** A falling sine thump, the body of shots and blasts. */
  function thump({ at = 0, from = 140, to = 40, gain = 0.8, decay = 0.15 }) {
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + decay + 0.05);
  }

  function tone({
    at = 0,
    freq = 1800,
    gain = 0.25,
    decay = 0.06,
    type = 'square',
  }) {
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + decay + 0.02);
  }

  const ready = () => ctx && ctx.state === 'running';

  return {
    /** Call from a user gesture. */
    unlock() {
      if (!ctx && !setup()) return;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
    },

    get muted() {
      return muted;
    },
    toggleMute() {
      muted = !muted;
      localStorage.setItem('flight.muted', muted ? '1' : '0');
      if (master) master.gain.value = muted ? 0 : 0.8;
      return muted;
    },

    /** A gunshot. kind: pistol | rifle | sniper | cannon. */
    shot(kind = 'rifle', dist = 0) {
      if (!ready()) return;
      const at = dist / SPEED_OF_SOUND;
      const g = fall(dist);
      const far = dist > 60;
      const p = {
        pistol: { freq: 2400, decay: 0.09, body: 0.5 },
        rifle: { freq: 1800, decay: 0.12, body: 0.7 },
        sniper: { freq: 1200, decay: 0.45, body: 1 },
        cannon: { freq: 900, decay: 0.07, body: 0.6 },
      }[kind] ?? { freq: 1800, decay: 0.12, body: 0.7 };
      burst({
        at,
        freq: far ? p.freq * 0.4 : p.freq,
        q: 0.6,
        gain: 0.9 * g,
        decay: p.decay,
      });
      thump({ at, from: 160, to: 45, gain: p.body * g, decay: p.decay * 1.4 });
      // Echo off the surroundings.
      burst({
        at: at + 0.18,
        freq: 700,
        gain: 0.18 * g,
        decay: p.decay * 2.5,
        type: 'lowpass',
      });
    },

    /** An explosion `dist` metres away; big for aircraft and houses. */
    explosion(dist = 0, big = false) {
      if (!ready()) return;
      const at = dist / SPEED_OF_SOUND;
      const g = fall(dist, big ? 120 : 60);
      burst({
        at,
        freq: big ? 500 : 800,
        type: 'lowpass',
        gain: 1.2 * g,
        decay: big ? 2.2 : 1.2,
      });
      thump({ at, from: 90, to: 25, gain: 1.4 * g, decay: big ? 1.6 : 0.9 });
      burst({ at: at + 0.05, freq: 3000, q: 0.5, gain: 0.3 * g, decay: 0.25 });
    },

    missile() {
      if (!ready()) return;
      const t = ctx.currentTime;
      const src = noiseSource();
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(400, t);
      f.frequency.exponentialRampToValueAtTime(2500, t + 1.4);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.9, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      src.connect(f).connect(g).connect(master);
      src.start(t);
      src.stop(t + 1.7);
    },

    /** A bullet passing close by. */
    whiz() {
      if (!ready()) return;
      burst({ freq: 3500, q: 4, gain: 0.25, decay: 0.12 });
    },
    hitMarker(kill = false) {
      if (!ready()) return;
      tone({ freq: kill ? 1300 : 2200, gain: 0.12, decay: kill ? 0.18 : 0.05 });
    },
    hurt() {
      if (!ready()) return;
      thump({ from: 90, to: 50, gain: 0.7, decay: 0.2 });
    },
    reload() {
      if (!ready()) return;
      tone({ freq: 900, gain: 0.12, decay: 0.03, type: 'triangle' });
      tone({ at: 0.35, freq: 600, gain: 0.15, decay: 0.04, type: 'triangle' });
    },
    step(run = false) {
      if (!ready()) return;
      burst({
        freq: run ? 500 : 380,
        q: 1,
        gain: run ? 0.16 : 0.1,
        decay: 0.07,
        type: 'lowpass',
      });
    },
    grenadeThrow() {
      if (!ready()) return;
      burst({ freq: 900, q: 2, gain: 0.15, decay: 0.25 });
    },

    /**
     * Continuous engine and wind. `kind`: jet | prop | null (off).
     * @param {string | null} kind
     * @param {number} throttle 0..1
     * @param {number} speed m/s
     */
    engine(kind, throttle = 0, speed = 0) {
      if (!ready()) return;
      const t = ctx.currentTime;
      if (!kind) {
        if (engine) engine.g.gain.setTargetAtTime(0, t, 0.3);
        if (wind) wind.g.gain.setTargetAtTime(0, t, 0.3);
        return;
      }
      if (!engine) {
        const src = noiseSource(true);
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.Q.value = 0.8;
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        const og = ctx.createGain();
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(f).connect(g);
        o.connect(og).connect(g);
        g.connect(master);
        src.start();
        o.start();
        engine = { f, o, og, g };
        const w = noiseSource(true);
        const wf = ctx.createBiquadFilter();
        wf.type = 'lowpass';
        const wg = ctx.createGain();
        wg.gain.value = 0;
        w.connect(wf).connect(wg).connect(master);
        w.start();
        wind = { f: wf, g: wg };
      }
      const th = Math.max(0, Math.min(1, throttle));
      if (kind === 'prop') {
        engine.f.frequency.setTargetAtTime(300 + th * 500, t, 0.1);
        engine.o.frequency.setTargetAtTime(45 + th * 70, t, 0.1);
        engine.og.gain.setTargetAtTime(0.25, t, 0.1);
      } else {
        engine.f.frequency.setTargetAtTime(700 + th * 2200, t, 0.1);
        engine.o.frequency.setTargetAtTime(90 + th * 160, t, 0.1);
        engine.og.gain.setTargetAtTime(0.06, t, 0.1);
      }
      engine.g.gain.setTargetAtTime(0.12 + th * 0.3, t, 0.15);
      const s = Math.min(1, speed / 250);
      wind.f.frequency.setTargetAtTime(300 + s * 1500, t, 0.2);
      wind.g.gain.setTargetAtTime(s * 0.35, t, 0.2);
    },
  };
}
