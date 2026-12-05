import type { model } from "@coderline/alphatab";
import { at } from "./alphatab";

/*
 * The Tab Editor's document is alphaTab's own Score model, so nothing a Guitar Pro file carries is flattened or
 * lost. This file is every change that can be made to it: pure functions, no DOM, no React.
 *
 * The rule for edits (enforced by Editor.edit): mutate the arrays / flags here, then the score is packed into a
 * snapshot and rebuilt from it. Rebuilding recomputes all derived data (indices, ties, slides, hammer-ons,
 * durations), so the operations below never have to maintain back-references; they only push / splice.
 *
 * alphaTab numbers strings from the LOWEST (note.string 1 = bottom line of the tab); staff.tuning is highest first.
 */

export type Score = model.Score;
export type Track = model.Track;
export type Staff = model.Staff;
export type Bar = model.Bar;
export type MasterBar = model.MasterBar;
export type Voice = model.Voice;
export type Beat = model.Beat;
export type Note = model.Note;

export interface Pos {
  bar: number;
  beat: number;
}
export interface Cursor extends Pos {
  track: number;
  staff: number;
  voice: number;
  /** 1 = lowest string. Ignored on drum and keyboard staves. */
  string: number;
}

export const MAX_FRET = 36;
export const MAX_BARS = 999;
export const VOICES = 4;

// ---------------------------------------------------------------- snapshots

type Plain = Record<string, unknown>;

function plain(v: unknown): unknown {
  if (v instanceof Map) {
    const o: Plain = {};
    for (const [k, x] of v) o[k as string] = plain(x);
    return o;
  }
  if (Array.isArray(v)) return v.map(plain);
  return v;
}

