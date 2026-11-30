import { voiceChord, type Chord } from "./chords";
import { BEND_PRESETS, PITCH_MAX, drumRows, PITCH_MIN, barTicks, gridTicks, newId, sameBend, totalTicks, type Note, type Project, type TrackKind } from "./model";
import { hasScale, inScale, snapToScale, stepInScale } from "./scales";
import type { Store } from "./store";

let clipboard: Note[] = []; // ticks relative to the earliest copied note

const selected = (s: Store) => (s.track.hidden ? [] : s.track.notes.filter((n) => s.selection.has(n.id)));
const grid = (s: Store) => gridTicks(s.project, s.gridDiv);

export const rowOfPitch = (kind: string, pitch: number) =>
  kind === "drums" ? drumRows.list.findIndex((r) => r.note === pitch) : PITCH_MAX - pitch;
export const pitchOfRow = (kind: string, row: number) =>
  kind === "drums" ? (drumRows.list[row]?.note ?? 36) : PITCH_MAX - row;
export const rowCount = (kind: string) =>
  kind === "drums" ? drumRows.list.length : PITCH_MAX - PITCH_MIN + 1;

export function selectAll(s: Store) {
  if (s.track.hidden) return;
  s.selection = new Set(s.scopeNotes().map((n) => n.id));
  s.emit("project");
}

export function deleteSelected(s: Store) {
  if (!s.selection.size) return;
  s.edit(() => (s.track.notes = s.track.notes.filter((n) => !s.selection.has(n.id))));
  s.selection.clear();
  s.emit("project");
}

/**
 * Move the selection by `dTick` and `dRow` rows (rows run top-down, so +1 is one semitone lower). With
 * scale lock on, a one-row move steps to the next note of the scale instead of the next semitone.
 */
export function nudge(s: Store, dTick: number, dRow: number): number | null {
  const sel = selected(s);
  if (!sel.length) return null;
  const kind = s.track.kind;
  const stepScale = s.lock && kind !== "drums" && hasScale(s.project) && dRow !== 0 && Math.abs(dRow) < 12;
  if (!stepScale) {
    const rows = sel.map((n) => rowOfPitch(kind, n.pitch));
    dRow = Math.max(-Math.min(...rows), Math.min(dRow, rowCount(kind) - 1 - Math.max(...rows)));
  }
  const minTick = Math.min(...sel.map((n) => n.tick));
  dTick = Math.max(dTick, -minTick);
  s.edit(() =>
    sel.forEach((n) => {
      n.tick += dTick;
      n.pitch = stepScale ? stepInScale(s.project, n.pitch, -dRow) : pitchOfRow(kind, rowOfPitch(kind, n.pitch) + dRow);
    }),
  );
  return sel[0].pitch;
}

export function resize(s: Store, delta: number) {
  const sel = selected(s);
  s.edit(() => sel.forEach((n) => (n.dur = Math.max(15, n.dur + delta))));
}

export function velocity(s: Store, delta: number) {
  const sel = selected(s);
  s.edit(() => sel.forEach((n) => (n.vel = Math.max(1, Math.min(127, n.vel + delta)))));
}

/** Snap starts to the grid (selection, or the whole track if nothing is selected). */
export function quantize(s: Store) {
  const g = grid(s);
  const sel = s.selection.size ? selected(s) : s.track.hidden ? [] : s.scopeNotes();
  s.edit(() => sel.forEach((n) => (n.tick = Math.round(n.tick / g) * g)));
}

export function copy(s: Store) {
  const sel = selected(s);
  if (!sel.length) return;
  const t0 = Math.min(...sel.map((n) => n.tick));
  clipboard = sel.map((n) => ({ ...n, item: undefined, tick: n.tick - t0 })); // owner is decided again where it lands
}

export function cut(s: Store) {
  copy(s);
  deleteSelected(s);
}

function insert(s: Store, notes: Note[], at: number) {
  if (s.track.hidden) return void s.toast("This track is hidden: show it (eye icon, H) to edit it.");
  const made = notes.map((n) => ({ ...n, id: newId(), item: undefined, tick: n.tick + at })); // untagged: fitItems gives them to the item they land in
  s.edit(() => {
    s.track.notes.push(...made);
    const need = Math.max(...made.map((n) => n.tick + n.dur));
    const p = s.project;
    if (need > totalTicks(p)) p.bars = Math.ceil(need / barTicks(p));
  });
  s.selection = new Set(made.map((n) => n.id));
  s.emit("project");
}

