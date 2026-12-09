import { unzipSync, strFromU8 } from "fflate";
import { GM_NOTES, PPQ, RIG_V, barTicks, bumpIdPast, migrateProject, newId, padsOf, COLORS, type BendPoint, type Note, type Project, type Track, type TrackKind } from "./model";
import { migrateRig } from "./rig";

/*
 * MusicXML (score-partwise 4.0) save/load.
 *
 * Notes are written as ordinary MusicXML (one <part> per instrument/drum track, polyphony split into
 * voices, bar-crossing notes tied) so the file opens in MuseScore, Dorico, etc. App-only state
 * (presets, mixer, EQ, imported-song alignment, YouTube link) rides along as JSON in a
 * <miscellaneous-field name="fifthguitar">. On load, notes always come from the XML parts and settings
 * from that field; a file without it (from another program) gets tracks guessed from its parts.
 */

const FIELD = "fifthguitar";
const BEND_TAG = "fg-bend:";
const VIB_TAG = "fg-vib";
const PM_TAG = "fg-pm";
const LEG_TAG = "fg-legato";
const DEAD_TAG = "fg-dead";
const ITEM_TAG = "fg-item:"; // id of the MIDI item that owns the note (items may overlap)
const GRACE_TAG = "fg-grace:";
const STEPS: [string, number][] = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
const STEP_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// where each drum row sits on the percussion staff
const DRUM_DISPLAY: Record<number, [string, number]> = {
  35: ["E", 4], 36: ["F", 4], 41: ["D", 4], 43: ["G", 4], 45: ["A", 4], 47: ["B", 4], 38: ["C", 5], 39: ["D", 5], 37: ["E", 5], 44: ["F", 5],
  42: ["G", 5], 46: ["A", 5], 49: ["B", 5], 40: ["C", 6], 48: ["D", 6], 50: ["E", 6], 51: ["F", 6], 57: ["G", 6],
};
export const GM_PROGRAM: Record<string, number> = {
  "Clean Electric": 28, Nylon: 25, Steel: 26, "Jazz Clean": 27, Overdrive: 30, Distortion: 31, Muted: 29,
  Finger: 34, Pick: 35, "Synth Bass": 39, Slap: 37, "808 Sub": 39,
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---- sidecar (settings JSON) ----------------------------------------------------------------

export function toSidecar(p: Project, withNotes: boolean): string {
  return JSON.stringify({
    app: FIELD,
    v: 1,
    project: {
      ...p,
      rigV: RIG_V, // every project in memory is already in the current rig format (loading runs migrateRig)
      tracks: p.tracks.map((t) => (withNotes ? t : { ...t, notes: [] })),
    },
  });
}

export function fromSidecar(json: string): Project | null {
  try {
    const o = JSON.parse(json);
    if (o?.app !== FIELD || !Array.isArray(o.project?.tracks)) return null;
    return migrateRig(migrateProject(o.project as Project));
  } catch {
    return null;
  }
}

// ---- export ---------------------------------------------------------------------------------

interface Seg {
  tick: number;
  dur: number;
  pitch: number;
  vel: number;
  tieStart: boolean;
  tieStop: boolean;
  glide: boolean;
  bend?: BendPoint[];
  vib: boolean;
  pm: boolean;
  leg: boolean;
  str?: number;
  fret?: number;
  dead: boolean;
  item?: number;
  grace?: "before" | "on";
}
interface Group {
  tick: number;
  dur: number;
  segs: Seg[];
}

/** Bend / vibrato as MusicXML <technical>: the standard <bend> for other programs, our exact curve in <other-technical>. */
function technical(s: Seg): string {
  if (!s.bend && !s.vib && !s.pm && !s.leg && s.str === undefined && !s.dead && !s.grace && s.item === undefined) return "";
  let x = "<technical>";
  if (s.str !== undefined && s.fret !== undefined) x += `<string>${s.str}</string><fret>${s.fret}</fret>`;
  if (s.dead) x += `<other-technical>${DEAD_TAG}</other-technical>`;
  if (s.item !== undefined) x += `<other-technical>${ITEM_TAG}${s.item}</other-technical>`;
  if (s.grace) x += `<other-technical>${GRACE_TAG}${s.grace}</other-technical>`;
  if (s.bend) {
    const peak = s.bend.reduce((m, p) => (Math.abs(p.semis) > Math.abs(m) ? p.semis : m), 0);
    const last = s.bend[s.bend.length - 1].semis;
    x += `<bend><bend-alter>${peak}</bend-alter>${s.bend[0].semis ? "<pre-bend/>" : ""}${Math.abs(last) < Math.abs(peak) ? "<release/>" : ""}</bend>`;
    x += `<other-technical>${BEND_TAG}${s.bend.map((p) => `${p.t}:${p.semis}`).join(",")}</other-technical>`;
  }
  if (s.vib) x += `<other-technical>${VIB_TAG}</other-technical>`;
  if (s.pm) x += `<other-technical>${PM_TAG}</other-technical>`;
  if (s.leg) x += `<other-technical>${LEG_TAG}</other-technical>`;
  return x + "</technical>";
}

/** Read bend / vibrato back from a note's <technical>. */
function readTechnical(el: Element, note: Note) {
  for (const t of Array.from(el.querySelectorAll("notations > technical > other-technical"))) {
    const v = t.textContent ?? "";
    if (v === DEAD_TAG) note.dead = true;
    else if (v.startsWith(ITEM_TAG)) note.item = Number(v.slice(ITEM_TAG.length)) || undefined;
    else if (v.startsWith(GRACE_TAG)) note.grace = v.endsWith("on") ? "on" : "before";
    else if (v === VIB_TAG) note.vib = true;
    else if (v === PM_TAG) note.pm = true;
    else if (v === LEG_TAG) note.leg = true;
    else if (v.startsWith(BEND_TAG)) {
      const pts = v.slice(BEND_TAG.length).split(",").map((q) => q.split(":").map(Number));
      if (pts.length && pts.every(([a, b]) => Number.isFinite(a) && Number.isFinite(b))) note.bend = pts.map(([t, semis]) => ({ t, semis }));
    }
  }
  const str = parseInt(el.querySelector("notations > technical > string")?.textContent ?? "", 10);
  const fret = parseInt(el.querySelector("notations > technical > fret")?.textContent ?? "", 10);
  if (str >= 1 && fret >= 0) {
    note.str = str;
    note.fret = fret;
  }
  if (!note.bend) {
    // a bend written by another program: up by bend-alter, or pre-bent, optionally released
    const b = el.querySelector("notations > technical > bend");
    const alter = parseFloat(b?.querySelector("bend-alter")?.textContent ?? "");
    if (b && Number.isFinite(alter) && alter) {
      const pre = !!b.querySelector("pre-bend");
      const rel = !!b.querySelector("release");
      note.bend = pre
        ? [{ t: 0, semis: alter }, ...(rel ? [{ t: 0.4, semis: alter }, { t: 0.7, semis: 0 }] : [])]
        : rel
          ? [{ t: 0, semis: 0 }, { t: 0.25, semis: alter }, { t: 0.55, semis: alter }, { t: 0.85, semis: 0 }]
          : [{ t: 0, semis: 0 }, { t: 0.3, semis: alter }];
    }
  }
}

/** Cut notes at barlines (tied across) and bucket them per measure. */
function segmentByMeasure(notes: Note[], bar: number, bars: number): Seg[][] {
  const out: Seg[][] = Array.from({ length: bars }, () => []);
  for (const n of notes) {
    let t = n.tick;
    const end = n.tick + Math.max(1, n.dur);
    while (t < end) {
      const m = Math.floor(t / bar);
      if (m >= bars) break;
      const stop = Math.min(end, (m + 1) * bar);
      out[m].push({ tick: t, dur: stop - t, pitch: n.pitch, vel: n.vel, tieStop: t > n.tick, tieStart: stop < end, glide: !!n.glide && t === n.tick, bend: t === n.tick ? n.bend : undefined, vib: !!n.vib && t === n.tick, pm: !!n.pm, leg: !!n.leg && t === n.tick, str: t === n.tick ? n.str : undefined, fret: t === n.tick ? n.fret : undefined, dead: !!n.dead, grace: t === n.tick ? n.grace : undefined, item: t === n.tick ? n.item : undefined });
      t = stop;
    }
  }
  return out;
}

/** Same-start, same-length segments become one chord; groups go to the first voice that is free. */
function toVoices(segs: Seg[]): Group[][] {
  segs.sort((a, b) => a.tick - b.tick || a.dur - b.dur || a.pitch - b.pitch);
  const groups: Group[] = [];
  for (const s of segs) {
    const g = groups.find((x) => x.tick === s.tick && x.dur === s.dur);
    if (g) g.segs.push(s);
    else groups.push({ tick: s.tick, dur: s.dur, segs: [s] });
  }
  const lanes: { end: number; groups: Group[] }[] = [];
  for (const g of groups) {
    let lane = lanes.find((l) => l.end <= g.tick);
    if (!lane) lanes.push((lane = { end: 0, groups: [] }));
    lane.groups.push(g);
    lane.end = g.tick + g.dur;
  }
  return lanes.map((l) => l.groups);
}

export function exportMusicXml(p: Project): string {
  const bar = barTicks(p);
  const parts = p.tracks.filter((t) => t.kind !== "none" || t.notes.length); // empty / audio-only tracks have no score part; the sidecar carries them
  const o: string[] = [];
  o.push('<?xml version="1.0" encoding="UTF-8"?>');
  o.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  o.push('<score-partwise version="4.0">');
  o.push(`<work><work-title>${esc(p.name)}</work-title></work>`);
  o.push(`<identification><encoding><software>Fifth Guitar Composer</software></encoding><miscellaneous><miscellaneous-field name="${FIELD}">${esc(toSidecar(p, false))}</miscellaneous-field></miscellaneous></identification>`);
  o.push("<part-list>");
  for (const t of parts) {
    const id = `P${t.id}`;
    o.push(`<score-part id="${id}"><part-name>${esc(t.name)}</part-name>`);
    if (t.kind === "drums") {
      for (const r of padsOf(t)) o.push(`<score-instrument id="${id}-I${r.note}"><instrument-name>${esc(r.name)}</instrument-name></score-instrument>`);
      for (const r of padsOf(t)) o.push(`<midi-instrument id="${id}-I${r.note}"><midi-channel>10</midi-channel><midi-unpitched>${r.note + 1}</midi-unpitched></midi-instrument>`);
    } else {
      o.push(`<score-instrument id="${id}-I1"><instrument-name>${esc(t.preset)}</instrument-name></score-instrument>`);
      o.push(`<midi-instrument id="${id}-I1"><midi-channel>${(parts.indexOf(t) % 9) + 1}</midi-channel><midi-program>${GM_PROGRAM[t.preset] ?? 81}</midi-program></midi-instrument>`);
    }
    o.push("</score-part>");
  }
  o.push("</part-list>");

  for (const t of parts) {
    const id = `P${t.id}`;
    const drums = t.kind === "drums";
    const measures = segmentByMeasure(t.notes, bar, p.bars);
    o.push(`<part id="${id}">`);
    measures.forEach((segs, mi) => {
      o.push(`<measure number="${mi + 1}">`);
      if (mi === 0) {
        const clef = drums ? "<sign>percussion</sign><line>2</line>" : t.kind === "bass" ? "<sign>F</sign><line>4</line>" : t.kind === "guitar" ? "<sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change>" : "<sign>G</sign><line>2</line>";
        o.push(`<attributes><divisions>${PPQ}</divisions><key><fifths>0</fifths></key><time><beats>${p.beatsPerBar}</beats><beat-type>${p.beatUnit}</beat-type></time><clef>${clef}</clef></attributes>`);
        o.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${p.tempo}</per-minute></metronome></direction-type><sound tempo="${p.tempo}"/></direction>`);
      }
      const start = mi * bar;
      const lanes = toVoices(segs);
      if (!lanes.length) o.push(`<note><rest measure="yes"/><duration>${bar}</duration><voice>1</voice></note>`);
      lanes.forEach((groups, li) => {
        const voice = li + 1;
        if (li) o.push(`<backup><duration>${bar}</duration></backup>`);
        let cursor = start;
        const rest = (len: number) => o.push(`<note><rest/><duration>${len}</duration><voice>${voice}</voice></note>`);
        for (const g of groups) {
          if (g.tick > cursor) rest(g.tick - cursor);
          g.segs.forEach((s, si) => {
            let x = "<note>";
            if (si) x += "<chord/>";
            if (drums) {
              const [step, oct] = DRUM_DISPLAY[s.pitch] ?? ["C", 5];
              x += `<unpitched><display-step>${step}</display-step><display-octave>${oct}</display-octave></unpitched>`;
            } else {
              const [step, alter] = STEPS[s.pitch % 12];
              x += `<pitch><step>${step}</step>${alter ? "<alter>1</alter>" : ""}<octave>${Math.floor(s.pitch / 12) - 1}</octave></pitch>`;
            }
            x += `<duration>${s.dur}</duration>`;
            if (s.tieStop) x += '<tie type="stop"/>';
            if (s.tieStart) x += '<tie type="start"/>';
            if (drums) x += `<instrument id="${id}-I${s.pitch}"/>`;
            x += `<voice>${voice}</voice>`;
            if (s.dead) x += "<notehead>x</notehead>";
            if (s.tieStop || s.tieStart || s.glide || s.bend || s.vib || s.pm || s.leg || s.str !== undefined || s.dead || s.grace || s.item !== undefined) x += `<notations>${s.tieStop ? '<tied type="stop"/>' : ""}${s.tieStart ? '<tied type="start"/>' : ""}${s.glide ? '<slide type="start" number="1"/>' : ""}${technical(s)}</notations>`;
            x += "</note>";
            o.push(x.replace("<note>", `<note dynamics="${((s.vel * 100) / 90).toFixed(1)}">`));
          });
          cursor = g.tick + g.dur;
        }
        if (cursor < start + bar) rest(start + bar - cursor);
      });
      o.push("</measure>");
    });
    o.push("</part>");
  }
  o.push("</score-partwise>");
  return o.join("\n");
}

// ---- import ---------------------------------------------------------------------------------

/** Read a .musicxml/.xml or compressed .mxl file to XML text. */
export async function readScoreFile(file: File): Promise<string> {
  if (!/\.mxl$/i.test(file.name)) return file.text();
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const container = files["META-INF/container.xml"];
  let path: string | undefined;
  if (container) path = new DOMParser().parseFromString(strFromU8(container), "application/xml").querySelector("rootfile")?.getAttribute("full-path") ?? undefined;
  path ??= Object.keys(files).find((n) => /\.(xml|musicxml)$/i.test(n) && !n.startsWith("META-INF"));
  if (!path || !files[path]) throw new Error("No score found inside the .mxl file.");
  return strFromU8(files[path]);
}

/** Percussion notes with no pad of their own, mapped onto the nearest General MIDI pad. */
const GM_NEAREST: Record<number, number> = { 52: 49, 53: 51, 54: 42, 55: 49, 56: 37, 58: 49, 59: 51, 60: 50, 61: 47, 62: 37, 63: 45, 64: 43, 65: 48, 66: 47, 67: 37, 68: 37, 69: 42, 70: 42, 71: 37, 72: 37, 73: 37, 74: 37, 75: 37, 76: 37, 77: 37, 78: 37, 79: 37, 80: 37, 81: 37 };
/** Map any GM percussion number onto one of the General MIDI pads (the note itself when it has a pad). */
export function toDrumRow(midi: number): number {
  if (GM_NOTES.has(midi)) return midi;
  return GM_NEAREST[midi] ?? 38;
}

const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.localName === name);
const kid = (el: Element, name: string) => kids(el, name)[0];
const txt = (el: Element | undefined, name: string) => (el ? kid(el, name)?.textContent?.trim() ?? "" : "");

interface ParsedPart {
  id: string;
  name: string;
  notes: Note[];
  unpitched: boolean;
  measures: number;
}

function parsePart(part: Element, instMidi: Map<string, number>, name: string, meta: { tempo?: number; beats?: number; unit?: number }): ParsedPart {
  const notes: Note[] = [];
  const ties = new Map<number, Note>(); // pitch -> note whose tie is still open
  let divisions = 1;
  let measureStart = 0; // in ticks
  let unpitched = false;
  let nMeasures = 0;

  for (const measure of kids(part, "measure")) {
    nMeasures++;
    let cursor = 0; // ticks from measureStart
    let furthest = 0;
    let lastStart = 0;
    const tk = (d: number) => Math.round((d * PPQ) / divisions);

    for (const el of Array.from(measure.children)) {
      switch (el.localName) {
        case "attributes": {
          const d = parseFloat(txt(el, "divisions"));
          if (d > 0) divisions = d;
          const time = kid(el, "time");
          if (time && meta.beats === undefined) {
            meta.beats = parseInt(txt(time, "beats"), 10) || 4;
            meta.unit = parseInt(txt(time, "beat-type"), 10) || 4;
          }
          break;
        }
        case "direction":
        case "sound": {
          const s = el.localName === "sound" ? el : el.querySelector("sound");
          const tempo = parseFloat(s?.getAttribute("tempo") ?? "");
          if (tempo > 0 && meta.tempo === undefined) meta.tempo = Math.round(tempo);
          break;
        }
        case "backup":
          cursor -= tk(parseFloat(txt(el, "duration")) || 0);
          break;
        case "forward":
          cursor += tk(parseFloat(txt(el, "duration")) || 0);
          furthest = Math.max(furthest, cursor);
          break;
        case "note": {
          if (kid(el, "grace")) break;
          const dur = tk(parseFloat(txt(el, "duration")) || 0);
          const chord = !!kid(el, "chord");
          const start = chord ? lastStart : cursor;
          lastStart = start;
          if (!chord) cursor += dur;
          furthest = Math.max(furthest, cursor);
          if (kid(el, "rest")) break;

          let pitch: number | null = null;
          const pit = kid(el, "pitch");
          const unp = kid(el, "unpitched");
          if (pit) {
            pitch = (parseInt(txt(pit, "octave"), 10) + 1) * 12 + (STEP_PC[txt(pit, "step")] ?? 0) + (parseFloat(txt(pit, "alter")) || 0);
          } else if (unp) {
            unpitched = true;
            const inst = kid(el, "instrument")?.getAttribute("id") ?? "";
            const m = instMidi.get(inst);
            if (m !== undefined) pitch = toDrumRow(m);
            else {
              const step = txt(unp, "display-step");
              const oct = parseInt(txt(unp, "display-octave"), 10);
              const hit = Object.entries(DRUM_DISPLAY).find(([, [s, o]]) => s === step && o === oct);
              pitch = hit ? Number(hit[0]) : 38;
            }
          }
          if (pitch === null) break;
          pitch = Math.round(pitch);

          const tick = measureStart + start;
          const tieTypes = kids(el, "tie").map((x) => x.getAttribute("type"));
          if (!unp && tieTypes.includes("stop")) {
            const open = ties.get(pitch);
            if (open && open.tick + open.dur === tick) {
              open.dur += dur;
              if (!tieTypes.includes("start")) ties.delete(pitch);
              break;
            }
          }
          const dyn = parseFloat(el.getAttribute("dynamics") ?? "");
          const note: Note = { id: newId(), tick, dur: Math.max(1, dur), pitch, vel: Math.max(1, Math.min(127, Math.round(Number.isFinite(dyn) ? dyn * 0.9 : 90))) };
          if (!unp && el.querySelector("notations > slide[type=start]")) note.glide = true;
          if (!unp) readTechnical(el, note);
          notes.push(note);
          if (!unp && tieTypes.includes("start")) ties.set(pitch, note);
          break;
        }
      }
    }
    measureStart += Math.max(furthest, cursor);
  }
  return { id: part.getAttribute("id") ?? "", name, notes, unpitched, measures: nMeasures };
}

/** Parse a MusicXML score into a Project (settings restored from our embedded field when present). */
export function importMusicXml(xml: string): Project {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("That file isn't valid XML.");
  const root = doc.documentElement;
  if (root.localName !== "score-partwise") throw new Error("Only score-partwise MusicXML is supported.");

  const field = Array.from(doc.getElementsByTagName("miscellaneous-field")).find((e) => e.getAttribute("name") === FIELD);
  const side = field?.textContent ? fromSidecar(field.textContent) : null;

  const names = new Map<string, string>();
  const instMidi = new Map<string, number>();
  for (const sp of Array.from(doc.getElementsByTagName("score-part"))) {
    const id = sp.getAttribute("id") ?? "";
    names.set(id, txt(sp, "part-name") || id);
    for (const mi of kids(sp, "midi-instrument")) {
      const u = parseInt(txt(mi, "midi-unpitched"), 10);
      const iid = mi.getAttribute("id");
      if (iid && u > 0) instMidi.set(iid, u - 1);
    }
  }

  const meta: { tempo?: number; beats?: number; unit?: number } = {};
  const parsed = kids(root, "part").map((el) => parsePart(el, instMidi, names.get(el.getAttribute("id") ?? "") ?? "Part", meta));

  const beatsPerBar = side?.beatsPerBar ?? Math.max(1, Math.min(16, meta.beats ?? 4));
  const beatUnit = (side?.beatUnit ?? (meta.unit === 8 ? 8 : 4)) as 4 | 8;
  const proj: Project = {
    name: side?.name ?? txt(kid(root, "work"), "work-title") ?? "Imported",
    key: side?.key ?? 0,
    scale: side?.scale ?? "Chromatic",
    tempo: side?.tempo ?? meta.tempo ?? 100,
    beatsPerBar,
    beatUnit,
    bars: 1,
    youtube: side?.youtube,
    mix: side?.mix,
    sources: side?.sources,
    rigV: RIG_V, // the sidecar was brought up to date by fromSidecar
    tracks: [],
  };
  proj.name ||= "Imported";
  const bar = barTicks(proj);

  const build = (pp: ParsedPart | undefined, s: Partial<Track> | undefined, i: number): Track => {
    const kind: TrackKind = (s?.kind as TrackKind) ?? (pp?.unpitched ? "drums" : pp && pp.notes.length && pp.notes.reduce((a, n) => a + n.pitch, 0) / pp.notes.length < 50 ? "bass" : "guitar");
    const id = s?.id ?? newId();
    bumpIdPast(id);
    s?.items?.forEach((i) => bumpIdPast(i.id));
    s?.chain?.forEach((d) => bumpIdPast(d.id));
    return {
      id,
      name: s?.name ?? pp?.name ?? `Track ${i + 1}`,
      kind,
      preset: s?.preset ?? (kind === "drums" ? "Trap Kit" : kind === "bass" ? "808 Sub" : kind === "synth" ? "Supersaw Chords" : "Clean Electric"),
      color: s?.color ?? COLORS[i % COLORS.length],
      vol: s?.vol ?? -6,
      pan: s?.pan ?? 0,
      mute: s?.mute ?? false,
      solo: s?.solo ?? false,
      notes: pp?.notes ?? [],
      clips: s?.clips,
      items: s?.items,
      chain: s?.chain,
      eq: s?.eq,
      eqSolo: s?.eqSolo,
      kit: s?.kit,
      attack: s?.attack,
      synth: s?.synth,
      drums: s?.drums,
      pads: s?.pads,
      drumSamples: s?.drumSamples,
      hidden: s?.hidden,
      tuning: s?.tuning,
      capo: s?.capo,
    };
  };

  const used = new Set<ParsedPart>();
  if (side) {
    side.tracks.forEach((st, i) => {
      const pp = parsed.find((x) => x.id === `P${st.id}`);
      if (pp) used.add(pp);
      proj.tracks.push(build(pp, st, i));
    });
  }
  parsed.filter((pp) => !used.has(pp)).forEach((pp) => proj.tracks.push(build(pp, undefined, proj.tracks.length)));

  const lastTick = Math.max(0, ...proj.tracks.flatMap((t) => t.notes.map((n) => n.tick + n.dur)));
  const measures = Math.max(0, ...parsed.map((p) => p.measures));
  proj.bars = Math.max(1, Math.min(256, Math.max(side?.bars ?? 0, measures, Math.ceil(lastTick / bar))));
  proj.tracks.forEach((t) => t.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch));
  if (!proj.tracks.length && !side) throw new Error("No parts found in that file.");
  return proj;
}
