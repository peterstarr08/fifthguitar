import type { EqBand, EqType } from "./model";

export const EQ_MIN = 20;
export const EQ_MAX = 20000;
export const EQ_MAX_BANDS = 16;

/** One band (on by default). */
export const eqBand = (type: EqType, freq: number, gain = 0, q = 1, slope: EqBand["slope"] = 24): EqBand => ({ type, freq, gain, q, on: true, slope });

/** A fresh EQ has no bands at all (transparent); bands are added where they are needed. */
export const flatEq = (): EqBand[] => [];

export const isCut = (t: EqType) => t === "highpass" || t === "lowpass";
/** Types whose gain matters (the others sit on the 0 dB line). */
export const hasGain = (t: EqType) => t === "peaking" || t === "lowshelf" || t === "highshelf";

/** The band type a new band gets from where it is added: cuts at the extremes, shelves near them, bells in between. */
export function typeAt(freq: number): EqType {
  if (freq < 35) return "highpass";
  if (freq > 15000) return "lowpass";
  if (freq < 90) return "lowshelf";
  if (freq > 9000) return "highshelf";
  return "peaking";
}

/** Starting points: steep cut pairs fence in a frequency range, bells add focus. */
export const EQ_PRESETS: Record<string, () => EqBand[]> = {
  Flat: flatEq,
  "Clean low end": () => [eqBand("highpass", 80, 0, 0.7, 24)],
  "Guitar in a mix": () => [eqBand("highpass", 100, 0, 0.7, 24), eqBand("peaking", 300, -2.5, 1.2), eqBand("peaking", 2500, 2, 0.9), eqBand("lowpass", 9000, 0, 0.7, 12)],
  "Vocal presence": () => [eqBand("highpass", 90, 0, 0.7, 24), eqBand("peaking", 250, -2, 1.2), eqBand("peaking", 3000, 3, 1), eqBand("highshelf", 10000, 2)],
  "Bass only": () => [eqBand("lowpass", 250, 0, 0.7, 48)],
  "Kick / sub": () => [eqBand("highpass", 30, 0, 0.7, 24), eqBand("lowpass", 110, 0, 0.7, 48)],
  "Vocals / mids": () => [eqBand("highpass", 200, 0, 0.7, 48), eqBand("peaking", 2800, 4, 0.9), eqBand("lowpass", 5000, 0, 0.7, 48)],
  "Guitar range": () => [eqBand("highpass", 120, 0, 0.7, 48), eqBand("peaking", 1200, 3, 0.9), eqBand("lowpass", 6500, 0, 0.7, 48)],
  "Hats / highs": () => [eqBand("highpass", 6000, 0, 0.7, 48)],
  "Cut vocals (rough)": () => [eqBand("peaking", 1400, -12, 0.7), eqBand("peaking", 3000, -8, 0.9)],
  "Telephone": () => [eqBand("highpass", 400, 0, 0.7, 48), eqBand("peaking", 1500, 6, 1), eqBand("lowpass", 3200, 0, 0.7, 48)],
  "Air": () => [eqBand("highshelf", 12000, 3)],
};
