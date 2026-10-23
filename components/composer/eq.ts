import type { EqBand } from "./model";

export const EQ_MIN = 20;
export const EQ_MAX = 20000;

const band = (type: EqBand["type"], freq: number, gain = 0, q = 1, on = false, slope: EqBand["slope"] = 24): EqBand => ({ type, freq, gain, q, on, slope });

/** 8 bands: high-pass, low shelf, four peaking, high shelf, low-pass. Off bands are transparent. */
export const flatEq = (): EqBand[] => [
  band("highpass", 40, 0, 0.7),
  band("lowshelf", 120),
  band("peaking", 300),
  band("peaking", 900),
  band("peaking", 2500),
  band("peaking", 6000),
  band("highshelf", 10000),
  band("lowpass", 16000, 0, 0.7),
];

const make = (f: (b: EqBand[]) => void) => {
  const b = flatEq();
  f(b);
  return b;
};
const set = (b: EqBand, o: Partial<EqBand>) => Object.assign(b, o, { on: true });

/** "Isolate" presets: steep high/low-pass pairs fence in a frequency range, peaks add focus. */
export const EQ_PRESETS: Record<string, () => EqBand[]> = {
  Flat: flatEq,
  "Bass only": () => make((b) => set(b[7], { freq: 250, slope: 48 })),
  "Kick / sub": () => make((b) => { set(b[7], { freq: 110, slope: 48 }); set(b[0], { freq: 30, slope: 24 }); }),
  "Vocals / mids": () => make((b) => { set(b[0], { freq: 200, slope: 48 }); set(b[7], { freq: 5000, slope: 48 }); set(b[4], { gain: 4, freq: 2800, q: 0.9 }); }),
  "Guitar range": () => make((b) => { set(b[0], { freq: 120, slope: 48 }); set(b[7], { freq: 6500, slope: 48 }); set(b[3], { gain: 3, freq: 1200, q: 0.9 }); }),
  "Hats / highs": () => make((b) => set(b[0], { freq: 6000, slope: 48 })),
  "Cut vocals (rough)": () => make((b) => { set(b[3], { gain: -12, freq: 1400, q: 0.7 }); set(b[4], { gain: -8, freq: 3000, q: 0.9 }); }),
  "Drop the bass": () => make((b) => set(b[0], { freq: 200, slope: 24 })),
};
