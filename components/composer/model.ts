import type { Attack } from "./sampler";
import type { Patch } from "./synth";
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
  bend?: BendPoint[]; // pitch curve over the note (guitar / bass samples only), piecewise linear, holds its last value
  vib?: boolean; // vibrato (delayed, fades in)
  pm?: boolean; // palm mute: darker, short release (guitar / bass samples only)
  str?: number; // tab string, 1 = highest (as printed in a tab); with `fret` it is the exact position from a Guitar Pro file
  fret?: number; // fret as printed in the tab, counted from the capo (0 = open / the capo itself)
  dead?: boolean; // dead (muted, x) note: a percussive scratch, not a pitch
  item?: number; // id of the MIDI item that owns this note (items may overlap, so range alone is ambiguous)
  leg?: boolean; // hammer-on / pull-off / slur destination: played without a pick (see Attack in sampler.ts)
  grace?: "before" | "on"; // grace note: before = acciaccatura (steals from the previous note), on = appoggiatura (steals from the next)
}

/** One point of a bend: `t` is 0..1 of the note's length, `semis` the pitch offset in semitones. */
export interface BendPoint {
  t: number;
  semis: number;
}

/** Bends the B key cycles through (none first). The curve is what the engine plays, the label what the toast says. */
export const BEND_PRESETS: { label: string; curve: BendPoint[] | undefined }[] = [
  { label: "No bend", curve: undefined },
  { label: "Bend ½", curve: [{ t: 0, semis: 0 }, { t: 0.3, semis: 0.5 }] },
  { label: "Bend 1", curve: [{ t: 0, semis: 0 }, { t: 0.3, semis: 1 }] },
  { label: "Bend 1½", curve: [{ t: 0, semis: 0 }, { t: 0.3, semis: 1.5 }] },
  { label: "Bend 2", curve: [{ t: 0, semis: 0 }, { t: 0.3, semis: 2 }] },
  { label: "Bend 1 and release", curve: [{ t: 0, semis: 0 }, { t: 0.25, semis: 1 }, { t: 0.55, semis: 1 }, { t: 0.85, semis: 0 }] },
  { label: "Pre-bend 1 and release", curve: [{ t: 0, semis: 1 }, { t: 0.4, semis: 1 }, { t: 0.7, semis: 0 }] },
];

/** Same curve? (used to find which preset a note is on, and to drop the field when it is "No bend") */
export const sameBend = (a: BendPoint[] | undefined, b: BendPoint[] | undefined) =>
  !a || !b ? !a === !b : a.length === b.length && a.every((p, i) => p.t === b[i].t && p.semis === b[i].semis);

/** One drum's sound tweaks: `tune` in semitones, `decay` a length multiplier, `level` in dB; cymbals also `layers` (metal voices played together, 1-4) and `spread` (frequency ratio between layers). */
export interface DrumTweak {
  tune?: number;
  decay?: number;
  level?: number;
  layers?: number;
  spread?: number;
}

/** What instrument a track carries: its MIDI makes sound through it. "none" = an empty / audio-only track (MIDI on it is silent). */
export type TrackKind = "guitar" | "synth" | "bass" | "drums" | "none";

export type EqType = "highpass" | "lowshelf" | "peaking" | "highshelf" | "lowpass" | "notch" | "bandpass";
/** One band of a track's EQ (`Track.eq`, any number of them, edited in the rig's EQ device). */
export interface EqBand {
  type: EqType;
  freq: number; // Hz
  gain: number; // dB (shelf/peaking only)
  q: number;
  slope: 12 | 24 | 36 | 48; // dB/oct, highpass/lowpass only (2, 4, 6 or 8 poles)
  on: boolean;
}

/** An imported audio file. The decoded buffer lives in audio.ts (keyed by `key`, the content hash); clips on any track refer to it by `Clip.src`. */
export interface Source {
  key: string;
  file: string;
  start: number; // seconds of the file the detected / chosen downbeat sits at (used to align it when its tempo or start is edited)
  bpm: number; // the file's own tempo; playback rate is project tempo / bpm
  stem?: "drums" | "bass" | "other" | "vocals"; // set when this is one stem of a split song
  of?: string; // content key of the song it was split from
}

