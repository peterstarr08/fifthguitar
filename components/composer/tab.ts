import { PPQ, barTicks, noteName, type Note, type Project, type Track } from "./model";
import { capoOf, positionsFor, tuningOf } from "./fretting";

/*
 * Turns one track into alphaTex, the text format alphaTab renders (the same engraver Guitar Pro style tabs come
 * from: staff + tab, rhythm stems and beams, bends, slides, dead notes, grace notes, tuplets, tuning, capo).
 * Pure functions, no DOM, so the rhythm maths can be checked against synthetic notes.
 *
 * Rhythm: the roll has no beats, only notes at ticks, so the tab is built the way a transcriber would: each
 * group of simultaneous notes becomes one beat that lasts until the next group (a rest fills the gap when the
 * notes are shorter), and a length that is not one note value is split into tied pieces. Grace notes are written
 * as grace beats (they take no room in the bar) in front of the note they lead into.
 */

const GRID = 10; // onsets snap to this many ticks (1/48 of a quarter: fine enough for 1/32 triplets)
const REST_MIN = 60; // a gap shorter than a 1/32 is absorbed into the beat instead of getting a rest

interface Piece {
  denom: number; // 1, 2, 4 ... 64
  dot: boolean;
  tup: boolean;
  ticks: number;
}

const PIECES: Piece[] = (() => {
  const out: Piece[] = [];
  for (const denom of [1, 2, 4, 8, 16, 32, 64]) {
    const t = (PPQ * 4) / denom;
    out.push({ denom, dot: false, tup: false, ticks: t });
    out.push({ denom, dot: true, tup: false, ticks: t * 1.5 });
    out.push({ denom, dot: false, tup: true, ticks: (t * 2) / 3 });
  }
  return out.sort((a, b) => b.ticks - a.ticks);
})();

/** Split a length into note values: whole bars of one value if it fits, else the shortest chain that adds up. */
export function splitLength(ticks: number): Piece[] {
  const run = (pool: Piece[]) => {
    const got: Piece[] = [];
    let left = ticks;
    while (left >= 19) {
      const p = pool.find((q) => q.ticks <= left + 1);
      if (!p) break;
      got.push(p);
      left -= p.ticks;
    }
    return { got, left };
  };
  const plain = run(PIECES.filter((p) => !p.tup));
  const trip = run(PIECES.filter((p) => !p.dot));
  if (plain.left < GRID && (plain.got.length <= trip.got.length || trip.left >= GRID)) return plain.got;
  if (trip.left < GRID) return trip.got;
  return plain.got.length ? plain.got : trip.got;
}

const dur = (p: Piece) => `.${p.denom}`;
const beatProps = (p: Piece, extra: string[]) => {
  const props = [...extra];
  if (p.dot) props.push("d");
  if (p.tup) props.push("tu 3");
  return props.length ? ` {${props.join(" ")}}` : "";
};

function bendText(n: Note): string {
  const pts = n.bend;
  if (!pts || pts.length < 1 || !pts.some((p) => p.semis)) return "";
  const list = pts.map((p) => [Math.round(Math.min(1, Math.max(0, p.t)) * 60), Math.round(p.semis * 2)]);
  if (list[list.length - 1][0] < 60) list.push([60, list[list.length - 1][1]]);
  if (list.length < 2) list.unshift([0, 0]);
  return `b (${list.map((p) => p.join(" ")).join(" ")})`;
}

interface Group {
  start: number; // where the beat is written (snapped)
  notes: Note[];
  graces: Note[][]; // grace chords in front of this beat, in order
  graceOn: boolean;
}

export interface TabBeat {
  bar: number;
  index: number; // position among the bar's beats in the rendered score (grace beats included)
  tick: number; // model tick the beat starts at
  grace: boolean;
}

export interface TabText {
  tex: string;
  beats: TabBeat[];
  bars: number;
  skipped: number; // notes no string can reach with the current tuning / capo
}