const same = (a: unknown, b: unknown) =>
  a === b || (a !== null && b !== null && typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

let blank: { beat: Plain; note: Plain } | null = null;
/** What a brand new Beat and Note serialise to: values equal to these are left out of snapshots (7x smaller). */
function blanks() {
  if (blank) return blank;
  const m = at().model;
  const score = new m.Score();
  score.addMasterBar(new m.MasterBar());
  const track = new m.Track();
  track.ensureStaveCount(1);
  score.addTrack(track);
  const bar = new m.Bar();
  track.staves[0].addBar(bar);
  const voice = new m.Voice();
  bar.addVoice(voice);
  const beat = new m.Beat();
  voice.addBeat(beat);
  beat.addNote(new m.Note());
  const o = plain(m.JsonConverter.scoreToJsObject(score)) as PackedScore;
  const b = o.tracks[0].staves[0].bars[0].voices[0].beats[0];
  blank = { beat: b, note: b.notes[0] };
  return blank;
}

interface PackedScore {
  tracks: { staves: { bars: (Plain & { voices: (Plain & { beats: (Plain & { notes: Plain[] })[] })[] })[] }[] }[];
}

const prune = (o: Plain, d: Plain) => {
  for (const k in o) if (k !== "id" && k !== "notes" && same(o[k], d[k])) delete o[k];
};

/** Links alphaTab can work out again from the flags. Kept links to a note that was edited away would crash the load. */
const DERIVED_LINKS = [
  "tieoriginnoteid",
  "tiedestinationnoteid",
  "hammerpulloriginnoteid",
  "hammerpulldestinationnoteid",
  "slideoriginnoteid",
  "slidetargetnoteid",
];
const SLUR_LINKS = ["sluroriginnoteid", "slurdestinationnoteid"];

/** The whole score as a compact JSON string: the unit of undo, autosave, copy and "is it saved?". */
export function pack(score: Score): string {
  const o = plain(at().model.JsonConverter.scoreToJsObject(score)) as PackedScore;
  const d = blanks();
  const ids = new Map<unknown, number>();
  const notes: Plain[] = [];
  // Number everything afresh: objects made after a load reuse ids, and the Guitar Pro writer goes by id.
  let barId = 0;
  let voiceId = 0;
  let beatId = 0;
  let noteId = 0;
  for (const t of o.tracks)
    for (const st of t.staves)
      for (const bar of st.bars) {
        bar.id = barId++;
        for (const v of bar.voices) {
          v.id = voiceId++;
          for (const beat of v.beats) {
            beat.id = beatId++;
            for (const n of beat.notes) {
              if (!ids.has(n.id)) ids.set(n.id, noteId);
              n.id = noteId++;
              notes.push(n);
            }
          }
        }
      }
  for (const n of notes) {
    for (const k of DERIVED_LINKS) delete n[k];
    for (const k of SLUR_LINKS) {
      if (n[k] === undefined) continue;
      const to = ids.get(n[k]);
      if (to === undefined) delete n[k];
      else n[k] = to;
    }
    prune(n, d.note);
  }
  for (const t of o.tracks) for (const st of t.staves) for (const bar of st.bars) for (const v of bar.voices) for (const b of v.beats) prune(b, d.beat);
  return JSON.stringify(o);
}

export function unpack(snapshot: string): Score {
  return at().model.JsonConverter.jsonToScore(snapshot, new (at().Settings)());
}

/** A private, fully independent copy of a score (used to copy beats, bars and tracks without losing anything). */
export const clone = (score: Score) => unpack(pack(score));

// ---------------------------------------------------------------- instruments

export interface Instrument {
  id: string;
  label: string;
  group: string;
  program: number;
  /** Open strings, highest first; empty = no tab (keys, drums). */
  tuning: number[];
  drums?: boolean;
  /** Guitar and bass are written an octave above where they sound. */
  octave?: boolean;
  bass?: boolean;
  grand?: boolean;
}

const GUITAR = [64, 59, 55, 50, 45, 40];
const BASS = [43, 38, 33, 28];
const BOWED = [76, 69, 62, 55];

export const INSTRUMENTS: Instrument[] = [
  { id: "steel", label: "Steel-string guitar", group: "Guitar", program: 25, tuning: GUITAR, octave: true },
  { id: "nylon", label: "Nylon guitar", group: "Guitar", program: 24, tuning: GUITAR, octave: true },
  { id: "clean", label: "Clean electric", group: "Guitar", program: 27, tuning: GUITAR, octave: true },
  { id: "jazz", label: "Jazz guitar", group: "Guitar", program: 26, tuning: GUITAR, octave: true },
  { id: "muted", label: "Muted electric", group: "Guitar", program: 28, tuning: GUITAR, octave: true },
  { id: "overdrive", label: "Overdrive guitar", group: "Guitar", program: 29, tuning: GUITAR, octave: true },
  { id: "distortion", label: "Distortion guitar", group: "Guitar", program: 30, tuning: GUITAR, octave: true },
  { id: "7string", label: "7-string guitar", group: "Guitar", program: 30, tuning: [...GUITAR, 35], octave: true },
  { id: "8string", label: "8-string guitar", group: "Guitar", program: 30, tuning: [...GUITAR, 35, 30], octave: true },
  { id: "fingerbass", label: "Finger bass", group: "Bass", program: 33, tuning: BASS, octave: true, bass: true },
  { id: "pickbass", label: "Pick bass", group: "Bass", program: 34, tuning: BASS, octave: true, bass: true },
  { id: "fretless", label: "Fretless bass", group: "Bass", program: 35, tuning: BASS, octave: true, bass: true },
  { id: "slapbass", label: "Slap bass", group: "Bass", program: 36, tuning: BASS, octave: true, bass: true },
  { id: "bass5", label: "5-string bass", group: "Bass", program: 33, tuning: [...BASS, 23], octave: true, bass: true },
  { id: "upright", label: "Upright bass", group: "Bass", program: 32, tuning: BASS, octave: true, bass: true },
  { id: "synthbass", label: "Synth bass", group: "Bass", program: 38, tuning: BASS, octave: true, bass: true },
  { id: "ukulele", label: "Ukulele", group: "Other strings", program: 24, tuning: [69, 64, 60, 67] },
  { id: "banjo", label: "Banjo", group: "Other strings", program: 105, tuning: [62, 59, 55, 50, 67] },
  { id: "mandolin", label: "Mandolin", group: "Other strings", program: 25, tuning: BOWED },
  { id: "violin", label: "Violin", group: "Other strings", program: 40, tuning: BOWED },
  { id: "piano", label: "Piano", group: "Keys", program: 0, tuning: [], grand: true },
  { id: "epiano", label: "Electric piano", group: "Keys", program: 4, tuning: [], grand: true },
  { id: "organ", label: "Organ", group: "Keys", program: 16, tuning: [] },
  { id: "strings", label: "String ensemble", group: "Orchestra and synth", program: 48, tuning: [] },
  { id: "choir", label: "Choir", group: "Orchestra and synth", program: 52, tuning: [] },
  { id: "brass", label: "Brass section", group: "Orchestra and synth", program: 61, tuning: [] },
  { id: "sax", label: "Saxophone", group: "Orchestra and synth", program: 66, tuning: [] },
  { id: "flute", label: "Flute", group: "Orchestra and synth", program: 73, tuning: [] },
  { id: "lead", label: "Synth lead", group: "Orchestra and synth", program: 81, tuning: [] },
  { id: "pad", label: "Synth pad", group: "Orchestra and synth", program: 89, tuning: [] },
  { id: "drums", label: "Drum kit", group: "Drums", program: 0, tuning: [], drums: true },
];

export const TUNINGS: { label: string; strings: number[] }[] = [
  { label: "Standard", strings: GUITAR },
  { label: "Drop D", strings: [64, 59, 55, 50, 45, 38] },
  { label: "Half step down", strings: [63, 58, 54, 49, 44, 39] },
  { label: "Whole step down", strings: [62, 57, 53, 48, 43, 38] },
  { label: "Drop C#", strings: [63, 58, 54, 49, 44, 37] },
  { label: "Drop C", strings: [62, 57, 53, 48, 43, 36] },
  { label: "DADGAD", strings: [62, 57, 55, 50, 45, 38] },
  { label: "Open G", strings: [62, 59, 55, 50, 43, 38] },
  { label: "Open D", strings: [62, 57, 54, 50, 45, 38] },
  { label: "Open E", strings: [64, 59, 56, 52, 47, 40] },
  { label: "7-string standard", strings: [...GUITAR, 35] },
  { label: "7-string drop A", strings: [...GUITAR, 33] },
  { label: "8-string standard", strings: [...GUITAR, 35, 30] },
  { label: "Bass standard", strings: BASS },
  { label: "Bass drop D", strings: [43, 38, 33, 26] },
  { label: "5-string bass", strings: [...BASS, 23] },
  { label: "6-string bass", strings: [48, ...BASS, 23] },
  { label: "Ukulele (high G)", strings: [69, 64, 60, 67] },
  { label: "Banjo open G", strings: [62, 59, 55, 50, 67] },
  { label: "Mandolin / violin", strings: BOWED },
];

export const TRACK_COLORS = ["#e0a84a", "#7fa3c4", "#56c7a0", "#d9706a", "#a98bd0", "#d98fb4", "#9fbf5f", "#5fb6c9"];

/** Drum pads offered on screen: General MIDI percussion numbers. */
export const DRUM_PADS: { midi: number; label: string }[] = [
  { midi: 36, label: "Kick" },
  { midi: 38, label: "Snare" },
  { midi: 42, label: "Hi-hat" },
  { midi: 46, label: "Open hat" },
  { midi: 44, label: "Pedal hat" },
  { midi: 37, label: "Side stick" },
  { midi: 50, label: "High tom" },
  { midi: 47, label: "Mid tom" },
  { midi: 45, label: "Low tom" },
  { midi: 43, label: "Floor tom" },
  { midi: 49, label: "Crash" },
  { midi: 57, label: "Crash 2" },
  { midi: 51, label: "Ride" },
  { midi: 53, label: "Ride bell" },
  { midi: 55, label: "Splash" },
  { midi: 52, label: "China" },
  { midi: 56, label: "Cowbell" },
  { midi: 54, label: "Tambourine" },
];

let drumKit: model.InstrumentArticulation[] | null = null;
/**
 * The drum kit table a drum track needs (a note stores an INDEX into it). alphaTab doesn't export its default
 * table, but reading back a Guitar Pro file it wrote for an empty drum track yields exactly that.
 */
function defaultDrumKit(): model.InstrumentArticulation[] {
  if (!drumKit) {
    const m = at().model;
    const score = new m.Score();
    score.addMasterBar(new m.MasterBar());
    const track = new m.Track();
    track.ensureStaveCount(1);
    track.staves[0].isPercussion = true;
    track.playbackInfo.primaryChannel = track.playbackInfo.secondaryChannel = 9;
    score.addTrack(track);
    const bar = new m.Bar();
    track.staves[0].addBar(bar);
    const voice = new m.Voice();
    bar.addVoice(voice);
    voice.addBeat(new m.Beat());
    const settings = new (at().Settings)();
    score.finish(settings);
    const bytes = new (at().exporter.Gp7Exporter)().export(score, settings);
    drumKit = at().importer.ScoreLoader.loadScoreFromBytes(bytes, settings).tracks[0].percussionArticulations;
  }
  return drumKit;
}

/** The index a drum note must store to play General MIDI percussion `midi` on this track. */
export function drumIndex(track: Track, midi: number): number {
  const arts = track.percussionArticulations;
  let i = arts.findIndex((a) => a.id === midi);
  if (i < 0) i = arts.findIndex((a) => a.outputMidiNumber === midi);
  if (i < 0) {
    const extra = defaultDrumKit().find((a) => a.id === midi || a.outputMidiNumber === midi);
    if (!extra) return -1;
    i = arts.push(extra) - 1;
  }
  return i;
}

export function drumMidi(note: Note, track: Track): number {
  return track.percussionArticulations[note.percussionArticulation]?.outputMidiNumber ?? note.percussionArticulation;
}

// ---------------------------------------------------------------- making things

export type StaffKind = "strings" | "drums" | "keys";
export const staffKind = (staff: Staff): StaffKind => (staff.isPercussion ? "drums" : staff.tuning.length ? "strings" : "keys");

export function newBeat(duration: model.Duration, empty = false): Beat {
  const beat = new (at().model.Beat)();
  beat.duration = duration;
  beat.isEmpty = empty;
  return beat;
}

/**
 * What a voice with nothing in it holds: a whole-bar rest in the first voice (like Guitar Pro), an invisible beat in
 * the others. alphaTab can't re-read a Guitar Pro file whose first voice has no beat at all.
 */
function placeholder(voiceIndex: number): Beat {
  const m = at().model;
  return voiceIndex === 0 ? newBeat(m.Duration.Whole) : newBeat(m.Duration.Quarter, true);
}

/** True for a beat that only stands in for "nothing written yet". */
export const isBlankBeat = (beat: Beat) =>
  beat.isEmpty || (!beat.notes.length && beat.voice.beats.length === 1 && beat.duration === at().model.Duration.Whole);

/** Every bar of a staff must have the same number of voices (alphaTab links voice N of one bar to the next). */
function evenVoices(staff: Staff, atLeast = 1) {
  const m = at().model;
  const count = Math.max(atLeast, ...staff.bars.map((b) => b.voices.length));
  for (const bar of staff.bars) {
    while (bar.voices.length < count) bar.addVoice(new m.Voice());
    bar.voices.forEach((voice, i) => {
      if (!voice.beats.length) voice.addBeat(placeholder(i));
    });
  }
}

function newBar(prev: Bar | undefined, clef: model.Clef): Bar {
  const m = at().model;
  const bar = new m.Bar();
  bar.clef = prev?.clef ?? clef;
  if (prev) {
    bar.clefOttava = prev.clefOttava;
    bar.keySignature = prev.keySignature;
    bar.keySignatureType = prev.keySignatureType;
  }
  for (let v = 0; v < (prev?.voices.length ?? 1); v++) {
    const voice = new m.Voice();
    bar.addVoice(voice);
    voice.addBeat(placeholder(v));
  }
  return bar;
}

function freeChannels(score: Score, skip?: Track): [number, number] {
  const used = new Set<number>([9]);
  for (const t of score.tracks) if (t !== skip) used.add(t.playbackInfo.primaryChannel).add(t.playbackInfo.secondaryChannel);
  const next = () => {
    for (let c = 0; c < 64; c++)
      if (!used.has(c) && c % 16 !== 9) {
        used.add(c);
        return c;
      }
    return 0;
  };
  return [next(), next()];
}

function applyInstrument(score: Score, track: Track, ins: Instrument) {
  const m = at().model;
  track.playbackInfo.program = ins.program;
  const [a, b] = ins.drums ? [9, 9] : freeChannels(score, track);
  track.playbackInfo.primaryChannel = a;
  track.playbackInfo.secondaryChannel = b;
  for (const staff of track.staves) {
    staff.isPercussion = !!ins.drums;
    staff.stringTuning = new m.Tuning("", [...ins.tuning], false);
    staff.displayTranspositionPitch = ins.octave ? -12 : 0;
    staff.showTablature = ins.tuning.length > 0;
    staff.showStandardNotation = true;
  }
  track.percussionArticulations = ins.drums ? [...defaultDrumKit()] : [];
}

/** Append a track with as many empty bars as the song has. */
export function addTrack(score: Score, instrumentId: string, name?: string): number {
  const m = at().model;
  const ins = INSTRUMENTS.find((i) => i.id === instrumentId) ?? INSTRUMENTS[0];
  const track = new m.Track();
  track.ensureStaveCount(ins.grand ? 2 : 1);
  const same = score.tracks.filter((t) => t.name === ins.label || t.name.startsWith(ins.label + " ")).length;
  track.name = name ?? (same ? `${ins.label} ${same + 1}` : ins.label);
  track.shortName = track.name.slice(0, 6);
  track.color = m.Color.fromJson(TRACK_COLORS[score.tracks.length % TRACK_COLORS.length])!;
  track.playbackInfo.volume = 12;
  track.playbackInfo.balance = 8;
  applyInstrument(score, track, ins);
  track.staves.forEach((staff, si) => {
    const clef = ins.drums ? m.Clef.Neutral : ins.bass || si === 1 ? m.Clef.F4 : m.Clef.G2;
    const like = score.tracks[0]?.staves[0].bars;
    for (let i = 0; i < score.masterBars.length; i++) {
      const bar = newBar(staff.bars[i - 1], clef);
      if (like?.[i] && !ins.drums) {
        bar.keySignature = like[i].keySignature;
        bar.keySignatureType = like[i].keySignatureType;
      }
      staff.addBar(bar);
    }
  });
  score.addTrack(track);
  return score.tracks.length - 1;
}

/** Change a track's instrument. Notes survive when the kind of staff (strings / drums / keys) stays the same. */
export function setInstrument(score: Score, ti: number, instrumentId: string): string | null {
  const track = score.tracks[ti];
  const ins = INSTRUMENTS.find((i) => i.id === instrumentId);
  if (!ins) return null;
  const kind: StaffKind = ins.drums ? "drums" : ins.tuning.length ? "strings" : "keys";
  const hasNotes = track.staves.some((s) => s.bars.some((b) => b.voices.some((v) => v.beats.some((x) => x.notes.length))));
  if (staffKind(track.staves[0]) !== kind) {
    if (hasNotes) return "This track has notes written for another kind of instrument. Add a new track instead.";
    applyInstrument(score, track, ins);
    const m = at().model;
    for (const bar of track.staves[0].bars) bar.clef = ins.drums ? m.Clef.Neutral : ins.bass ? m.Clef.F4 : m.Clef.G2;
    return null;
  }
  // same kind: keep the tuning the player chose unless the string count has to change
  const keepTuning = kind === "strings" && track.staves[0].tuning.length === ins.tuning.length;
  const tuning = [...track.staves[0].tuning];
  if (kind === "strings" && !keepTuning) setTuning(score, ti, 0, ins.tuning, true);
  track.playbackInfo.program = ins.program;
  if (keepTuning) track.staves[0].stringTuning = new (at().model.Tuning)("", tuning, false);
  return null;
}

export function newScore(instrumentId = "steel", bars = 8): Score {
  const m = at().model;
  const score = new m.Score();
  score.title = "Untitled";
  for (let i = 0; i < bars; i++) score.addMasterBar(new m.MasterBar());
  score.masterBars[0].tempoAutomations = [m.Automation.buildTempoAutomation(false, 0, 120, 2, true)];
  addTrack(score, instrumentId);
  score.finish(new (at().Settings)());
  return clone(score);
}

/** Make a loaded file safe to edit: every bar has a voice, every voice a beat, drum tracks a kit table. */
export function normalize(score: Score): Score {
  const m = at().model;
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      while (staff.bars.length < score.masterBars.length) staff.addBar(newBar(staff.bars[staff.bars.length - 1], m.Clef.G2));
      evenVoices(staff);
    }
    if (track.staves[0]?.isPercussion && !track.percussionArticulations.length) {
      track.percussionArticulations = [...defaultDrumKit()];
      for (const staff of track.staves)
        for (const bar of staff.bars)
          for (const voice of bar.voices)
            for (const beat of voice.beats) for (const n of beat.notes) n.percussionArticulation = Math.max(0, drumIndex(track, n.percussionArticulation));
    }
  }
  return score;
}