/** The old per-track song (before tracks became generic containers); only read when opening an old project. */
export interface LegacyAudio {
  key: string;
  file: string;
  start: number;
  bpm: number;
  stem?: Source["stem"];
  of?: string;
  clips?: Omit<Clip, "src">[];
}

/** A piece of an imported file, placed on a track's timeline. */
export interface Clip {
  id: number;
  src: string; // key of the file it plays (Project.sources)
  tick: number; // timeline position of the clip's start
  off: number; // seconds into the source where it starts
  len: number; // seconds of source it plays (0 = to the end of the source, resolved once the file is decoded)
  gain: number; // linear, 1 = unity
  fadeIn: number; // seconds of source
  fadeOut: number;
  shape?: FadeShape; // curve of the fades (default linear; overlaps always crossfade equal-power)
}

/** Fade curve: linear, equal-power (what a crossfade of unrelated material wants) or an S-curve. */
export type FadeShape = "lin" | "eq" | "smooth";
export const FADE_SHAPES: { id: FadeShape; label: string }[] = [
  { id: "lin", label: "Linear" },
  { id: "eq", label: "Equal power" },
  { id: "smooth", label: "S-curve" },
];
/** Gain 0..1 for progress x (0..1) of a rising fade; a falling fade is `fadeCurve(shape, 1 - x)`. */
export function fadeCurve(shape: FadeShape | undefined, x: number): number {
  const v = Math.max(0, Math.min(1, x));
  if (shape === "eq") return Math.sin((v * Math.PI) / 2);
  if (shape === "smooth") return v * v * (3 - 2 * v);
  return v;
}

/**
 * A MIDI item (Reaper-style): a box on the timeline that owns the notes inside it. Moving it moves them, its fades / gain scale
 * their velocity, and a note never sounds past its end. Items on one track may overlap (each note is tagged with its owner). Resizing never forgets notes: when the
 * item is made shorter, the notes it no longer covers are parked in `hid` (relative to the item's start, not on the track, so
 * they take no room) and come back when it is stretched again. Longer than its content (`src`), the content repeats from the start
 * (`loop`, on unless `false`). `fit` (auto length) makes the item follow its notes in whole bars; resizing by hand turns it off.
 */
export interface Item {
  id: number;
  tick: number;
  len: number; // ticks
  gain: number; // linear velocity multiplier, 1 = unchanged
  fadeIn: number; // ticks
  fadeOut: number;
  shape?: FadeShape;
  name?: string;
  src?: number; // length of the content in ticks (absent = len)
  loop?: boolean; // repeat the content when len > src (default on)
  fit?: boolean; // auto length: len = src = the notes' extent rounded up to whole bars
  hid?: Note[]; // notes cut off by shortening the item (tick relative to the item's start); restored when it grows back
}

/** Length of an item's content in ticks. */
export const srcLen = (it: Item) => it.src ?? it.len;
/** Ticks an item holds on its track: just its length (hidden notes don't reserve any room). */
export const itemSpan = (it: Item) => it.len;

/** The item that owns a note starting at `tick` (items sorted by tick), or undefined. */
export function itemAt(items: Item[], tick: number): Item | undefined {
  for (const it of items) if (tick >= it.tick && tick < it.tick + itemSpan(it)) return it;
  return undefined;
}

/** The item that owns a note: the one it is tagged with, else the item whose range holds its start (older projects). */
export function ownerOf(items: Item[], n: Note): Item | undefined {
  if (n.item !== undefined) {
    for (const it of items) if (it.id === n.item) return it;
  }
  let hit: Item | undefined;
  for (const it of items) if (n.tick >= it.tick && n.tick < it.tick + itemSpan(it)) hit = it; // topmost = last
  return hit;
}