const snap = (t: number) => Math.round(t / GRID) * GRID;
const esc = (s: string) => s.replace(/["\\]/g, " ").replace(/[\r\n]+/g, " ");

export function buildTabText(project: Project, track: Track): TabText {
  const tuning = tuningOf(track);
  const capo = capoOf(track);
  const pos = positionsFor(track);
  const bar = barTicks(project);

  let skipped = 0;
  const playable = track.notes.filter((n) => (pos.has(n.id) ? true : (skipped++, false)));
  const mains = new Map<number, Group>();
  const graceNotes = playable.filter((n) => n.grace);
  for (const n of playable) {
    if (n.grace) continue;
    const t = snap(n.tick);
    (mains.get(t) ?? mains.set(t, { start: t, notes: [], graces: [], graceOn: false }).get(t)!).notes.push(n);
  }
  const order = [...mains.keys()].sort((a, b) => a - b);
  // graces go in front of the first beat that starts after them; an "on the beat" grace pulls that beat's written start back to it
  const byTick = new Map<number, Note[]>();
  for (const g of graceNotes) (byTick.get(snap(g.tick)) ?? byTick.set(snap(g.tick), []).get(snap(g.tick))!).push(g);
  for (const gt of [...byTick.keys()].sort((a, b) => a - b)) {
    const to = order.find((t) => t > gt);
    if (to === undefined) {
      skipped += byTick.get(gt)!.length;
      continue;
    }
    const grp = mains.get(to)!;
    grp.graces.push(byTick.get(gt)!);
    if (byTick.get(gt)![0].grace === "on") grp.graceOn = true;
  }
  const groups = order
    .map((t) => mains.get(t)!)
    .map((g) => {
      if (g.graceOn) g.start = Math.min(g.start, snap(g.graces.find((c) => c[0].grace === "on")![0].tick));
      return g;
    })
    .sort((a, b) => a.start - b.start);

  const lastEnd = Math.max(0, ...playable.map((n) => n.tick + n.dur));
  const nBars = Math.max(1, Math.min(project.bars, Math.ceil(lastEnd / bar)));

  const noteText = (n: Note, tied: boolean) => {
    const p = pos.get(n.id)!;
    if (tied) return `-.${p.str}`;
    const fx: string[] = [];
    const bend = bendText(n);
    if (bend) fx.push(bend);
    if (n.vib) fx.push("v");
    if (n.pm) fx.push("pm");
    if (n.glide) fx.push("sl");
    return `${n.dead ? "x" : p.fret}.${p.str}${fx.length ? `{${fx.join(" ")}}` : ""}`;
  };
  const chord = (notes: Note[], tied: boolean) => {
    const sorted = [...notes].sort((a, b) => pos.get(a.id)!.str - pos.get(b.id)!.str);
    const parts = sorted.map((n) => noteText(n, tied));
    return parts.length === 1 ? parts[0] : `(${parts.join(" ")})`;
  };

  const lines: string[] = [];
  const beats: TabBeat[] = [];
  let gi = 0;
  for (let b = 0; b < nBars; b++) {
    const b0 = b * bar;
    const b1 = b0 + bar;
    const out: string[] = [];
    let idx = 0;
    const rest = (from: number, len: number) => {
      let at = from;
      for (const p of splitLength(len)) {
        out.push(`r${dur(p)}${beatProps(p, [])}`);
        beats.push({ bar: b, index: idx++, tick: at, grace: false });
        at += p.ticks;
      }
    };
    const inBar: Group[] = [];
    while (gi < groups.length && groups[gi].start < b1) inBar.push(groups[gi++]);
    let cursor = b0;
    inBar.forEach((g, i) => {
      const start = Math.max(g.start, cursor);
      if (start > cursor) rest(cursor, start - cursor);
      const next = i + 1 < inBar.length ? inBar[i + 1].start : b1;
      const span = Math.max(0, next - start);
      const sustain = Math.max(...g.notes.map((n) => n.tick + n.dur)) - start;
      // a sloppy length (100 ticks) is written as the nearest value on the grid the beat itself sits on
      const unit = span % 60 === 0 ? 60 : span % 40 === 0 ? 40 : 30;
      const held = span - sustain < REST_MIN ? span : Math.min(span, Math.max(unit, Math.round(sustain / unit) * unit));
      const allDead = g.notes.every((n) => n.dead);
      for (const chordGrace of g.graces) {
        const gp = splitLength(120)[0] ?? PIECES[0];
        const fx = ["gr" + (chordGrace[0].grace === "on" ? " ob" : "")];
        out.push(`${chord(chordGrace, false)}${dur(gp)} {${fx.join(" ")}}`);
        beats.push({ bar: b, index: idx++, tick: snap(chordGrace[0].tick), grace: true });
      }
      let at = start;
      // a dead note is a hit, not a held tone: never tied across, the rest of its length is a rest
      const pieces = splitLength(held);
      const shown = allDead ? pieces.slice(0, 1) : pieces;
      shown.forEach((p, k) => {
        out.push(`${chord(g.notes, k > 0)}${dur(p)}${beatProps(p, [])}`);
        beats.push({ bar: b, index: idx++, tick: at, grace: false });
        at += p.ticks;
      });
      const written = shown.reduce((a, p) => a + p.ticks, 0);
      if (span - written >= GRID) rest(start + written, span - written);
      cursor = start + span;
    });
    if (cursor < b1) rest(cursor, b1 - cursor);
    lines.push(out.join(" ") + " |");
  }

  const head = [
    `\\title "${esc(project.name)}"`,
    `\\subtitle "${esc(track.name)}"`,
    `\\tempo ${Math.round(project.tempo)}`,
    `\\ts ${project.beatsPerBar} ${project.beatUnit}`,
    `\\tuning ${tuning.map((p) => noteName(p)).join(" ")}`,
    ...(capo ? [`\\capo ${capo}`] : []),
  ];
  // the lone "." ends the header: otherwise the tuning list keeps reading and can swallow the start of the first beat
  return { tex: head.join("\n") + "\n.\n" + lines.join("\n"), beats, bars: nBars, skipped };
}