/** Any file alphaTab reads: Guitar Pro 3-8, MusicXML, alphaTex-free formats such as Capella. */
export function readScoreFile(bytes: Uint8Array): Score {
  const score = at().importer.ScoreLoader.loadScoreFromBytes(bytes, new (at().Settings)());
  if (!score.masterBars.length || !score.tracks.length) throw new Error("That file has no music in it.");
  return clone(normalize(score));
}

/** A Guitar Pro 7 / 8 file. */
export const writeGp = (score: Score): Uint8Array => new (at().exporter.Gp7Exporter)().export(score, new (at().Settings)());

export function writeMidi(score: Score): Uint8Array {
  const midi = at().midi;
  const file = new midi.MidiFile();
  const copy = clone(score); // the generator may annotate the score it walks
  new midi.MidiFileGenerator(copy, new (at().Settings)(), new midi.AlphaSynthMidiFileHandler(file, true)).generate();
  return file.toBinary();
}

// ---------------------------------------------------------------- looking things up

export const trackAt = (s: Score, c: Cursor) => s.tracks[c.track];
export const staffAt = (s: Score, c: Cursor) => s.tracks[c.track].staves[c.staff];
export const barAt = (s: Score, c: Cursor) => staffAt(s, c).bars[c.bar];
export const voiceAt = (s: Score, c: Cursor): Voice | undefined => barAt(s, c).voices[c.voice];
export const beatAt = (s: Score, c: Cursor): Beat | undefined => voiceAt(s, c)?.beats[c.beat];
export const noteAt = (s: Score, c: Cursor): Note | undefined => beatAt(s, c)?.notes.find((n) => n.string === c.string);

