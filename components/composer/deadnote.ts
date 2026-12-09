/*
 * Dead (muted, "x") notes for the sampled guitar / bass voice. A real dead note is the string slapped under a flat
 * hand: almost no pitch, a dull "chk" or "thunk" that lasts ~40-80 ms. Wide-band noise sounds like a snare (the
 * first version did that), so the variants below build it from things a damped string really does: a very short,
 * very dark pluck of the sample, a *resonant* noise burst (noise exciting the string's own harmonics, which
 * rings for a few tens of ms and so keeps the note's pitch colour), a low thump, and a small click.
 *
 * Every variant is plain data, tuned by ear in the local tester (`/dead-test`, development only). The one the
 * Composer plays is `deadVariant()` = `DEFAULT_DEAD` ("bright"); the tester changes it in memory with `setDeadVariant`.
 */

export interface DeadVariant {
  id: string;
  name: string;
  desc: string;
  /** The sample itself, played through a low-pass and cut very short. `level` scales its velocity. */
  damp?: { level: number; cut: number; hold: number; rel: number };
  /** Noise burst through band-passes at harmonics of the note: rings for ~Q / (pi f) seconds. */
  res?: { harm: number[]; q: number; burst: number; level: number; decay: number };
  /** A short low-passed noise tick. */
  click?: { cut: number; level: number; len: number };
  /** A sine at the note's pitch (x `oct`) that dies fast: the body of the slap. */
  thump?: { level: number; decay: number; oct: number };
}

/** Dead notes are played this much harder than the velocity says (velocity is squared into gain, so 1.5 = about +7 dB; not capped at 127, the voice just gets louder). */
export const DEAD_BOOST = 1.5;

const damped = (id: string, name: string, desc: string, level: number, cut: number, hold: number, rel: number): DeadVariant => ({
  id,
  name,
  desc,
  damp: { level, cut, hold, rel },
});

// All variants are the "Damped pluck" (the sample, low-passed and cut short) with different darkness / length / level.
export const DEAD_VARIANTS: DeadVariant[] = [
  damped("damped", "Damped pluck", "The reference: dark (650 Hz), cut at ~30 ms.", 1, 650, 0.03, 0.045),
  damped("dark", "Darker", "Duller and rounder: 450 Hz. Less pitch, more thud.", 1.05, 450, 0.035, 0.05),
  damped("bright", "Brighter", "1 kHz: a bit more string and pick in it, still short.", 0.95, 1000, 0.03, 0.04),
  damped("chick", "Chick", "Bright and very short (18 ms): a tight funk scratch.", 0.95, 1400, 0.018, 0.025),
  damped("tight", "Tight", "Same tone as the reference, shorter (20 ms): fast sixteenths stay clean.", 1, 650, 0.02, 0.03),
  damped("long", "Longer", "60 ms: a muted string that is let ring a moment longer.", 1, 650, 0.06, 0.07),
  damped("thud", "Long dark thud", "380 Hz and 50 ms: the deepest, most chug-like.", 1.1, 380, 0.05, 0.07),
  damped("punch", "Punchy", "Reference tone at +3 dB, tight: cuts through a distorted mix.", 1.25, 750, 0.025, 0.04),
];

export const DEFAULT_DEAD = "bright";
let current = DEFAULT_DEAD; // only the tester (/dead-test) changes it, and only until the page reloads

export function deadVariant(): DeadVariant {
  return DEAD_VARIANTS.find((v) => v.id === current) ?? DEAD_VARIANTS.find((v) => v.id === DEFAULT_DEAD)!;
}

export function setDeadVariant(id: string): void {
  current = id;
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.25), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}

/**
 * Sound one dead note. `pluck` plays the sample (the voice's own `play`) with the variant's damping; everything
 * else is built here on `ctx` and sent to `out`. `gain` is the voice's overall level (smplr's extraGain).
 */
export function playDead(
  ctx: BaseAudioContext,
  out: AudioNode,
  v: DeadVariant,
  pitch: number,
  vel: number,
  time: number,
  gain: number,
  pluck: (vel: number, damp: NonNullable<DeadVariant["damp"]>) => void,
): void {
  const g = ((vel * vel) / 16129) * gain;
  const f0 = 440 * Math.pow(2, (pitch - 69) / 12);
  if (v.damp) pluck(vel * v.damp.level * DEAD_BOOST, v.damp);

  const burst = (len: number, node: AudioNode, level: number, decay: number) => {
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    const env = ctx.createGain();
    env.gain.setValueAtTime(level * g, time);
    env.gain.setTargetAtTime(0, time + len * 0.4, Math.max(0.001, len * 0.3));
    src.connect(env).connect(node);
    const off = Math.random() * 0.1;
    src.start(time, off);
    src.stop(time + decay * 2.5 + len);
    src.onended = () => {
      src.disconnect();
      env.disconnect();
    };
  };

  if (v.res) {
    const { harm, q, burst: len, level, decay } = v.res;
    const sum = ctx.createGain();
    sum.gain.value = 1;
    sum.connect(out);
    const fade = ctx.createGain(); // ring-out cut so a high-Q filter never lingers
    fade.gain.setValueAtTime(1, time);
    fade.gain.setTargetAtTime(0, time + decay * 0.5, decay / 3);
    fade.connect(sum);
    for (const h of harm) {
      const f = Math.min(7000, f0 * h);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = f;
      bp.Q.value = q;
      bp.connect(fade);
      burst(len, bp, level / Math.sqrt(harm.length), decay);
    }
  }

  if (v.click) {
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = v.click.cut;
    lp.Q.value = 0.7;
    lp.connect(out);
    burst(v.click.len, lp, v.click.level, v.click.len);
  }

  if (v.thump) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    const f = Math.min(400, Math.max(40, f0 * Math.pow(2, v.thump.oct)));
    osc.frequency.setValueAtTime(f * 1.3, time);
    osc.frequency.exponentialRampToValueAtTime(f, time + 0.012);
    const env = ctx.createGain();
    env.gain.setValueAtTime(v.thump.level * g, time);
    env.gain.setTargetAtTime(0, time + 0.002, v.thump.decay / 3.5);
    osc.connect(env).connect(out);
    osc.start(time);
    osc.stop(time + v.thump.decay * 2.5);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }
}