export function paste(s: Store, atTick: number) {
  if (!clipboard.length) return;
  const g = grid(s);
  insert(s, clipboard, s.snap ? Math.round(atTick / g) * g : atTick);
}

/** Duplicate the selection right after itself, rounded up to a whole bar so loops stay in time. */
export function duplicate(s: Store) {
  const sel = selected(s);
  if (!sel.length) return;
  const bar = barTicks(s.project);
  const t0 = Math.min(...sel.map((n) => n.tick));
  const span = Math.max(...sel.map((n) => n.tick + n.dur)) - t0;
  const shift = Math.ceil(span / bar) * bar;
  insert(s, sel, shift);
}

/** Toggle "slide into the next note" on the selection (all on unless they already are). */
export function toggleGlide(s: Store) {
  const sel = selected(s);
  if (!sel.length) return;
  const on = !sel.every((n) => n.glide);
  s.edit(() => sel.forEach((n) => (n.glide = on ? true : undefined)));
}

const bendIndex = (n: Note) => Math.max(0, BEND_PRESETS.findIndex((b) => sameBend(b.curve, n.bend)));

/** Step the selection through the bend presets (none, 1/2 ... 2, bend + release, pre-bend + release), starting from the first note's. */
export function cycleBend(s: Store, dir = 1) {
  const sel = selected(s);
  if (!sel.length) return;
  const kind = s.track.kind;
  if (kind === "drums" || kind === "none") return;
  const next = BEND_PRESETS[(bendIndex(sel[0]) + dir + BEND_PRESETS.length) % BEND_PRESETS.length];
  s.edit(() => sel.forEach((n) => (n.bend = next.curve ? next.curve.map((p) => ({ ...p })) : undefined)));
  s.toast(kind === "synth" ? `${next.label} (only the guitar and bass tracks play bends)` : next.label, 1800);
}

/** Toggle vibrato on the selection (all on unless they already are). */
export function toggleVibrato(s: Store) {
  const sel = selected(s);
  if (!sel.length || s.track.kind === "drums" || s.track.kind === "none") return;
  const on = !sel.every((n) => n.vib);
  s.edit(() => sel.forEach((n) => (n.vib = on ? true : undefined)));
  s.toast(on ? "Vibrato on" : "Vibrato off", 1400);
}

/** Toggle palm mute on the selection (all on unless they already are). */
export function togglePalmMute(s: Store) {
  const sel = selected(s);
  if (!sel.length || s.track.kind === "drums" || s.track.kind === "none") return;
  const on = !sel.every((n) => n.pm);
  s.edit(() => sel.forEach((n) => (n.pm = on ? true : undefined)));
  s.toast(on ? "Palm mute on" : "Palm mute off", 1400);
}

/** Add notes (optionally clearing some first) as ONE undo step; grows the project to fit; selects the new notes. */
function addNotes(s: Store, notes: Note[], clear?: (n: Note) => boolean) {
  if (s.track.hidden) return void s.toast("This track is hidden: show it (eye icon, H) to edit it.");
  s.edit(() => {
    if (clear) s.track.notes = s.track.notes.filter((n) => !clear(n));
    s.track.notes.push(...notes);
    const need = Math.max(...notes.map((n) => n.tick + n.dur));
    const p = s.project;
    if (need > totalTicks(p)) p.bars = Math.min(256, Math.ceil(need / barTicks(p)));
  });
  s.selection = new Set(notes.map((n) => n.id));
  s.emit("project");
}

// ---- chord stamp ----------------------------------------------------------------------------

export type ChordStyle = "block" | "strumDown" | "strumUp" | "arpUp" | "arpDown" | "arpUpDown" | "octaves" | "scaleRun";
export const CHORD_STYLES: [ChordStyle, string][] = [
  ["block", "Block"],
  ["strumDown", "Strum ↓"],
  ["strumUp", "Strum ↑"],
  ["arpUp", "Arpeggio ↑"],
  ["arpDown", "Arpeggio ↓"],
  ["arpUpDown", "Arpeggio ↕"],
  ["octaves", "Octave bounce"],
  ["scaleRun", "Scale run ↑"],
];

export interface StampOpts {
  chord: Chord;
  style: ChordStyle;
  len: number; // ticks the stamp fills
  octave: number;
  inversion: number;
  rate: number; // ticks per step for arpeggios / bounce / runs
  spread: number; // ticks between strummed notes
  vel: number;
}

const clampPitch = (p: number) => Math.max(PITCH_MIN, Math.min(PITCH_MAX, p));

