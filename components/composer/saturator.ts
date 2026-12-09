import * as Tone from "tone";

/*
 * The Composer's Drive device and the Amp device's preamp.
 *
 *   input -> dry ----------------------------------------------\
 *         -> tight (high-pass) -> pre gain -> waveshaper (4x oversampled) -> DC block -> tone (low-pass)
 *                                                                          -> level -> wet --------------> output
 *
 * Why it should sound better than Tone.Distortion: oversampling (no aliasing fizz), a high-pass *before* the clipper (so the
 * low end doesn't intermodulate into mud), a low-pass after it (the pedal / amp "tone"), several curve shapes, a bias for even
 * harmonics, and automatic level compensation so Drive changes character, not loudness.
 */

export type SatType = "soft" | "tube" | "hard" | "fuzz";
export const SAT_TYPES: { id: SatType; label: string }[] = [
  { id: "soft", label: "Soft (tanh)" },
  { id: "tube", label: "Tube" },
  { id: "hard", label: "Hard clip" },
  { id: "fuzz", label: "Fuzz" },
];

export interface SatParams {
  type: SatType;
  drive: number; // 0..1  -> 0..MAX_DB of gain into the clipper
  tight: number; // Hz, high-pass before the clipper
  tone: number; // Hz, low-pass after the clipper
  bias: number; // 0..1, asymmetry (even harmonics)
  level: number; // dB, output trim
  mix: number; // 0..1
  auto: boolean; // level compensation
}

export const SAT_DEFAULTS: SatParams = { type: "soft", drive: 0.55, tight: 120, tone: 6000, bias: 0, level: 0, mix: 1, auto: true };

const MAX_DB = 45;
const K = 6; // curve domain: the shaper sees x in [-1, 1], the shape function sees u = x * K (flat by |u| = K, so the edge isn't a visible clip)
const CURVE_LEN = 8192;

type Shape = (u: number) => number;
const SHAPES: Record<SatType, Shape> = {
  soft: (u) => Math.tanh(u),
  // exponential knee, harder on the negative half: the classic "tube-ish" asymmetry
  tube: (u) => (u >= 0 ? 1 - Math.exp(-u) : -0.9 * (1 - Math.exp(1.3 * u))),
  // linear up to ~1, then a tight knee into a flat top
  hard: (u) => u / Math.pow(1 + Math.pow(Math.abs(u), 8), 1 / 8),
  // sharp, gated-feeling: high gain at small signals, heavy squash
  fuzz: (u) => Math.sign(u) * (1 - Math.exp(-3 * Math.abs(u))),
};

function curveFor(type: SatType, bias: number): Float32Array {
  const f = SHAPES[type];
  const b = bias * 1.4;
  const off = f(b);
  const c = new Float32Array(CURVE_LEN);
  for (let i = 0; i < CURVE_LEN; i++) {
    const x = (i / (CURVE_LEN - 1)) * 2 - 1;
    c[i] = f(x * K + b) - off; // bias shifts the operating point; the offset is removed so silence stays silent
  }
  return c;
}

/** Gain that brings the clipper's output back to the level it was fed (measured on a guitar-ish sine, -14 dBFS). */
function makeup(type: SatType, bias: number, gainDb: number): number {
  const f = SHAPES[type];
  const b = bias * 1.4;
  const off = f(b);
  const E = Math.pow(10, gainDb / 20);
  const A = 0.2;
  let inE = 0;
  let outE = 0;
  const N = 512;
  for (let i = 0; i < N; i++) {
    const s = A * Math.sin((2 * Math.PI * i) / N);
    inE += s * s;
    const y = f(Math.max(-K, Math.min(K, s * E)) + b) - off;
    outE += y * y;
  }
  return outE > 0 ? Math.sqrt(inE / outE) : 1;
}

export interface Saturator {
  input: Tone.ToneAudioNode;
  output: Tone.ToneAudioNode;
  set(p: SatParams): void;
  dispose(): void;
}

/** `oversample` trades aliasing for CPU: the Amp / Drive devices use 4x, the synth engine's tail 2x. */
export function createSaturator(init: SatParams = SAT_DEFAULTS, oversample: OverSampleType = "4x"): Saturator {
  const input = new Tone.Gain(1);
  const output = new Tone.Gain(1);
  const dry = new Tone.Gain(0);
  const wet = new Tone.Gain(1);
  const tight = new Tone.Filter({ type: "highpass", frequency: init.tight, rolloff: -12 });
  const pre = new Tone.Gain(1);
  const ws = new Tone.WaveShaper();
  ws.curve = curveFor(init.type, init.bias);
  ws.oversample = oversample;
  const dc = new Tone.Filter({ type: "highpass", frequency: 20, rolloff: -12 });
  const tone = new Tone.Filter({ type: "lowpass", frequency: init.tone, rolloff: -12 });
  const level = new Tone.Gain(1);

  input.connect(dry);
  dry.connect(output);
  input.chain(tight, pre, ws, dc, tone, level, wet, output);

  let curKey = "";
  const set = (p: SatParams) => {
    const key = `${p.type}|${p.bias}`;
    if (key !== curKey) {
      curKey = key;
      ws.curve = curveFor(p.type, p.bias);
    }
    const gainDb = p.drive * MAX_DB;
    pre.gain.rampTo(Math.pow(10, gainDb / 20) / K, 0.02);
    tight.frequency.rampTo(p.tight, 0.02);
    tone.frequency.rampTo(p.tone, 0.02);
    const trim = p.auto ? makeup(p.type, p.bias, gainDb) : 1;
    level.gain.rampTo(trim * Tone.dbToGain(p.level), 0.02);
    wet.gain.rampTo(p.mix, 0.02);
    dry.gain.rampTo(1 - p.mix, 0.02);
  };
  curKey = `${init.type}|${init.bias}`;
  set(init);

  return {
    input,
    output,
    set,
    dispose: () => [input, output, dry, wet, tight, pre, ws, dc, tone, level].forEach((n) => n.dispose()),
  };
}