/** The notes of a track as they actually sound: notes in a trimmed item's silent tail dropped, lengths clipped to the item, loops expanded. */
export function playedNotes(t: Track): Note[] {
  const items = t.items;
  if (!items?.length) return t.notes;
  const out: Note[] = [];
  for (const n of t.notes) {
    const own = ownerOf(items, n);
    if (own && n.tick >= own.tick + own.len) continue;
    out.push(own ? { ...n, dur: Math.max(1, Math.min(n.dur, own.tick + own.len - n.tick)) } : n);
  }
  for (const it of items) {
    const s = srcLen(it);
    if (it.loop === false || it.len <= s) continue;
    const base = t.notes.filter((n) => n.tick >= it.tick && n.tick < it.tick + s && ownerOf(items, n) === it);
    for (let k = 1; it.tick + k * s < it.tick + it.len && k < 512; k++) {
      for (const n of base) {
        const tick = n.tick + k * s;
        if (tick < it.tick + it.len) out.push({ ...n, tick, dur: Math.max(1, Math.min(n.dur, it.tick + it.len - tick)) });
      }
    }
  }
  return out.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

/** Velocity multiplier (0..~2) an item applies to a note starting at `tick`: its gain times the fade in / out. */
export function itemFactor(it: Item, tick: number): number {
  let f = it.gain;
  const pos = tick - it.tick;
  const rem = it.tick + it.len - tick;
  if (it.fadeIn > 0 && pos < it.fadeIn) f *= fadeCurve(it.shape, pos / it.fadeIn);
  if (it.fadeOut > 0 && rem < it.fadeOut) f *= fadeCurve(it.shape, rem / it.fadeOut);
  return f;
}

/**
 * Clips as they actually play: where two clips on a track overlap, the earlier fades out and the later fades in over the
 * overlap (an automatic crossfade, equal power). `xIn` / `xOut` mark a fade that came from an overlap.
 */
export interface PlayClip extends Clip {
  xIn: boolean;
  xOut: boolean;
}
export function withCrossfades(clips: Clip[], tpsOf: (c: Clip) => number): PlayClip[] {
  const out: PlayClip[] = clips.map((c) => ({ ...c, xIn: false, xOut: false }));
  const end = (c: Clip) => c.tick + c.len * tpsOf(c);
  for (const b of out) {
    for (const a of out) {
      if (a === b || a.tick >= b.tick || end(a) <= b.tick || end(b) <= end(a)) continue; // not a partial overlap with `a` first
      const ov = (end(a) - b.tick) / tpsOf(a); // seconds of source (a's) that overlap b
      if (ov > a.fadeOut) {
        a.fadeOut = Math.min(ov, a.len);
        a.xOut = true;
      }
      const ovB = (end(a) - b.tick) / tpsOf(b);
      if (ovB > b.fadeIn) {
        b.fadeIn = Math.min(ovB, b.len);
        b.xIn = true;
      }
    }
  }
  return out;
}

/** Timeline ticks per second of source (the file's own tempo, not the project's). */
export const ticksPerSec = (a: { bpm: number }) => (a.bpm * PPQ) / 60;

/** The track's clips (empty when it has none). */
export const clipsOf = (t: Track): Clip[] => t.clips ?? [];

/** Ticks per source second for one clip (its source's tempo); the project tempo if the source is unknown. */
export const clipTps = (p: Project, c: Clip) => ticksPerSec(p.sources?.[c.src] ?? { bpm: p.tempo });

/**
 * Bring an old project up to date: `kind: "audio"` tracks with `audio` become ordinary tracks holding clips of a source in
 * `Project.sources` (no instrument). A song that had no explicit clips becomes one clip whose length 0 means "to the end of the
 * file" and is fixed up when the file is decoded (`resolveClips`). Safe to run on a current project (does nothing).
 */
export function migrateProject(p: Project): Project {
  p.sources = p.sources ?? {};
  // items saved while "kept silent tails" lived in the track's notes: park those notes in the item (`hid`)
  for (const t of p.tracks) {
    for (const it of t.items ?? []) {
      if (srcLen(it) <= it.len) continue;
      const tail = t.notes.filter((n) => n.tick >= it.tick + it.len && n.tick < it.tick + srcLen(it));
      if (!tail.length) continue;
      it.hid = [...(it.hid ?? []), ...tail.map((n) => ({ ...n, tick: n.tick - it.tick }))];
      t.notes = t.notes.filter((n) => !tail.includes(n));
    }
  }
  // ids from a saved file may be higher than this session's counter: never hand them out again
  for (const t of p.tracks as (Track & { audio?: LegacyAudio })[]) {
    bumpIdPast(t.id);
    t.notes?.forEach((n) => bumpIdPast(n.id));
    t.items?.forEach((i) => bumpIdPast(i.id));
    t.chain?.forEach((d) => bumpIdPast(d.id));
    t.clips?.forEach((c) => bumpIdPast(c.id));
    t.audio?.clips?.forEach((c) => bumpIdPast(c.id));
  }
  for (const t of p.tracks as (Track & { audio?: LegacyAudio })[]) {
    if ((t.kind as string) === "audio") t.kind = "none";
    const a = t.audio;
    if (!a) continue;
    p.sources[a.key] = { key: a.key, file: a.file, start: a.start ?? 0, bpm: a.bpm, stem: a.stem, of: a.of };
    const tps = ticksPerSec(a);
    t.clips = a.clips
      ? a.clips.map((c) => ({ ...c, src: a.key }))
      : [{ id: newId(), src: a.key, tick: a.start < 0 ? -a.start * tps : 0, off: Math.max(0, a.start), len: 0, gain: 1, fadeIn: 0, fadeOut: 0 }];
    delete t.audio;
    if (!t.preset) t.preset = "";
  }
  return p;
}

/** A file just finished decoding: give clips that were saved as "whole file" their real length. */
export function resolveClips(p: Project, key: string, duration: number) {
  for (const t of p.tracks) for (const c of t.clips ?? []) if (c.src === key && c.len === 0) c.len = Math.max(0, duration - c.off);
}

export interface YouTubeRef {
  id: string;
  start: number;
  bpm: number;
  vol: number; // 0..100
}

/**
 * One block in a track's rig (Axe-FX / Ableton-style device). Order in the chain = order the sound passes through them:
 * source (the instrument, always dry) -> devices -> channel. All processing lives here; voices add no effects of their own.
 */
export type FxType = "eq" | "comp" | "amp" | "cab" | "drive" | "filter" | "chorus" | "phaser" | "delay" | "reverb" | "widen" | "autofilter" | "duck";
export interface FxDevice {
  id: number;
  type: FxType;
  on: boolean; // false = bypassed
  p: Record<string, number>; // parameter values by key (see FX_DEFS in fxchain.ts); an "eq" device uses Track.eq instead
  /** Put there by the instrument preset (`presetChain` in rig.ts); swapped for the new preset's devices on a preset change until you edit it. */
  from?: "preset";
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
  /** MIDI items (see `Item`). Absent = the notes are one implicit region, nothing is clipped; the first item edit makes them real. */
  items?: Item[];
  /** Audio clips on this track (they always play, whatever the instrument). */
  clips?: Clip[];
  eq?: EqBand[];
  eqSolo?: number; // index of the band being auditioned, if any
  kit?: string; // which General MIDI soundfont the sampled sound comes from ("MusyngKite" default | "FluidR3_GM" | "FatBoy"); see SOUND_KITS in instruments.ts
  /** Drum sound tweaks per pad (key = the pad's note); a missing field is the kit's default. */
  drums?: Record<number, DrumTweak>;
  /** The drum rack's pads (note -> sound). Absent = the General MIDI set (`GM_PADS`); the first edit makes a copy. */
  pads?: Pad[];
  /** "My Kit": drums replaced by the user's own sample files (key = drum pitch; the audio lives in IndexedDB). */
  drumSamples?: Record<number, { key: string; name: string }>;
  synth?: { base: string; patch: Patch }; // edited copy of the synth-engine preset `base` (ignored once the track's preset changes)
  /** The effect chain (source -> chain -> channel). Absent = derived from the instrument preset (`presetChain`) plus a trailing EQ; the first edit makes it real. */
  chain?: FxDevice[];
  hidden?: boolean; // not drawn on the roll (the sound is unaffected)
  tuning?: number[]; // open-string MIDI pitches, highest string first (tab order); default by kind, see fretting.ts
  capo?: number; // capo fret, 0 / undefined = none
  attack?: Attack; // how plucked guitar / bass notes start (absent = ATTACK_DEFAULTS)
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
  /** The imported audio files clips refer to, by content key. Absent in old projects until `migrateProject` runs. */
  sources?: Record<string, Source>;
  /** Master section. Absent = defaults (see MIX_DEFAULT). */
  mix?: Mix;
  /** Rig format version: absent = saved before sources were made dry (see `migrateRig` in rig.ts). */
  rigV?: number;
}

export interface Mix {
  master: number; // dB
}
export const MIX_DEFAULT: Mix = { master: 0 };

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

/** The drum sounds a pad can trigger (each is one voice of the kit: synthesised or sampled). */
export type DrumSound = "kick" | "snare" | "clap" | "rim" | "hat" | "ohat" | "crash" | "tom";
export const DRUM_SOUNDS: { id: DrumSound; label: string }[] = [
  { id: "kick", label: "Kick" },
  { id: "snare", label: "Snare" },
  { id: "clap", label: "Clap" },
  { id: "rim", label: "Side stick" },
  { id: "hat", label: "Closed hat" },
  { id: "ohat", label: "Open hat" },
  { id: "crash", label: "Cymbal" },
  { id: "tom", label: "Tom" },
];
/** The note each sound has always used (what the voices switch on internally, and what old projects store). */
export const DRUM_CANON: Record<DrumSound, number> = { kick: 36, snare: 38, clap: 39, rim: 37, hat: 42, ohat: 46, crash: 49, tom: 45 };

/**
 * One pad of a drum rack: a MIDI note that plays `sound`. `tune` (semitones), `level` (dB) and `decay` (a multiplier) shape it,
 * so e.g. six tom notes are one tom sound at six pitches. Convention: General MIDI percussion map (channel 10).
 */
export interface Pad {
  note: number;
  name: string;
  sound: DrumSound;
  tune?: number;
  level?: number;
  decay?: number;
}

/** The default pads, top to bottom as the roll shows them: General MIDI percussion notes 35-57 (the ones a drum kit needs). */
export const GM_PADS: Pad[] = [
  { note: 57, name: "Crash 2", sound: "crash", tune: 3 },
  { note: 49, name: "Crash", sound: "crash" },
  { note: 51, name: "Ride", sound: "crash", tune: 5, decay: 0.4, level: -5 },
  { note: 46, name: "Open hat", sound: "ohat" },
  { note: 44, name: "Pedal hat", sound: "hat", level: -6, decay: 0.8 },
  { note: 42, name: "Hat", sound: "hat" },
  { note: 50, name: "Tom hi", sound: "tom", tune: 7 },
  { note: 48, name: "Tom hm", sound: "tom", tune: 5 },
  { note: 47, name: "Tom lm", sound: "tom", tune: 3 },
  { note: 45, name: "Tom", sound: "tom" },
  { note: 43, name: "Floor hi", sound: "tom", tune: -3 },
  { note: 41, name: "Floor lo", sound: "tom", tune: -5 },
  { note: 37, name: "Rim", sound: "rim" },
  { note: 39, name: "Clap", sound: "clap" },
  { note: 40, name: "E. snare", sound: "snare", tune: 1.5, level: -1 },
  { note: 38, name: "Snare", sound: "snare" },
  { note: 35, name: "Kick 2", sound: "kick", tune: -2 },
  { note: 36, name: "Kick", sound: "kick" },
];
export const GM_NOTES = new Set(GM_PADS.map((p) => p.note));

/** The track's pads (the General MIDI set until it is edited). */
export const padsOf = (t: Track): Pad[] => t.pads ?? GM_PADS;
/** The pad a note plays, if any. */
export const padFor = (pads: Pad[], note: number): Pad | undefined => pads.find((p) => p.note === note);

/** One row of the drum roll: a pad, or (no `sound`) a note that is in the track but has no pad, so it is never hidden. */
export interface DrumRow {
  note: number;
  name: string;
  sound?: DrumSound;
}
export const drumRowsOf = (t: Track): DrumRow[] => {
  const pads = padsOf(t);
  const rows: DrumRow[] = pads.map((p) => ({ note: p.note, name: p.name, sound: p.sound }));
  const have = new Set(pads.map((p) => p.note));
  const extra = new Set<number>();
  for (const n of t.notes) if (!have.has(n.pitch)) extra.add(n.pitch);
  for (const note of [...extra].sort((a, b) => b - a)) rows.push({ note, name: `Note ${note}` });
  return rows;
};
/** The rows of the active drum track, kept current by the store (the roll and the lanes read it every frame). */
export const drumRows: { list: DrumRow[] } = { list: GM_PADS.map((p) => ({ note: p.note, name: p.name, sound: p.sound })) };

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
  { label: "1/1", div: 0.25 },
  { label: "1/2", div: 0.5 },
  { label: "1/4", div: 1 },
  { label: "1/8", div: 2 },
  { label: "1/16", div: 4 },
  { label: "1/32", div: 8 },
  { label: "1/2T", div: 0.75 },
  { label: "1/4T", div: 1.5 },
  { label: "1/8T", div: 3 },
  { label: "1/16T", div: 6 },
  { label: "1/32T", div: 12 },
] as const;