/** Build the notes for one stamp (pure; ids are fresh). */
export function buildChordNotes(p: Pick<Project, "key" | "scale">, kind: TrackKind, o: StampOpts, at: number): Note[] {
  let tones = voiceChord(o.chord, kind, o.octave, o.inversion);
  if (kind === "bass" && (o.style === "block" || o.style === "strumDown" || o.style === "strumUp")) tones = [tones[0]]; // roots only
  const mk = (tick: number, dur: number, pitch: number, vel = o.vel): Note => ({
    id: newId(),
    tick,
    dur: Math.max(15, Math.round(dur)),
    pitch: clampPitch(pitch),
    vel: Math.max(1, Math.min(127, Math.round(vel))),
  });
  const stepped = (seq: number[]) => {
    const out: Note[] = [];
    for (let t = 0, i = 0; t < o.len; t += o.rate, i++) out.push(mk(at + t, Math.min(o.rate, o.len - t) * 0.95, seq[i % seq.length]));
    return out;
  };

  switch (o.style) {
    case "block":
      return tones.map((pt) => mk(at, o.len, pt));
    case "strumDown":
    case "strumUp": {
      const order = o.style === "strumDown" ? tones : [...tones].reverse();
      return order.map((pt, i) => mk(at + i * o.spread, o.len - i * o.spread, pt, o.vel - i * 3));
    }
    case "arpUp":
      return stepped(tones);
    case "arpDown":
      return stepped([...tones].reverse());
    case "arpUpDown":
      return stepped([...tones, ...[...tones].reverse().slice(1, -1)]);
    case "octaves":
      return stepped([tones[0], tones[0] + 12]);
    case "scaleRun": {
      // climb the project's actual scale notes from the chord root; with no scale set, the chord root's major/minor
      const root = tones[0];
      const up: number[] = [];
      if (hasScale(p as Project)) {
        for (let pt = snapToScale(p, root); up.length < 22 && pt <= PITCH_MAX; pt++) if (inScale(p, pt)) up.push(pt);
      } else {
        const minor = o.chord.intervals.includes(3) && !o.chord.intervals.includes(4);
        const iv = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
        for (let oct = 0; oct < 3; oct++) for (const i of iv) up.push(root + i + 12 * oct);
      }
      const n = Math.max(2, Math.ceil(o.len / o.rate));
      return stepped([...up.slice(0, Math.max(2, Math.min(n, up.length))), ...up.slice(0, Math.max(0, n - up.length)).reverse()]);
    }
  }
}

/** Stamp a chord / pattern at `at` on the active track as one undo step. */
export function stampChord(s: Store, o: StampOpts, at: number) {
  const notes = buildChordNotes(s.project, s.track.kind, o, at);
  if (notes.length) addNotes(s, notes);
}

// ---- drums: patterns and hat rolls ----------------------------------------------------------

/** One bar of 16ths per drum row: x = hit, o = soft ghost hit, . = rest. Longer/shorter bars tile or cut. */
export const DRUM_PATTERNS: Record<string, Record<number, string>> = {
  Trap: { 36: "x.....x...x.....", 38: "........x.......", 39: "........x.......", 42: "xoxoxoxoxoxoxoxo" },
  "Boom bap": { 36: "x.....x...x...x.", 38: "....x.......x...", 42: "x.x.x.x.x.x.x.x." },
  "Four on the floor": { 36: "x...x...x...x...", 39: "....x.......x...", 42: "x.x.x.x.x.x.x.x.", 46: "..x...x...x...x." },
  "Half-time": { 36: "x.........x.....", 38: "........x.......", 42: "x.x.x.x.x.x.x.x." },
  Drill: { 36: "x.....x...x...x.", 38: "......x.......x.", 42: "xxoxxoxxoxxoxxox" },
};

/** Fill `bars` bars from the bar containing `at` with a pattern, replacing whatever drums were there. */
export function stampPattern(s: Store, name: string, at: number, bars: number) {
  const pat = DRUM_PATTERNS[name];
  if (!pat || s.track.kind !== "drums") return;
  const bar = barTicks(s.project);
  const start = Math.floor(at / bar) * bar;
  const steps = Math.round(bar / 120);
  const notes: Note[] = [];
  for (let b = 0; b < bars; b++) {
    for (const [pitch, row] of Object.entries(pat)) {
      for (let i = 0; i < steps; i++) {
        const c = row[i % row.length];
        if (c === "x" || c === "o") notes.push({ id: newId(), tick: start + b * bar + i * 120, dur: 120, pitch: Number(pitch), vel: c === "x" ? 105 : 62 });
      }
    }
  }
  addNotes(s, notes, (n) => n.tick >= start && n.tick < start + bars * bar);
}

