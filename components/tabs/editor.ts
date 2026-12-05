import type { model } from "@coderline/alphatab";
import * as d from "./doc";
import type { Beat, Cursor, Note, Pos, Score } from "./doc";

/*
 * The editor's state: the score, where the cursor is, what is selected, and undo. React reads it through
 * `subscribe` / `getVersion`; the score view listens too and redraws only when `docVersion` moves.
 */

export type DialogName = "song" | "bar" | "track" | "addTrack" | "bend" | "whammy" | "text" | "chord" | "tempo" | "help" | "menu" | "view";
export type Notation = "both" | "tab" | "score";

/** What the score view lets the rest of the editor ask of the player. */
export interface Player {
  playPause(): void;
  stop(): void;
  audition(note: Note): void;
  print(): void;
}

interface Step {
  snapshot: string;
  cursor: Cursor;
}

const UNDO_LIMIT = 100;
const TYPING_MS = 1200; // a second digit within this makes a two-digit fret

let clipboard: d.Clip | null = null;

export class Editor {
  score!: Score;
  snapshot = "";
  private saved = "";
  private undoSteps: Step[] = [];
  private redoSteps: Step[] = [];

  cursor: Cursor = { track: 0, staff: 0, bar: 0, voice: 0, beat: 0, string: 6 };
  anchor: Pos | null = null;
  /** Touch "select" mode: taps extend the selection. */
  selecting = false;

  duration = 4 as model.Duration;
  dots = 0;
  triplet = false;

  allTracks = false;
  notation: Notation = "both";
  horizontal = false;
  zoom = 1;

  playing = false;
  playerReady = false;
  soundProgress = 0;
  loop = false;
  metronome = false;
  countIn = false;
  speed = 1;

  dialog: DialogName | null = null;
  message = "";
  fileName = "";
  player: Player | null = null;

  /** Bumped when the score's content changes (the view redraws). */
  docVersion = 0;
  private version = 0;
  private listeners = new Set<() => void>();
  private typed: { key: string; fret: number; time: number } | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(score: Score) {
    this.load(score);
  }

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  getVersion = () => this.version;
  emit() {
    this.version++;
    for (const f of this.listeners) f();
  }