/** The note lengths you can add, with the number key that picks each one (6 = 1/16, 3 = 1/32). */
export const NOTE_LENGTHS = [
  { div: 1, label: "Whole", key: "1" },
  { div: 2, label: "Half", key: "2" },
  { div: 4, label: "Quarter", key: "4" },
  { div: 8, label: "1/8", key: "8" },
  { div: 16, label: "1/16", key: "6" },
  { div: 32, label: "1/32", key: "3" },
] as const;

/** Ticks in a note of this length (div: 1 whole, 2 half, 4 quarter ...); a triplet is two thirds as long. */
export const noteTicks = (div: number, triplet: boolean) => ((PPQ * 4) / div) * (triplet ? 2 / 3 : 1);

export const lengthLabel = (div: number, triplet: boolean) => `${NOTE_LENGTHS.find((l) => l.div === div)?.label ?? `1/${div}`}${triplet ? " triplet" : ""}`;

/** Label for a length in ticks: a plain / triplet note name when it matches one, else beats. */
export const ticksLabel = (ticks: number) => {
  for (const l of NOTE_LENGTHS) {
    for (const tr of [false, true]) if (Math.abs(noteTicks(l.div, tr) - ticks) < 1) return lengthLabel(l.div, tr);
  }
  return `${+(ticks / PPQ).toFixed(2)} beats`;
};