export type RollShape = "up" | "down" | "flat" | "updown";
export const ROLL_SHAPES: [RollShape, string][] = [
  ["up", "Ramp up"],
  ["down", "Ramp down"],
  ["updown", "Swell"],
  ["flat", "Flat"],
];

/** A hat roll: `len` ticks of hits every `rate` ticks with a velocity shape, replacing that row's notes there. */
export function stampRoll(s: Store, o: { at: number; len: number; rate: number; shape: RollShape; pitch: number }) {
  if (s.track.kind !== "drums") return;
  const n = Math.max(1, Math.floor(o.len / o.rate));
  const notes: Note[] = [];
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 1 : i / (n - 1);
    const shape = o.shape === "up" ? f : o.shape === "down" ? 1 - f : o.shape === "updown" ? 1 - Math.abs(2 * f - 1) : 0.6;
    notes.push({ id: newId(), tick: o.at + i * o.rate, dur: Math.max(15, Math.round(o.rate * 0.9)), pitch: o.pitch, vel: Math.round(45 + shape * 65) });
  }
  addNotes(s, notes, (x) => x.pitch === o.pitch && x.tick >= o.at && x.tick < o.at + o.len);
}

// ---- keyboard selection ---------------------------------------------------------------------

/**
 * Step the selection to the previous / next note in time (Ctrl+← / →). With nothing selected it starts from
 * `from` (the playhead). `extend` (Shift) adds the note to the selection instead of replacing it.
 * Returns the newly selected note, or null.
 */
export function selectStep(s: Store, dir: 1 | -1, from: number, extend: boolean): Note | null {
  if (s.track.hidden) return null;
  const ns = [...s.scopeNotes()].sort((a, b) => a.tick - b.tick || b.pitch - a.pitch);
  if (!ns.length) return null;
  const sel = ns.filter((n) => s.selection.has(n.id));
  let pick: Note | undefined;
  if (!sel.length) {
    pick = dir > 0 ? ns.find((n) => n.tick >= from) ?? ns[ns.length - 1] : [...ns].reverse().find((n) => n.tick <= from) ?? ns[0];
  } else {
    // from the edge of the selection in the direction of travel (notes of a chord are visited top to bottom)
    const edge = dir > 0 ? sel[sel.length - 1] : sel[0];
    for (let j = ns.indexOf(edge) + dir; j >= 0 && j < ns.length; j += dir) {
      if (!extend || !s.selection.has(ns[j].id)) { pick = ns[j]; break; }
    }
  }
  if (!pick) return null;
  if (extend) s.selection.add(pick.id);
  else s.selection = new Set([pick.id]);
  s.emit("project");
  return pick;
}

/**
 * Move the selection to the note above / below that sounds at the same time (Ctrl+↑ / ↓): walks through the
 * notes of a chord. `extend` adds it instead.
 */
export function selectVertical(s: Store, dir: 1 | -1, extend: boolean): Note | null {
  if (s.track.hidden) return null;
  const ns = s.scopeNotes();
  const sel = ns.filter((n) => s.selection.has(n.id));
  if (!sel.length) return null;
  const ref = dir > 0 ? sel.reduce((a, b) => (b.pitch > a.pitch ? b : a)) : sel.reduce((a, b) => (b.pitch < a.pitch ? b : a));
  const overlap = (n: Note) => n.tick < ref.tick + ref.dur && n.tick + n.dur > ref.tick;
  const cands = ns.filter((n) => n !== ref && overlap(n) && (dir > 0 ? n.pitch > ref.pitch : n.pitch < ref.pitch) && !(extend && s.selection.has(n.id)));
  if (!cands.length) return null;
  const pick = cands.reduce((a, b) => (Math.abs(b.pitch - ref.pitch) < Math.abs(a.pitch - ref.pitch) || (b.pitch === a.pitch && Math.abs(b.tick - ref.tick) < Math.abs(a.tick - ref.tick)) ? b : a));
  if (extend) s.selection.add(pick.id);
  else s.selection = new Set([pick.id]);
  s.emit("project");
  return pick;
}

/** Shift the start of the selection by `delta` ticks while its end stays put (Alt+[ / ]). */
export function moveStart(s: Store, delta: number) {
  const sel = selected(s);
  if (!sel.length) return;
  const d = Math.max(delta, -Math.min(...sel.map((n) => n.tick)));
  s.edit(() =>
    sel.forEach((n) => {
      const dd = Math.min(d, n.dur - 15);
      n.tick += dd;
      n.dur -= dd;
    }),
  );
}
