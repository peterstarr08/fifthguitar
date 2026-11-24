import { GM_PADS, noteName } from "./model";

/** Keyboard player: physical key -> semitones above the base C. Lower row Z..; (S D G H J are the sharps), upper row Q..P (2 3 5 6 7 9 0). */
const LOWER = ["KeyZ", "KeyS", "KeyX", "KeyD", "KeyC", "KeyV", "KeyG", "KeyB", "KeyH", "KeyN", "KeyJ", "KeyM", "Comma", "KeyL", "Period", "Semicolon", "Slash"];
const UPPER = ["KeyQ", "Digit2", "KeyW", "Digit3", "KeyE", "KeyR", "Digit5", "KeyT", "Digit6", "KeyY", "Digit7", "KeyU", "KeyI", "Digit9", "KeyO", "Digit0", "KeyP"];
export const KEYS_MAP: Record<string, number> = Object.fromEntries([...LOWER.map((c, i) => [c, i]), ...UPPER.map((c, i) => [c, 12 + i])]);

/** Printed label of a key code ("KeyZ" -> "Z", "Comma" -> ","). */
export const keyLabel = (code: string) => (code.startsWith("Key") ? code.slice(3) : code.startsWith("Digit") ? code.slice(5) : ({ Comma: ",", Period: ".", Semicolon: ";", Slash: "/" } as Record<string, string>)[code] ?? code);

/** The letter that plays `pitch` with the lower row starting on `base` (a MIDI C), or null when it is out of reach. */
export function pitchKeyLabel(pitch: number, base: number): string | null {
  const d = pitch - base;
  if (d < 0 || d > 28) return null;
  return keyLabel(d >= 12 ? UPPER[d - 12] : LOWER[d]);
}

/** Drum keys: the home row is a finger-drumming pad (A kick .. K crash), the Z row repeats it. Values are DRUM_ROWS pitches. */
const DRUM_ORDER = [36, 38, 39, 42, 46, 45, 37, 49]; // kick, snare, clap, hat, open hat, tom, rim, crash
const DRUM_HOME = ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK"];
const DRUM_ALT = ["KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma"];
const DRUM_TOP = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI"]; // a second copy above the home row: alternate hands for drills
export const DRUM_KEYS: Record<string, number> = Object.fromEntries([
  ...DRUM_HOME.map((c, i) => [c, DRUM_ORDER[i]]),
  ...DRUM_ALT.map((c, i) => [c, DRUM_ORDER[i]]),
  ...DRUM_TOP.map((c, i) => [c, DRUM_ORDER[i]]),
]);
/** drum pitch -> the home-row letter shown on the roll */
export const DRUM_KEY_LABEL: Record<number, string> = Object.fromEntries(DRUM_ORDER.map((p, i) => [p, keyLabel(DRUM_HOME[i])]));
export const drumName = (pitch: number) => GM_PADS.find((p) => p.note === pitch)?.name ?? `Note ${pitch}`;

// ---- chord naming ----

const PC = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** Interval sets (semitones above the root, sorted) and the suffix they get. Earlier entries win ties. */
const CHORDS: [number[], string][] = [
  [[0, 4, 7], ""],
  [[0, 3, 7], "m"],
  [[0, 4, 7, 10], "7"],
  [[0, 4, 7, 11], "maj7"],
  [[0, 3, 7, 10], "m7"],
  [[0, 3, 6], "dim"],
  [[0, 4, 8], "aug"],
  [[0, 2, 7], "sus2"],
  [[0, 5, 7], "sus4"],
  [[0, 3, 6, 10], "m7b5"],
  [[0, 3, 6, 9], "dim7"],
  [[0, 3, 7, 11], "mMaj7"],
  [[0, 4, 7, 9], "6"],
  [[0, 3, 7, 9], "m6"],
  [[0, 2, 4, 7], "add9"],
  [[0, 2, 3, 7], "madd9"],
  [[0, 2, 4, 7, 10], "9"],
  [[0, 2, 4, 7, 11], "maj9"],
  [[0, 2, 3, 7, 10], "m9"],
  [[0, 7], "5"],
];

/**
 * Name the chord a set of held pitches spells ("Cmaj7", "Am/C"), or null when it isn't a chord we know (or fewer than two notes).
 * The lowest note is preferred as the root; when only another root fits the name gets a slash bass.
 */
export function chordName(pitches: number[]): string | null {
  if (pitches.length < 2) return null;
  const bass = Math.min(...pitches);
  const pcs = [...new Set(pitches.map((p) => p % 12))];
  const exact = (root: number) => {
    const set = pcs.map((pc) => (pc - root + 12) % 12).sort((a, b) => a - b);
    const hit = CHORDS.find(([iv]) => {
      const s = [...new Set(iv.map((x) => x % 12))].sort((a, b) => a - b);
      return s.length === set.length && s.every((x, i) => x === set[i]);
    });
    return hit ? PC[root] + hit[1] : null;
  };
  const b = bass % 12;
  const direct = exact(b);
  if (direct) return direct;
  for (const pc of pcs) {
    if (pc === b) continue;
    const n = exact(pc);
    if (n) return `${n}/${PC[b]}`;
  }
  return null;
}

/** "C3 E3 G3" for the readout, lowest first. */
export const noteList = (pitches: number[]) => [...pitches].sort((a, b) => a - b).map(noteName).join(" ");
