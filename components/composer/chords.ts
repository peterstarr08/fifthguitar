import { PITCH_MAX, PITCH_MIN, type Project, type TrackKind } from "./model";
import { KEY_NAMES, SCALES, scaleIntervals } from "./scales";

export interface Chord {
  root: number; // pitch class 0..11
  intervals: number[]; // semitones above the root, ascending
  bass?: number; // slash-chord bass pitch class
  name: string;
}

const QUALITIES: [string, number[]][] = [
  // longest names first so "maj7" isn't read as "m" + "aj7"
  ["maj13", [0, 4, 7, 11, 14, 21]],
  ["maj9", [0, 4, 7, 11, 14]],
  ["maj7", [0, 4, 7, 11]],
  ["M7", [0, 4, 7, 11]],
  ["mMaj7", [0, 3, 7, 11]],
  ["m7b5", [0, 3, 6, 10]],
  ["min13", [0, 3, 7, 10, 14, 21]],
  ["min11", [0, 3, 7, 10, 14, 17]],
  ["min9", [0, 3, 7, 10, 14]],
  ["min7", [0, 3, 7, 10]],
  ["m13", [0, 3, 7, 10, 14, 21]],
  ["m11", [0, 3, 7, 10, 14, 17]],
  ["m9", [0, 3, 7, 10, 14]],
  ["m7", [0, 3, 7, 10]],
  ["m6", [0, 3, 7, 9]],
  ["min", [0, 3, 7]],
  ["dim7", [0, 3, 6, 9]],
  ["dim", [0, 3, 6]],
  ["aug", [0, 4, 8]],
  ["sus2", [0, 2, 7]],
  ["sus4", [0, 5, 7]],
  ["add9", [0, 4, 7, 14]],
  ["13", [0, 4, 7, 10, 14, 21]],
  ["11", [0, 4, 7, 10, 14, 17]],
  ["9", [0, 4, 7, 10, 14]],
  ["7", [0, 4, 7, 10]],
  ["6", [0, 4, 7, 9]],
  ["5", [0, 7]],
  ["m", [0, 3, 7]],
  ["-", [0, 3, 7]],
  ["", [0, 4, 7]],
];

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function pitchClass(s: string): number | null {
  const m = s.match(/^([A-Ga-g])([#b♯♭]?)$/);
  if (!m) return null;
  return (LETTER[m[1].toUpperCase()] + (m[2] === "#" || m[2] === "♯" ? 1 : m[2] ? -1 : 0) + 12) % 12;
}

/** Parse symbols like Em9, F#m7b5, Cmaj7, Bb, Dsus4, A/C#, G5. Returns null if unrecognised. */
export function parseChord(text: string): Chord | null {
  const t = text.trim();
  if (!t) return null;
  const [main, slash] = t.split("/");
  const m = main.match(/^([A-Ga-g][#b♯♭]?)(.*)$/);
  if (!m) return null;
  const root = pitchClass(m[1]);
  if (root === null) return null;
  const q = QUALITIES.find(([name]) => name === m[2]);
  if (!q) return null;
  let bass: number | undefined;
  if (slash !== undefined) {
    const b = pitchClass(slash.trim());
    if (b === null) return null;
    bass = b;
  }
  return { root, intervals: q[1], bass, name: t[0].toUpperCase() + t.slice(1) };
}

const NAMES: [string, number[]][] = [
  ["", [0, 4, 7]],
  ["m", [0, 3, 7]],
  ["dim", [0, 3, 6]],
  ["aug", [0, 4, 8]],
  ["maj7", [0, 4, 7, 11]],
  ["7", [0, 4, 7, 10]],
  ["m7", [0, 3, 7, 10]],
  ["m7b5", [0, 3, 6, 10]],
  ["dim7", [0, 3, 6, 9]],
  ["mMaj7", [0, 3, 7, 11]],
];
const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export interface Degree {
  roman: string;
  chord: Chord;
}

/** Diatonic triads (or 7ths) built by stacking thirds on each degree of the project's key/scale. */
export function degreeChords(p: Pick<Project, "key" | "scale">, sevenths: boolean): Degree[] {
  const sc = scaleIntervals(p);
  if (sc.length !== 7) return [];
  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
  return sc.map((_, d) => {
    const at = (k: number) => sc[(d + k) % 7] + (d + k >= 7 ? 12 : 0) - sc[d];
    const intervals = (sevenths ? [0, 2, 4, 6] : [0, 2, 4]).map(at);
    const rootPc = (p.key + sc[d]) % 12;
    const q = NAMES.find(([, iv]) => same(iv, intervals));
    const minor = q ? q[0].startsWith("m") || q[0].startsWith("dim") : false;
    const roman = minor ? ROMAN[d].toLowerCase() : ROMAN[d];
    return {
      roman: roman + (q?.[0].startsWith("dim") ? "°" : ""),
      chord: { root: rootPc, intervals, name: KEY_NAMES[rootPc] + (q ? q[0] : "") },
    };
  });
}

/** Register each instrument family's chord roots sit in (MIDI): guitars low, synths mid, bass low. */
const ROOT_RANGE: Record<TrackKind, [number, number]> = {
  guitar: [40, 51],
  synth: [48, 59],
  bass: [28, 39],
  drums: [48, 59],
  audio: [48, 59],
};

/** Chord tones as MIDI pitches, ascending, after octave shift and inversion. */
export function voiceChord(c: Chord, kind: TrackKind, octave = 0, inversion = 0): number[] {
  const [lo] = ROOT_RANGE[kind];
  let root = c.root;
  while (root < lo) root += 12;
  root += 12 * octave;
  let pitches = c.intervals.map((i) => root + i);
  for (let n = 0; n < inversion; n++) {
    const first = pitches.shift()!;
    pitches.push(first + 12);
  }
  if (c.bass !== undefined) {
    let b = c.bass;
    while (b < Math.min(...pitches) - 12) b += 12;
    while (b >= Math.min(...pitches)) b -= 12;
    pitches = [b, ...pitches];
  }
  return pitches.map((p) => Math.max(PITCH_MIN, Math.min(PITCH_MAX, p)));
}

export { SCALES };