const clampTo = (v: number, max: number) => Math.max(0, Math.min(max, v));

export function clampCursor(score: Score, c: Cursor): Cursor {
  const track = clampTo(c.track, score.tracks.length - 1);
  const staff = clampTo(c.staff, score.tracks[track].staves.length - 1);
  const st = score.tracks[track].staves[staff];
  const bar = clampTo(c.bar, score.masterBars.length - 1);
  const voice = clampTo(c.voice, VOICES - 1);
  const beats = st.bars[bar].voices[voice]?.beats.length ?? 1;
  const strings = st.tuning.length || 1;
  return { track, staff, bar, voice, beat: clampTo(c.beat, beats - 1), string: Math.max(1, Math.min(strings, c.string)) };
}

/** The voice under the cursor, creating it (and any before it) when the bar doesn't have it yet. */
export function ensureVoice(score: Score, c: Cursor): Voice {
  evenVoices(staffAt(score, c), c.voice + 1);
  return barAt(score, c).voices[c.voice];
}

/** Beats from `a` to `b` (inclusive, either order) in the cursor's track / staff / voice. */
export function beatsBetween(score: Score, c: Cursor, a: Pos, b: Pos): Beat[] {
  const [from, to] = a.bar < b.bar || (a.bar === b.bar && a.beat <= b.beat) ? [a, b] : [b, a];
  const out: Beat[] = [];
  for (let i = from.bar; i <= to.bar && i < score.masterBars.length; i++) {
    const beats = staffAt(score, c).bars[i].voices[c.voice]?.beats ?? [];
    const first = i === from.bar ? from.beat : 0;
    const last = i === to.bar ? to.beat : beats.length - 1;
    for (let k = first; k <= last && k < beats.length; k++) out.push(beats[k]);
  }
  return out;
}

