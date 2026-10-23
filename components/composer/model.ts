// Project data model. Time is in ticks (PPQ per quarter note) so tempo changes never move notes.

export const PPQ = 480;
export const GUTTER = 84; // px of key/label gutter shared by the roll and the lanes under it

export interface Note {
  id: number;
  tick: number;
  dur: number;
  pitch: number; // MIDI number; for drum tracks one of DRUM_ROWS[].pitch
  vel: number; // 1..127
  glide?: boolean; // slide into the next note's pitch over this note's length
}

export type TrackKind = "guitar" | "synth" | "bass" | "drums" | "audio";

export type EqType = "highpass" | "lowshelf" | "peaking" | "highshelf" | "lowpass";
export interface EqBand {
  type: EqType;
  freq: number; // Hz
  gain: number; // dB (shelf/peaking only)
  q: number;
  slope: 12 | 24 | 48; // dB/oct, highpass/lowpass only
  on: boolean;
}

/** An imported song. The decoded buffer lives in audio.ts; `key` is its content hash. */
export interface AudioInfo {
  key: string;
  file: string;
  start: number; // seconds into the song that land on timeline tick 0 (negative = song starts after bar 1)
  bpm: number; // the song's own tempo; playback rate is project tempo / bpm
  stem?: "drums" | "bass" | "other" | "vocals"; // set when this track is one stem of a split song
  of?: string; // content key of the song it was split from
}

export interface YouTubeRef {
  id: string;
  start: number;
  bpm: number;
  vol: number; // 0..100
}

export interface Track {
  id: number;
  name: string;
  kind: TrackKind;
  preset: string;
  color: string;
  vol: number; // dB, -40..+6
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  notes: Note[];
  audio?: AudioInfo; // kind === "audio" only
  eq?: EqBand[];
  eqSolo?: number; // index of the band being auditioned, if any
  duck?: number; // sidechain ducking depth on every kick, 0..1 (off when 0/undefined)
  fx?: string; // insert-effect preset name (see instruments.ts FX_PRESETS)
  hidden?: boolean; // not drawn on the roll (the sound is unaffected)
}

export interface Project {
  name: string;
  key: number; // tonic pitch class 0..11
  scale: string; // key into SCALES; "Chromatic" = none
  youtube?: YouTubeRef;
  tempo: number;
  beatsPerBar: number;
  beatUnit: 4 | 8;
  bars: number;
  tracks: Track[];
}

export const DRUM_ROWS = [
  { pitch: 49, name: "Crash" },
  { pitch: 46, name: "Open hat" },
  { pitch: 42, name: "Hat" },
  { pitch: 45, name: "Tom" },
  { pitch: 37, name: "Rim" },
  { pitch: 39, name: "Clap" },
  { pitch: 38, name: "Snare" },
  { pitch: 36, name: "Kick" },
] as const;

export const PITCH_MAX = 96; // C7
export const PITCH_MIN = 24; // C1

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const noteName = (p: number) => NAMES[p % 12] + (Math.floor(p / 12) - 1);
export const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);

export const beatTicks = (p: Project) => (PPQ * 4) / p.beatUnit;
export const barTicks = (p: Project) => beatTicks(p) * p.beatsPerBar;
export const totalTicks = (p: Project) => barTicks(p) * p.bars;

export const GRIDS = [
  { label: "Bar", div: 0 },
  { label: "1/4", div: 1 },
  { label: "1/8", div: 2 },
  { label: "1/16", div: 4 },
  { label: "1/32", div: 8 },
  { label: "1/8T", div: 3 },
  { label: "1/16T", div: 6 },
] as const;

/** Grid size in ticks for a GRIDS entry (div = subdivisions of a quarter note). */
export const gridTicks = (p: Project, div: number) => (div === 0 ? barTicks(p) : PPQ / div);

export const COLORS = ["#6ee7c2", "#ff9470", "#8ab4ff", "#f2c14e", "#c79bff", "#ff7fa8"];

let nextId = 1;
export const newId = () => nextId++;
/** Keep ids unique after loading a saved project. */
export const bumpIdPast = (n: number) => {
  if (n >= nextId) nextId = n + 1;
};

export function defaultProject(): Project {
  const mk = (name: string, kind: TrackKind, preset: string, color: string, vol = -6): Track => ({
    id: newId(),
    name,
    kind,
    preset,
    color,
    vol,
    pan: 0,
    mute: false,
    solo: false,
    notes: [],
  });
  return {
    name: "Untitled",
    key: 0,
    scale: "Chromatic",
    tempo: 100,
    beatsPerBar: 4,
    beatUnit: 4,
    bars: 8,
    tracks: [
      mk("Guitar 1", "guitar", "Clean Electric", COLORS[0]),
      mk("Guitar 2", "guitar", "Nylon", COLORS[1]),
      mk("Synth", "synth", "Trap Pluck", COLORS[2], -10),
      mk("Bass", "bass", "808 Sub", COLORS[3], -4),
      mk("Drums", "drums", "Trap Kit", COLORS[4], -5),
    ],
  };
}
