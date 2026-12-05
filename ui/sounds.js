// Short interface sounds, synthesised with WebAudio so no audio files ship.
// Rising tones mean "on / arrived", falling tones mean "off / gone".

/** Each sound: [frequency in Hz, start in s, length in s] per note. */
const SOUNDS = {
  join: [[660, 0, 0.09], [880, 0.07, 0.14]],
  leave: [[784, 0, 0.09], [523, 0.07, 0.16]],
  message: [[1047, 0, 0.07], [1319, 0.06, 0.12]],
  poke: [[880, 0, 0.08], [880, 0.13, 0.08], [1175, 0.26, 0.2]],
  micOn: [[392, 0, 0.07], [587, 0.06, 0.11]],
  micOff: [[587, 0, 0.07], [392, 0.06, 0.11]],
  soundOn: [[330, 0, 0.08], [494, 0.07, 0.08], [659, 0.14, 0.12]],
  soundOff: [[659, 0, 0.08], [494, 0.07, 0.08], [330, 0.14, 0.12]],
  connected: [[523, 0, 0.1], [659, 0.09, 0.1], [784, 0.18, 0.22]],
  disconnected: [[523, 0, 0.12], [392, 0.1, 0.12], [262, 0.2, 0.26]],
};

let ctx = null;
let enabled = true;
let volume = 0.5;

export function configureSounds({ sounds = true, soundVolume = 0.5 } = {}) {
  enabled = sounds;
  volume = Math.max(0, Math.min(1, soundVolume));
}

function context() {
  if (!ctx) {
    try {
      ctx = new AudioContext({ latencyHint: "interactive" });
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

// Browsers may only start audio after the first click or key press.
for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(type, () => context(), { once: true, capture: true });
}

/** Plays a sound by name. `force` plays it even if sounds are switched off (for the preview). */
export function play(name, { force = false } = {}) {
  const notes = SOUNDS[name];
  if (!notes || (!enabled && !force) || volume <= 0) return;
  const ac = context();
  if (!ac) return;
  const t0 = ac.currentTime + 0.01;
  const master = ac.createGain();
  master.gain.value = volume * 0.3;
  master.connect(ac.destination);
  for (const [freq, at, len] of notes) {
    const osc = ac.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq;
    // A soft second partial makes the tone less like a test signal.
    const overtone = ac.createOscillator();
    overtone.type = "sine";
    overtone.frequency.value = freq * 2;
    const overGain = ac.createGain();
    overGain.gain.value = 0.18;
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t0 + at);
    env.gain.exponentialRampToValueAtTime(1, t0 + at + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
    osc.connect(env);
    overtone.connect(overGain).connect(env);
    env.connect(master);
    for (const o of [osc, overtone]) {
      o.start(t0 + at);
      o.stop(t0 + at + len + 0.03);
    }
  }
}