/** Written length of a voice against the bar it is in. */
export function barFill(score: Score, voice: Voice | undefined, barIndex: number): "empty" | "under" | "full" | "over" {
  if (!voice || voice.beats.every((b) => b.isEmpty)) return "empty";
  if (voice.beats.length === 1 && voice.beats[0].isRest && voice.beats[0].duration === at().model.Duration.Whole) return "full";
  const want = score.masterBars[barIndex].calculateDuration(false);
  const got = voice.beats.reduce((n, b) => n + (b.graceType || b.isEmpty ? 0 : b.displayDuration), 0);
  return Math.abs(got - want) < 2 ? "full" : got < want ? "under" : "over";
}

export const fretPitch = (staff: Staff, string: number, fret: number) => staff.tuning[staff.tuning.length - string] + staff.capo + fret;
export const pitchName = (midi: number, octave = true) => at().model.Tuning.getTextForTuning(midi, octave);

// ---------------------------------------------------------------- notes and beats

/** A beat that is about to receive its first note takes the length currently chosen in the toolbar. */
export function prepareBeat(beat: Beat, duration: model.Duration, dots: number, triplet: boolean) {
  if (isBlankBeat(beat)) {
    beat.duration = duration;
    beat.dots = dots;
    setTriplet(beat, triplet);
  }
  beat.isEmpty = false;
}

export function setTriplet(beat: Beat, on: boolean) {
  beat.tupletNumerator = on ? 3 : -1;
  beat.tupletDenominator = on ? 2 : -1;
}

export function setTuplet(beat: Beat, num: number) {
  const den: Record<number, number> = { 3: 2, 5: 4, 6: 4, 7: 4, 9: 8, 10: 8, 11: 8, 12: 8 };
  beat.tupletNumerator = den[num] ? num : -1;
  beat.tupletDenominator = den[num] ?? -1;
}

export function setFret(beat: Beat, string: number, fret: number): Note {
  let note = beat.notes.find((n) => n.string === string);
  if (!note) {
    note = new (at().model.Note)();
    note.string = string;
    note.dynamics = beat.dynamics;
    beat.addNote(note);
  }
  note.fret = Math.max(0, Math.min(MAX_FRET, fret));
  note.isDead = false;
  note.isTieDestination = false;
  beat.isEmpty = false;
  return note;
}

export function removeNote(beat: Beat, note: Note) {
  const i = beat.notes.indexOf(note);
  if (i >= 0) beat.removeNote(note);
}