/** The grid division matching a note length exactly, else the longest grid step that is not longer than it. */
export function gridFor(ticks: number): number {
  const opts = GRIDS.filter((g) => g.div > 0).map((g) => ({ div: g.div as number, t: PPQ / g.div }));
  const exact = opts.find((o) => Math.abs(o.t - ticks) < 0.5);
  if (exact) return exact.div;
  const under = opts.filter((o) => o.t <= ticks).sort((a, b) => b.t - a.t)[0];
  return (under ?? opts.sort((a, b) => a.t - b.t)[0]).div;
}

/** Grid size in ticks for a GRIDS entry (div = subdivisions of a quarter note). */
export const gridTicks = (p: Project, div: number) => (div === 0 ? barTicks(p) : PPQ / div);

export const COLORS = ["#6ee7c2", "#ff9470", "#8ab4ff", "#f2c14e", "#c79bff", "#ff7fa8"];
/** Colours offered for a track (new tracks cycle through COLORS, the first six). Any #rrggbb works. */
export const TRACK_COLORS: [name: string, hex: string][] = [
  ["Mint", COLORS[0]],
  ["Coral", COLORS[1]],
  ["Blue", COLORS[2]],
  ["Amber", COLORS[3]],
  ["Violet", COLORS[4]],
  ["Pink", COLORS[5]],
  ["Red", "#ff5d5d"],
  ["Lime", "#a8e063"],
  ["Cyan", "#4fd6e8"],
  ["White", "#e4e7ee"],
];

let nextId = 1;
export const newId = () => nextId++;
/** Keep ids unique after loading a saved project. */
export const bumpIdPast = (n: number) => {
  if (n >= nextId) nextId = n + 1;
};

/** What `store.track` is while the project has no tracks: hidden, so every editor shows its "nothing here" state and ignores edits. */
export const EMPTY_TRACK: Track = { id: -1, name: "", kind: "none", preset: "", color: "#555b66", vol: 0, pan: 0, mute: false, solo: false, notes: [], hidden: true };

export function defaultProject(): Project {
  return {
    name: "Untitled",
    key: 0,
    scale: "Chromatic",
    tempo: 100,
    beatsPerBar: 4,
    beatUnit: 4,
    bars: 8,
    tracks: [],
    sources: {},
    rigV: RIG_V,
  };
}

/** The current rig format (see `Project.rigV`). */
export const RIG_V = 3;
