import { PITCH_MAX, PITCH_MIN, type Project } from "./model";

export const KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Semitone offsets from the key's root. "Chromatic" means no scale (nothing shaded or locked). */
export const SCALES: Record<string, number[]> = {
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  Major: [0, 2, 4, 5, 7, 9, 11],
  "Natural minor": [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Phrygian: [0, 1, 3, 5, 7, 8, 10],
  Lydian: [0, 2, 4, 6, 7, 9, 11],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  Locrian: [0, 1, 3, 5, 6, 8, 10],
  "Harmonic minor": [0, 2, 3, 5, 7, 8, 11],
  "Melodic minor": [0, 2, 3, 5, 7, 9, 11],
  "Minor pentatonic": [0, 3, 5, 7, 10],
  "Major pentatonic": [0, 2, 4, 7, 9],
  Blues: [0, 3, 5, 6, 7, 10],
};

export const scaleIntervals = (p: Pick<Project, "scale">) => SCALES[p.scale] ?? SCALES.Chromatic;
export const hasScale = (p: Pick<Project, "scale">) => p.scale !== "Chromatic" && !!SCALES[p.scale];

const mod = (n: number, m: number) => ((n % m) + m) % m;

export function inScale(p: Pick<Project, "key" | "scale">, pitch: number): boolean {
  return scaleIntervals(p).includes(mod(pitch - p.key, 12));
}

/** Nearest in-scale pitch (ties go down). Identity when no scale is set. */
export function snapToScale(p: Pick<Project, "key" | "scale">, pitch: number): number {
  if (inScale(p, pitch)) return pitch;
  for (let d = 1; d <= 6; d++) {
    if (inScale(p, pitch - d)) return pitch - d;
    if (inScale(p, pitch + d)) return pitch + d;
  }
  return pitch;
}

/** Move `steps` scale degrees up (+) or down (-) from `pitch`, clamped to the roll's range. */
export function stepInScale(p: Pick<Project, "key" | "scale">, pitch: number, steps: number): number {
  const dir = Math.sign(steps);
  let cur = pitch;
  for (let n = Math.abs(steps); n > 0; n--) {
    let next = cur + dir;
    while (next >= PITCH_MIN && next <= PITCH_MAX && !inScale(p, next)) next += dir;
    if (next < PITCH_MIN || next > PITCH_MAX) break;
    cur = next;
  }
  return cur;
}