/** Add the drum / piano pitch to the beat, or take it away if it is already there. Returns the note when added. */
export function togglePitch(track: Track, beat: Beat, midi: number): Note | null {
  const m = at().model;
  const drums = track.staves[0].isPercussion;
  const index = drums ? drumIndex(track, midi) : -1;
  if (drums && index < 0) return null;
  const hit = beat.notes.find((n) => (drums ? n.percussionArticulation === index : n.octave * 12 + n.tone === midi));
  if (hit) {
    removeNote(beat, hit);
    return null;
  }
  const note = new m.Note();
  if (drums) note.percussionArticulation = index;
  else {
    note.octave = Math.floor(midi / 12);
    note.tone = midi % 12;
  }
  note.dynamics = beat.dynamics;
  beat.addNote(note);
  beat.isEmpty = false;
  return note;
}

export function insertBeat(voice: Voice, index: number, beat: Beat) {
  voice.beats.splice(index, 0, beat);
  beat.voice = voice;
}

/** Remove beats; a voice left with none gets an invisible placeholder. */
export function deleteBeats(beats: Beat[]) {
  for (const beat of beats) {
    const voice = beat.voice;
    const i = voice.beats.indexOf(beat);
    if (i < 0) continue;
    voice.beats.splice(i, 1);
    if (!voice.beats.length) voice.addBeat(placeholder(voice.bar.voices.indexOf(voice)));
  }
}

/** Move fretted notes up or down in pitch by changing the fret. */
export function transpose(notes: Note[], semitones: number): boolean {
  if (notes.some((n) => n.isStringed && (n.fret + semitones < 0 || n.fret + semitones > MAX_FRET))) return false;
  for (const n of notes) {
    if (n.isStringed) n.fret += semitones;
    else if (n.isPiano) {
      const midi = Math.max(12, Math.min(120, n.octave * 12 + n.tone + semitones));
      n.octave = Math.floor(midi / 12);
      n.tone = midi % 12;
    }
  }
  return true;
}

/** Re-finger a note on the next string up (+1) or down (-1) at the same pitch. */
export function moveString(staff: Staff, beat: Beat, note: Note, dir: 1 | -1): boolean {
  const to = note.string + dir;
  if (to < 1 || to > staff.tuning.length || beat.notes.some((n) => n !== note && n.string === to)) return false;
  const fret = fretPitch(staff, note.string, note.fret) - fretPitch(staff, to, 0);
  if (fret < 0 || fret > MAX_FRET) return false;
  const copy = note.string;
  beat.noteStringLookup.delete(copy);
  note.string = to;
  note.fret = fret;
  beat.noteStringLookup.set(to, note);
  return true;
}

/**
 * Bend shapes: [position 0-60 along the note, height in steps of the chosen amount]. Guitar Pro stores a start,
 * one middle height and an end, so only shapes of that form survive saving.
 */
export const BEND_SHAPES: { id: string; label: string; points: [number, number][] }[] = [
  { id: "bend", label: "Bend", points: [[0, 0], [60, 1]] },
  { id: "fast", label: "Quick bend and hold", points: [[0, 0], [15, 1], [15, 1], [60, 1]] },
  { id: "bendrelease", label: "Bend and release", points: [[0, 0], [30, 1], [30, 1], [60, 0]] },
  { id: "prebend", label: "Pre-bend", points: [[0, 1], [60, 1]] },
  { id: "prerelease", label: "Pre-bend and release", points: [[0, 1], [60, 0]] },
];

export function setBend(note: Note, shape: string | null, quarters: number) {
  const m = at().model;
  const s = BEND_SHAPES.find((x) => x.id === shape);
  note.bendPoints = null;
  note.bendType = m.BendType.None;
  note.maxBendPoint = null;
  if (!s) return;
  for (const [offset, h] of s.points) note.addBendPoint(new m.BendPoint(offset, h * quarters));
  note.bendType = m.BendType.Custom;
}

export const WHAMMY_SHAPES: { id: string; label: string; points: [number, number][] }[] = [
  { id: "dive", label: "Dive", points: [[0, 0], [60, -1]] },
  { id: "dip", label: "Dip", points: [[0, 0], [30, -1], [30, -1], [60, 0]] },
  { id: "predive", label: "Pre-dive and release", points: [[0, -1], [60, 0]] },
  { id: "scoop", label: "Pull up and back", points: [[0, 0], [30, 1], [30, 1], [60, 0]] },
];

export function setWhammy(beat: Beat, shape: string | null, quarters: number) {
  const m = at().model;
  const s = WHAMMY_SHAPES.find((x) => x.id === shape);
  beat.whammyBarPoints = null;
  beat.whammyBarType = m.WhammyType.None;
  beat.maxWhammyPoint = null;
  beat.minWhammyPoint = null;
  if (!s) return;
  for (const [offset, h] of s.points) beat.addWhammyBarPoint(new m.BendPoint(offset, h * quarters));
  beat.whammyBarType = m.WhammyType.Custom;
}

/** Name the chord at a beat and draw its diagram from the notes written there. Empty name removes it. */
export function setChord(staff: Staff, beat: Beat, name: string) {
  const m = at().model;
  if (!name) {
    beat.chordId = null;
    return;
  }
  const count = staff.tuning.length;
  const strings = Array.from({ length: count }, (_, i) => beat.notes.find((n) => n.string === count - i)?.fret ?? -1);
  const fretted = strings.filter((f) => f > 0);
  const chord = new m.Chord();
  chord.name = name;
  chord.strings = strings;
  chord.firstFret = fretted.length && Math.max(...fretted) > 4 ? Math.min(...fretted) : 1;
  chord.showDiagram = strings.some((f) => f >= 0);
  chord.showName = true;
  const id = `${name}|${strings.join(",")}`;
  if (!staff.hasChord(id)) staff.addChord(id, chord);
  beat.chordId = id;
}