  notify(message: string) {
    this.message = message;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.message = "";
      this.emit();
    }, 4000);
    this.emit();
  }

  /** The score view hands over its player here, and takes it back when it unmounts. */
  attach(player: Player | null) {
    this.player = player;
    if (!player) this.playing = this.playerReady = false;
  }

  /** The player reporting where it stands. */
  report(state: Partial<Pick<Editor, "playing" | "playerReady" | "soundProgress">>) {
    Object.assign(this, state);
    this.emit();
  }

  /** Put the cursor somewhere without redrawing: for use inside `edit`. */
  place(patch: Partial<Cursor>) {
    this.anchor = null;
    this.cursor = { ...this.cursor, ...patch };
  }

  open(dialog: DialogName | null) {
    this.dialog = dialog;
    this.emit();
  }

  set<K extends "selecting" | "allTracks" | "notation" | "horizontal" | "zoom" | "loop" | "metronome" | "countIn" | "speed">(key: K, value: this[K]) {
    (this as Editor)[key] = value as never;
    this.emit();
  }

  // ------------------------------------------------------------ document

  load(score: Score, fileName = "", savedAlready = true) {
    this.score = score;
    this.snapshot = d.pack(score);
    this.saved = savedAlready ? this.snapshot : "";
    this.fileName = fileName;
    this.undoSteps = [];
    this.redoSteps = [];
    this.anchor = null;
    this.typed = null;
    const strings = score.tracks[0].staves[0].tuning.length;
    this.cursor = { track: 0, staff: 0, bar: 0, voice: 0, beat: 0, string: strings || 1 };
    this.docVersion++;
    this.emit();
  }

  get dirty() {
    return this.snapshot !== this.saved;
  }
  markSaved(fileName?: string) {
    this.saved = this.snapshot;
    if (fileName) this.fileName = fileName;
    this.emit();
  }

  /**
   * The only way the score changes. `fn` mutates it (and may move the cursor); returning a string cancels with that
   * message. The score is then rebuilt from its snapshot so every derived link is right, and an undo step is kept.
   */
  edit(fn: () => string | null | void, opts: { merge?: boolean } = {}): boolean {
    const before: Step = { snapshot: this.snapshot, cursor: { ...this.cursor } };
    let next: string;
    try {
      const error = fn();
      if (error) {
        this.score = d.unpack(before.snapshot);
        this.cursor = before.cursor;
        this.docVersion++;
        this.notify(error);
        return false;
      }
      next = d.pack(this.score);
      if (next === before.snapshot) {
        this.emit();
        return false;
      }
      this.score = d.unpack(next);
    } catch (e) {
      console.error(e);
      this.score = d.unpack(before.snapshot);
      this.cursor = before.cursor;
      this.docVersion++;
      this.notify("That change couldn't be made.");
      return false;
    }
    this.snapshot = next;
    if (!opts.merge) {
      this.undoSteps.push(before);
      if (this.undoSteps.length > UNDO_LIMIT) this.undoSteps.shift();
    }
    this.redoSteps = [];
    this.cursor = d.clampCursor(this.score, this.cursor);
    this.docVersion++;
    this.emit();
    return true;
  }

  /** Mute, solo, volume and pan: saved with the song, but no redraw, no undo step and playback carries on. */
  setMix(index: number, patch: Partial<Pick<model.PlaybackInformation, "isMute" | "isSolo" | "volume" | "balance">>) {
    Object.assign(this.score.tracks[index].playbackInfo, patch);
    this.snapshot = d.pack(this.score);
    this.emit();
  }

  private travel(take: Step[], give: Step[]) {
    const step = take.pop();
    if (!step) return;
    give.push({ snapshot: this.snapshot, cursor: { ...this.cursor } });
    this.snapshot = step.snapshot;
    this.score = d.unpack(step.snapshot);
    this.cursor = d.clampCursor(this.score, step.cursor);
    this.anchor = null;
    this.typed = null;
    this.docVersion++;
    this.emit();
  }
  undo = () => this.travel(this.undoSteps, this.redoSteps);
  redo = () => this.travel(this.redoSteps, this.undoSteps);
  get canUndo() {
    return this.undoSteps.length > 0;
  }
  get canRedo() {
    return this.redoSteps.length > 0;
  }

  // ------------------------------------------------------------ reading

  get track() {
    return d.trackAt(this.score, this.cursor);
  }
  get staff() {
    return d.staffAt(this.score, this.cursor);
  }
  get kind() {
    return d.staffKind(this.staff);
  }
  get masterBar() {
    return this.score.masterBars[this.cursor.bar];
  }
  get bar() {
    return d.barAt(this.score, this.cursor);
  }
  get beat(): Beat | undefined {
    return d.beatAt(this.score, this.cursor);
  }
  get note(): Note | undefined {
    return this.kind === "strings" ? d.noteAt(this.score, this.cursor) : this.beat?.notes[0];
  }

  /** The beats an action applies to: the selection, else the beat under the cursor. */
  beats(): Beat[] {
    if (this.anchor) return d.beatsBetween(this.score, this.cursor, this.anchor, this.cursor);
    return this.beat ? [this.beat] : [];
  }
  /** The notes an action applies to. */
  notes(): Note[] {
    if (!this.anchor && this.kind === "strings") return this.note ? [this.note] : [];
    return this.beats().flatMap((b) => b.notes);
  }
  get selectedBars(): [number, number] {
    const a = this.anchor?.bar ?? this.cursor.bar;
    return [Math.min(a, this.cursor.bar), Math.max(a, this.cursor.bar)];
  }

  // ------------------------------------------------------------ moving

  private move(patch: Partial<Cursor>, extend = false) {
    const keepAnchor = extend || this.selecting;
    if (keepAnchor) this.anchor ??= { bar: this.cursor.bar, beat: this.cursor.beat };
    else this.anchor = null;
    const track = patch.track ?? this.cursor.track;
    const staff = patch.staff ?? this.cursor.staff;
    // a selection can't span tracks, staves or voices
    if (track !== this.cursor.track || staff !== this.cursor.staff || (patch.voice ?? this.cursor.voice) !== this.cursor.voice) this.anchor = null;
    this.cursor = d.clampCursor(this.score, { ...this.cursor, ...patch });
    this.typed = null;
    this.emit();
  }

  goTo(patch: Partial<Cursor>, extend = false) {
    this.move(patch, extend);
  }
  setTrack(track: number) {
    const staff = this.score.tracks[track].staves[0];
    this.move({ track, staff: 0, beat: 0, string: staff.tuning.length || 1 });
  }
  setVoice(voice: number) {
    this.move({ voice, beat: 0 });
  }
  clearSelection() {
    this.anchor = null;
    this.selecting = false;
    this.emit();
  }
  selectAll() {
    const last = this.score.masterBars.length - 1;
    this.anchor = { bar: 0, beat: 0 };
    this.cursor = d.clampCursor(this.score, { ...this.cursor, bar: last, beat: 1e6 });
    this.emit();
  }

  up = () => this.move({ string: this.cursor.string + 1 });
  down = () => this.move({ string: this.cursor.string - 1 });

  left = (extend = false) => {
    const c = this.cursor;
    if (c.beat > 0) return this.move({ beat: c.beat - 1 }, extend);
    if (c.bar === 0) return;
    const beats = this.staff.bars[c.bar - 1].voices[c.voice]?.beats.length ?? 1;
    this.move({ bar: c.bar - 1, beat: beats - 1 }, extend);
  };

  /** Next beat. Past the last one it adds a beat while the bar has room, then moves on, adding bars at the end. */
  right = (extend = false) => {
    const c = this.cursor;
    const voice = d.voiceAt(this.score, c);
    if (voice && c.beat < voice.beats.length - 1) return this.move({ beat: c.beat + 1 }, extend);
    const selecting = extend || this.selecting;
    const here = voice?.beats[c.beat];
    if (!selecting && here && !d.isBlankBeat(here) && d.barFill(this.score, voice, c.bar) === "under") {
      this.anchor = null;
      this.edit(() => {
        const v = d.voiceAt(this.score, this.cursor)!;
        const beat = d.newBeat(this.duration);
        beat.dots = this.dots;
        d.setTriplet(beat, this.triplet);
        d.insertBeat(v, this.cursor.beat + 1, beat);
        this.cursor = { ...this.cursor, beat: this.cursor.beat + 1 };
      });
      this.typed = null;
      return;
    }
    if (c.bar < this.score.masterBars.length - 1) return this.move({ bar: c.bar + 1, beat: 0 }, extend);
    if (selecting || this.score.masterBars.length >= d.MAX_BARS) return;
    this.anchor = null;
    this.edit(() => {
      d.insertBars(this.score, this.score.masterBars.length);
      this.cursor = { ...this.cursor, bar: this.cursor.bar + 1, beat: 0 };
    });
    this.typed = null;
  };

  prevBar = (extend = false) => this.move({ bar: this.cursor.bar - (this.cursor.beat === 0 ? 1 : 0), beat: 0 }, extend);
  nextBar = (extend = false) => this.move({ bar: this.cursor.bar + 1, beat: 0 }, extend);
  first = (extend = false) => this.move({ bar: 0, beat: 0 }, extend);
  last = (extend = false) => this.move({ bar: this.score.masterBars.length - 1, beat: 0 }, extend);

  // ------------------------------------------------------------ entering

  private audition() {
    const note = this.note;
    if (note && !this.playing) this.player?.audition(note);
  }

  /** Type a fret on the current string. A second digit soon after makes frets 10 and up. */
  typeDigit(digit: number) {
    if (this.kind !== "strings") return;
    const c = this.cursor;
    const key = `${c.track}/${c.staff}/${c.bar}/${c.voice}/${c.beat}/${c.string}`;
    const now = Date.now();
    const prev = this.typed;
    const two = prev && prev.key === key && now - prev.time < TYPING_MS && prev.fret > 0 && prev.fret * 10 + digit <= d.MAX_FRET;
    this.enterFret(two ? prev.fret * 10 + digit : digit, !!two);
    this.typed = { key, fret: two ? prev.fret * 10 + digit : digit, time: now };
  }

  enterFret(fret: number, merge = false) {
    if (this.kind !== "strings") return;
    this.anchor = null;
    this.typed = null;
    this.edit(() => {
      d.ensureVoice(this.score, this.cursor);
      const beat = this.beat!;
      d.prepareBeat(beat, this.duration, this.dots, this.triplet);
      d.setFret(beat, this.cursor.string, fret);
    },
    { merge },
  );
  this.audition();
  }

  /** A drum hit or a piano key: added to the beat, or removed if already there. */
  enterPitch(midi: number) {
    if (this.kind === "strings") return;
    this.anchor = null;
    let added = -1;
    this.edit(() => {
      d.ensureVoice(this.score, this.cursor);
      const beat = this.beat!;
      d.prepareBeat(beat, this.duration, this.dots, this.triplet);
      const note = d.togglePitch(this.track, beat, midi);
      if (note) added = beat.notes.indexOf(note);
    });
    const note = added >= 0 ? this.beat?.notes[added] : undefined;
    if (note) this.player?.audition(note);
  }

  rest() {
    this.edit(() => {
      d.ensureVoice(this.score, this.cursor);
      for (const beat of this.beats()) {
        if (!this.anchor && (d.isBlankBeat(beat) || !beat.notes.length)) {
          beat.duration = this.duration;
          beat.dots = this.dots;
          d.setTriplet(beat, this.triplet);
        }
        beat.isEmpty = false;
        for (const n of [...beat.notes]) d.removeNote(beat, n);
      }
    });
  }

  remove() {
    if (this.anchor) {
      const [first] = this.beats();
      if (!first) return;
      const at = { bar: first.voice.bar.index, beat: first.index };
      this.edit(() => {
        d.deleteBeats(this.beats());
        this.cursor = { ...this.cursor, ...at };
        this.anchor = null;
      });
      return;
    }
    const note = this.kind === "strings" ? this.note : undefined;
    this.edit(() => {
      const beat = this.beat;
      if (!beat) return;
      if (note) d.removeNote(beat, note);
      else if (beat.notes.length && this.kind !== "strings") for (const n of [...beat.notes]) d.removeNote(beat, n);
      else if (!beat.notes.length) {
        d.deleteBeats([beat]);
        this.cursor = { ...this.cursor, beat: Math.max(0, this.cursor.beat - 1) };
      }
    });
    this.typed = null;
  }

  insertBeat() {
    this.anchor = null;
    this.edit(() => {
      const voice = d.ensureVoice(this.score, this.cursor);
      const beat = d.newBeat(this.duration);
      d.insertBeat(voice, this.cursor.beat, beat);
    });
  }
  deleteBeat() {
    this.edit(() => {
      d.deleteBeats(this.beats());
      this.anchor = null;
    });
  }

  // ------------------------------------------------------------ rhythm

  private rhythm(apply: (beat: Beat) => void) {
    const beats = this.beats().filter((b) => this.anchor || !d.isBlankBeat(b));
    if (!beats.length) return this.emit();
    this.edit(() => beats.forEach(apply));
  }
  setDuration(duration: model.Duration) {
    this.duration = duration;
    this.rhythm((b) => (b.duration = duration));
  }
  /** +1 = half as long, -1 = twice as long. */
  stepDuration(dir: 1 | -1) {
    const next = dir > 0 ? this.duration * 2 : this.duration / 2;
    if (next >= 1 && next <= 64) this.setDuration(next as model.Duration);
  }
  toggleDot(dots: 1 | 2 = 1) {
    this.dots = (this.currentDots === dots ? 0 : dots) as number;
    const value = this.dots;
    this.rhythm((b) => (b.dots = value));
  }
  toggleTriplet() {
    this.triplet = !this.currentTriplet;
    const on = this.triplet;
    this.rhythm((b) => d.setTriplet(b, on));
  }
  setTuplet(n: number) {
    this.triplet = n === 3;
    this.rhythm((b) => d.setTuplet(b, n));
  }
  /** What the toolbar shows: the beat under the cursor, or what the next one will be. */
  get currentDuration() {
    const b = this.beat;
    return b && !d.isBlankBeat(b) ? b.duration : this.duration;
  }
  get currentDots() {
    const b = this.beat;
    return b && !d.isBlankBeat(b) ? b.dots : this.dots;
  }
  get currentTriplet() {
    const b = this.beat;
    return b && !d.isBlankBeat(b) ? b.tupletNumerator === 3 : this.triplet;
  }

  // ------------------------------------------------------------ effects

  /** Switch something on for all target notes, or off when they all have it already. */
  toggleNotes(has: (n: Note) => boolean, set: (n: Note, on: boolean) => void, needs?: string) {
    const notes = this.notes();
    if (!notes.length) return this.notify("Put the cursor on a note first.");
    const on = !notes.every(has);
    this.edit(() => notes.forEach((n) => set(n, on)));
    // alphaTab drops links that have nothing to connect to
    if (on && needs && !this.notes().some(has)) this.notify(needs);
  }
  toggleBeats(has: (b: Beat) => boolean, set: (b: Beat, on: boolean) => void) {
    const beats = this.beats();
    if (!beats.length) return;
    const on = !beats.every(has);
    this.edit(() => {
      for (const b of beats) {
        b.isEmpty = false;
        set(b, on);
      }
    });
  }

  tie() {
    const beat = this.beat;
    // on a beat with nothing on this string, tie from the previous note (as Guitar Pro does)
    if (!this.anchor && beat && !this.note && this.kind === "strings") {
      let prev: Beat | null = beat.previousBeat;
      const found = prev?.notes.find((n) => n.string === this.cursor.string);
      if (!found) {
        prev = null;
        return this.notify("There is no note before this one to tie to.");
      }
      this.edit(() => {
        d.prepareBeat(this.beat!, this.duration, this.dots, this.triplet);
        d.setFret(this.beat!, this.cursor.string, found.fret).isTieDestination = true;
      });
      return;
    }
    this.toggleNotes(
      (n) => n.isTieDestination,
      (n, on) => (n.isTieDestination = on),
      "A tie needs the same note just before it.",
    );
  }

  transpose(semitones: number) {
    const notes = this.notes();
    if (!notes.length) return;
    this.edit(() => (d.transpose(notes, semitones) ? null : "Those notes can't move that far."));
    this.audition();
  }

  moveString(dir: 1 | -1) {
    const note = this.note;
    if (this.kind !== "strings" || !note) return;
    this.anchor = null;
    this.edit(() => {
      if (!d.moveString(this.staff, this.beat!, this.note!, dir)) return "That note can't be played on that string.";
      this.cursor = { ...this.cursor, string: this.cursor.string + dir };
    });
  }

  // ------------------------------------------------------------ clipboard and bars

  get canPaste() {
    return !!clipboard;
  }
  copy() {
    clipboard = d.copyRange(this.score, this.cursor, this.anchor ?? this.cursor, this.cursor);
    this.selecting = false;
    this.notify(this.anchor ? "Copied the selection." : "Copied the beat.");
  }
  cut() {
    clipboard = d.copyRange(this.score, this.cursor, this.anchor ?? this.cursor, this.cursor);
    this.deleteBeat();
    this.selecting = false;
  }
  paste() {
    const clip = clipboard;
    if (!clip) return;
    this.anchor = null;
    this.selecting = false;
    this.edit(() => d.paste(this.score, this.cursor, clip));
  }
  /** Select whole bars from the one under the cursor. */
  selectBar() {
    const [a, b] = this.selectedBars;
    this.anchor = { bar: a, beat: 0 };
    this.cursor = d.clampCursor(this.score, { ...this.cursor, bar: b, beat: 1e6 });
    this.emit();
  }

  insertBar(after = false) {
    const index = this.cursor.bar + (after ? 1 : 0);
    this.anchor = null;
    this.edit(() => {
      d.insertBars(this.score, index);
      this.cursor = { ...this.cursor, bar: index, beat: 0 };
    });
  }
  deleteBar() {
    const [a, b] = this.selectedBars;
    this.anchor = null;
    this.edit(() => {
      d.deleteBars(this.score, a, b - a + 1);
      this.cursor = { ...this.cursor, bar: a, beat: 0 };
    });
  }
  duplicateBar() {
    const bar = this.cursor.bar;
    this.anchor = null;
    this.edit(() => {
      d.duplicateBar(this.score, bar);
      this.cursor = { ...this.cursor, bar: bar + 1, beat: 0 };
    });
  }
}