// ---------------------------------------------------------------- bars

function newMasterBar(like: MasterBar | undefined): MasterBar {
  const mb = new (at().model.MasterBar)();
  if (like) {
    mb.timeSignatureNumerator = like.timeSignatureNumerator;
    mb.timeSignatureDenominator = like.timeSignatureDenominator;
    mb.timeSignatureCommon = like.timeSignatureCommon;
    mb.tripletFeel = like.tripletFeel;
  }
  return mb;
}

/** Insert `count` empty bars before bar `index` (index = length appends). */
export function insertBars(score: Score, index: number, count = 1) {
  const m = at().model;
  const like = score.masterBars[Math.max(0, index - 1)];
  for (let k = 0; k < count && score.masterBars.length < MAX_BARS; k++) {
    const first = score.masterBars[0];
    const mb = newMasterBar(like);
    mb.score = score;
    score.masterBars.splice(index, 0, mb);
    if (index === 0 && first) {
      mb.tempoAutomations = first.tempoAutomations;
      first.tempoAutomations = [];
    }
    for (const track of score.tracks)
      for (const staff of track.staves) {
        const bar = newBar(staff.bars[Math.max(0, index - 1)], m.Clef.G2);
        bar.staff = staff;
        staff.bars.splice(index, 0, bar);
      }
  }
}

export function deleteBars(score: Score, from: number, count = 1) {
  const n = Math.min(count, score.masterBars.length - 1);
  if (n <= 0) {
    // the last bar can't go: clear it instead
    for (const track of score.tracks) for (const staff of track.staves) for (const bar of staff.bars) clearBar(bar);
    return;
  }
  const at0 = Math.min(from, score.masterBars.length - n);
  const tempo = score.masterBars[0].tempoAutomations;
  score.masterBars.splice(at0, n);
  for (const track of score.tracks) for (const staff of track.staves) staff.bars.splice(at0, n);
  if (at0 === 0 && !score.masterBars[0].tempoAutomations.length) score.masterBars[0].tempoAutomations = tempo;
}

export function clearBar(bar: Bar) {
  bar.voices.forEach((voice, i) => {
    voice.beats.length = 0;
    voice.addBeat(placeholder(i));
  });
}

/** Copy bar `index` (every track) and put the copy after it. */
export function duplicateBar(score: Score, index: number) {
  if (score.masterBars.length >= MAX_BARS) return;
  const copy = clone(score);
  const mb = copy.masterBars[index];
  mb.score = score;
  mb.tempoAutomations = [];
  mb.section = null;
  score.masterBars.splice(index + 1, 0, mb);
  score.tracks.forEach((track, t) =>
    track.staves.forEach((staff, s) => {
      const bar = copy.tracks[t].staves[s].bars[index];
      bar.staff = staff;
      staff.bars.splice(index + 1, 0, bar);
    }),
  );
}

/** A time signature holds from its bar until the next different one. */
export function setTimeSignature(score: Score, from: number, num: number, den: number, common: boolean) {
  const first = score.masterBars[from];
  const old = `${first.timeSignatureNumerator}/${first.timeSignatureDenominator}`;
  for (let i = from; i < score.masterBars.length; i++) {
    const mb = score.masterBars[i];
    if (`${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}` !== old) break;
    mb.timeSignatureNumerator = num;
    mb.timeSignatureDenominator = den;
    mb.timeSignatureCommon = common && ((num === 4 && den === 4) || (num === 2 && den === 2));
  }
}

export function setKeySignature(score: Score, from: number, key: model.KeySignature, type: model.KeySignatureType) {
  for (const track of score.tracks)
    for (const staff of track.staves) {
      if (staff.isPercussion) continue;
      const old = `${staff.bars[from].keySignature}/${staff.bars[from].keySignatureType}`;
      for (let i = from; i < staff.bars.length; i++) {
        const bar = staff.bars[i];
        if (`${bar.keySignature}/${bar.keySignatureType}` !== old) break;
        bar.keySignature = key;
        bar.keySignatureType = type;
      }
    }
}

export function setClef(staff: Staff, from: number, clef: model.Clef) {
  const old = staff.bars[from].clef;
  for (let i = from; i < staff.bars.length && staff.bars[i].clef === old; i++) staff.bars[i].clef = clef;
}

/** A tempo mark on a bar; null removes it (the first bar always keeps one). */
export function setTempo(score: Score, bar: number, bpm: number | null) {
  const mb = score.masterBars[bar];
  if (bpm === null) {
    if (bar > 0) mb.tempoAutomations = [];
    return;
  }
  mb.tempoAutomations = [at().model.Automation.buildTempoAutomation(false, 0, Math.max(20, Math.min(400, bpm)), 2, true)];
}

/** The tempo in force at a bar. */
export function tempoAt(score: Score, bar: number): number {
  for (let i = bar; i >= 0; i--) {
    const a = score.masterBars[i].tempoAutomations;
    if (a.length) return a[a.length - 1].value;
  }
  return 120;
}

// ---------------------------------------------------------------- clipboard

export interface Clip {
  snapshot: string;
  track: number;
  staff: number;
  voice: number;
  from: Pos;
  to: Pos;
}

export function copyRange(score: Score, c: Cursor, a: Pos, b: Pos): Clip {
  const [from, to] = a.bar < b.bar || (a.bar === b.bar && a.beat <= b.beat) ? [a, b] : [b, a];
  return { snapshot: pack(score), track: c.track, staff: c.staff, voice: c.voice, from: { ...from }, to: { ...to } };
}

/** Re-fit a copied beat's notes to the destination strings (counted from the top, like reading the tab). */
function adaptBeat(beat: Beat, fromStrings: number, toStrings: number) {
  if (!toStrings || fromStrings === toStrings) return;
  for (const n of [...beat.notes]) {
    const s = toStrings - (fromStrings - n.string);
    beat.noteStringLookup.delete(n.string);
    if (s < 1) beat.notes.splice(beat.notes.indexOf(n), 1);
    else n.string = s;
  }
  for (const n of beat.notes) beat.noteStringLookup.set(n.string, n);
}

/**
 * Paste at the cursor. A copy within one bar is inserted before the cursor's beat; a copy across bars replaces
 * the bars from the cursor onwards (adding bars as needed). Returns an error message, or null.
 */
export function paste(score: Score, c: Cursor, clip: Clip): string | null {
  const src = unpack(clip.snapshot);
  const srcStaff = src.tracks[clip.track].staves[clip.staff];
  const dst = staffAt(score, c);
  if (staffKind(srcStaff) !== staffKind(dst)) return "Those notes were copied from a different kind of instrument.";
  if (dst.isPercussion && clip.track !== c.track) return "Drum parts can only be pasted into the track they came from.";
  const clipCursor: Cursor = { track: clip.track, staff: clip.staff, voice: clip.voice, bar: 0, beat: 0, string: 1 };
  const beats = beatsBetween(src, clipCursor, clip.from, clip.to);
  const groups = new Map<number, Beat[]>();
  for (const b of beats) {
    adaptBeat(b, srcStaff.tuning.length, dst.tuning.length);
    // chord diagrams live on the staff, so bring the definition along
    if (b.chordId && srcStaff.getChord(b.chordId) && !dst.hasChord(b.chordId)) dst.addChord(b.chordId, srcStaff.getChord(b.chordId)!);
    const i = b.voice.bar.index;
    (groups.get(i) ?? groups.set(i, []).get(i)!).push(b);
  }
  const list = [...groups.values()];
  if (list.length === 1) {
    const voice = ensureVoice(score, c);
    const here = voice.beats[c.beat];
    let index = c.beat;
    if (here && isBlankBeat(here)) voice.beats.splice(c.beat, 1);
    for (const b of list[0]) insertBeat(voice, index++, b);
    return null;
  }
  const need = c.bar + list.length - score.masterBars.length;
  if (need > 0) insertBars(score, score.masterBars.length, need);
  evenVoices(dst, c.voice + 1);
  list.forEach((group, i) => {
    const voice = dst.bars[c.bar + i].voices[c.voice];
    voice.beats.length = 0;
    group.forEach((b, k) => insertBeat(voice, k, b));
  });
  return null;
}

// ---------------------------------------------------------------- tracks

export function removeTrack(score: Score, index: number) {
  if (score.tracks.length > 1) score.tracks.splice(index, 1);
}

export function duplicateTrack(score: Score, index: number) {
  const copy = clone(score).tracks[index];
  copy.name = `${copy.name} copy`;
  copy.score = score;
  if (!copy.staves[0].isPercussion) {
    const [a, b] = freeChannels(score);
    copy.playbackInfo.primaryChannel = a;
    copy.playbackInfo.secondaryChannel = b;
  }
  score.tracks.splice(index + 1, 0, copy);
}

export function moveTrack(score: Score, from: number, to: number) {
  if (to < 0 || to >= score.tracks.length) return;
  const [t] = score.tracks.splice(from, 1);
  score.tracks.splice(to, 0, t);
}

/**
 * New open strings (highest first). `keepPitch` re-fingers the notes so the music sounds the same; otherwise the
 * fret numbers stay where they are. Notes that no longer fit are dropped; returns how many.
 */
export function setTuning(score: Score, ti: number, si: number, tuning: number[], keepPitch: boolean): number {
  const staff = score.tracks[ti].staves[si];
  const old = [...staff.tuning];
  if (!old.length || !tuning.length) return 0;
  let lost = 0;
  for (const bar of staff.bars)
    for (const voice of bar.voices)
      for (const beat of voice.beats) {
        if (!beat.notes.length) continue;
        const notes = [...beat.notes];
        const placed = notes.map((n) => ({ n, row: old.length - n.string, pitch: old[old.length - n.string] + n.fret }));
        const taken = new Set<number>();
        beat.noteStringLookup.clear();
        for (const { n, row, pitch } of placed) {
          const fits = (r: number) => r >= 0 && r < tuning.length && !taken.has(r) && (!keepPitch || (pitch - tuning[r] >= 0 && pitch - tuning[r] <= MAX_FRET));
          let r = fits(row) ? row : -1;
          if (r < 0 && keepPitch) {
            const rows = tuning.map((_, i) => i).filter(fits);
            rows.sort((a, b) => pitch - tuning[a] - (pitch - tuning[b]));
            r = rows[0] ?? -1;
          }
          if (r < 0) {
            beat.notes.splice(beat.notes.indexOf(n), 1);
            lost++;
            continue;
          }
          taken.add(r);
          n.string = tuning.length - r;
          if (keepPitch) n.fret = pitch - tuning[r];
          beat.noteStringLookup.set(n.string, n);
        }
      }
  staff.stringTuning = new (at().model.Tuning)("", [...tuning], false);
  return lost;
}

export const trackColor = (t: Track) => t.color.rgba;
