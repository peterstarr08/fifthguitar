import { ATTACK_DEFAULTS, type Attack } from "./sampler";
import { putAudio } from "./persist";
import { toSidecar } from "./musicxml";
import { chainOf, newDevice, presetChain, presetDevices } from "./fxchain";
import type { RigPreset } from "./rigpresets";
import type { MenuItem } from "./ContextMenu";
import { audioData, type AudioData } from "./audio";
import type { Patch } from "./synth";
import { COLORS, EMPTY_TRACK, GM_PADS, MIX_DEFAULT, drumRows, drumRowsOf, itemFactor, itemSpan, ownerOf, srcLen, type Pad, barTicks, clipTps, defaultProject, gridFor, newId, noteTicks, resolveClips, ticksPerSec, type Source, type DrumTweak, type EqBand, type Clip, type FxDevice, type FxType, type Item, type Mix, type Note, type Project, type Track, type TrackKind, type YouTubeRef } from "./model";

type Snapshot = { notes: Note[][]; clips: (Clip[] | undefined)[]; items: (Item[] | undefined)[] }; // per track, by track order

export type ChangeKind = "notes" | "mixer" | "preset" | "project" | "job";

/** A long-running background task (currently only stem splitting). Lives in the store, not a panel, so switching tracks or tabs can't lose it. */
export interface Job {
  kind: "stems" | "bounce" | "video";
  trackId: number;
  title: string;
  text: string;
  pct?: number; // 0..1 when known
  etaSec?: number;
  cancel: () => void;
}
type Listener = (kind: ChangeKind) => void;

const MAX_UNDO = 300;
const clone = (p: Project): Snapshot => ({
  notes: p.tracks.map((t) => t.notes.map((n) => ({ ...n }))),
  clips: p.tracks.map((t) => t.clips?.map((c) => ({ ...c }))),
  items: p.tracks.map((t) => t.items?.map((i) => ({ ...i, hid: i.hid?.map((n) => ({ ...n })) }))),
});
const same = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);

/**
 * External store: the project is mutated in place (notes can be numerous and the roll reads them
 * straight from the canvas loop), and `version` is bumped so React can re-render the chrome via
 * useSyncExternalStore. Note edits are grouped into undo steps with begin()/end().
 */
export class Store {
  project: Project = defaultProject();
  version = 0;
  selection = new Set<number>(); // note ids on the active track
  activeTrack: number = this.project.tracks[0]?.id ?? -1;
  /** The project as of the last Save / Open / New; compared against the live project to know if there are unsaved changes. */
  savedSig = toSidecar(this.project, true);
  /** Folder handle the project was last saved to / opened from (File System Access API), so Save can rewrite it in place. */
  projectDir: unknown = null;
  loading = new Set<number>(); // track ids whose instrument is still loading
  /** The running background task, shown in the status bar whatever track or tab is open. */
  job: Job | null = null;
  playing = false;
  metronome = false;
  loop = true;
  /** Time selection (ticks), made by dragging on the arrangement / piano roll ruler. Also the range the video export preselects. */
  loopRange: { from: number; to: number } | null = null;
  /** Loop over the selection: playback cycles through `loopRange` (independent of the project-wide Loop button). */
  loopSel = false;
  setLoopRange(r: { from: number; to: number } | null) {
    this.loopRange = r && r.to > r.from ? { from: Math.max(0, Math.round(r.from)), to: Math.round(r.to) } : null;
    if (!this.loopRange) this.loopSel = false;
    this.emit("job"); // chrome only: not part of the project file
  }
  /** The Loop-selection toggle; turning it on with no selection does nothing. */
  toggleLoopSel() {
    if (!this.loopRange) return;
    this.loopSel = !this.loopSel;
    this.emit("job");
  }
  tool: "draw" | "select" | "erase" | "hand" = "draw";
  gridDiv = 4; // subdivisions per quarter note, 0 = bar (4 = 1/16, the default); remembered between visits via setGrid / restoreGrid
  snap = true;
  lock = false; // snap drawn / moved notes to the project scale
  follow = true;
  /** Horizontal view shared by the roll and the lanes under it (written by the roll each frame). */
  view: { x: number; ppt: number; scrollTo?: (x: number) => void; zoomH?: (f: number, ax: number) => void; rows?: { zoom: (f: number) => void; fit: () => void }; reveal?: (n: Note) => void; laneSync?: (scrollY: number, lane: number) => number | void; scrollLanes?: (dy: number) => void } = { x: 0, ppt: 0.12 }; // scrollTo: set by the roll so other views can drive it
  drawn = 0; // bumped on every roll repaint so lanes know to follow
  /** Keyboard player: on / off, the octave of the lower row's C, and the pitches currently held (pitch -> how many keys hold it). */
  keys = { on: false, oct: 3 };
  held = new Map<number, number>();
  heldRev = 0; // bumped on every change so the roll repaints and the readout updates without a React render
  private heldSubs = new Set<() => void>();
  subscribeHeld = (fn: () => void) => {
    this.heldSubs.add(fn);
    return () => void this.heldSubs.delete(fn);
  };
  getHeldRev = () => this.heldRev;
  holdNote(pitch: number, delta: 1 | -1) {
    const n = (this.held.get(pitch) ?? 0) + delta;
    if (n > 0) this.held.set(pitch, n);
    else this.held.delete(pitch);
    this.heldRev++;
    this.heldSubs.forEach((f) => f());
  }
  setKeys(on: boolean, oct: number) {
    this.keys = { on, oct };
    this.heldRev++;
    this.heldSubs.forEach((f) => f());
    this.emit("job"); // chrome only (not a project change, so no autosave)
  }
  /** Length of the notes you add: noteDiv is 1 whole, 2 half, 4 quarter, 8 eighth, 16, 32; triplet shrinks it to two thirds. */
  noteDiv = 16;
  triplet = false;
  /** When on, the snap grid follows the note length (so triplets land on a triplet grid). */
  linkGrid = false; // FL Studio style: the grid is its own setting, note length is remembered from the last note drawn
  /** false = number keys pick the length of new notes; true = DAW style: click adds a note with the last length you dragged / resized. */
  dawMode = true;
  lastLen: number | null = null;
  private listeners = new Set<Listener>();
  private undoStack: { before: Snapshot; after: Snapshot }[] = [];
  private redoStack: { before: Snapshot; after: Snapshot }[] = [];
  private pending: Snapshot | null = null;

  subscribe = (fn: () => void) => {
    const l: Listener = () => fn();
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  /** Engine-side listener that also learns what changed. */
  onChange(fn: Listener) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  getVersion = () => this.version;

  emit(kind: ChangeKind) {
    this.version++;
    if (this.track.kind === "drums") drumRows.list = drumRowsOf(this.track); // the roll's rows follow the active drum rack
    this.listeners.forEach((l) => l(kind));
  }

  get track(): Track {
    return this.project.tracks.find((t) => t.id === this.activeTrack) ?? this.project.tracks[0] ?? EMPTY_TRACK;
  }

  setActive(id: number) {
    if (id === this.activeTrack) return;
    this.activeTrack = id;
    this.selection.clear();
    this.emit("project");
  }

  /** Mark the current project as saved (called after Save). */
  markSaved() {
    this.savedSig = toSidecar(this.project, true);
  }

  /** True when the project differs from its last saved / opened state. Undoing back to that state is clean again. */
  isDirty() {
    return toSidecar(this.project, true) !== this.savedSig;
  }

  notice = "";
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Show a short message in the status bar. */
  toast(msg: string, ms = 5000) {
    this.notice = msg;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = "";
      this.emit("project");
    }, ms);
    this.emit("project");
  }

  setJob(job: Job | null) {
    this.job = job;
    this.emit("job");
  }

  updateJob(patch: Partial<Pick<Job, "text" | "pct" | "etaSec">>) {
    if (!this.job) return;
    Object.assign(this.job, patch);
    this.emit("job");
  }

  setLoop(on: boolean) {
    this.loop = on;
    this.emit("project");
  }

  /** Length in ticks of the next note you add. */
  get noteLen() {
    if (this.dawMode && this.lastLen) return this.lastLen;
    return noteTicks(this.noteDiv, this.triplet);
  }

  /** DAW mode: remember the length of the last note you drew / resized and use it for the next click. */
  remember(dur: number) {
    if (this.dawMode && dur > 0) this.lastLen = dur;
  }

  /** Set the snap grid and remember it (the caller emits). */
  setGrid(div: number) {
    this.gridDiv = div;
    try {
      localStorage.setItem("composer.gridDiv", String(div));
    } catch {
      /* private mode: just not remembered */
    }
  }
  restoreGrid(div: number) {
    this.gridDiv = div;
    this.emit("job"); // chrome only
  }

  /** Pick the note length and / or triplet mode; the grid follows if linked. */
  setNote(div?: number, triplet?: boolean) {
    if (div !== undefined) this.noteDiv = div;
    if (triplet !== undefined) this.triplet = triplet;
    this.lastLen = null; // picking a length explicitly overrides the remembered one
    if (this.linkGrid) this.setGrid(gridFor(this.noteLen));
    this.emit("project");
  }

  toggle(key: "snap" | "metronome" | "loop" | "follow" | "lock" | "linkGrid" | "dawMode") {
    if (key === "linkGrid" && !this.linkGrid) this.setGrid(gridFor(this.noteLen)); // switching it on re-syncs the grid
    this[key] = !this[key];
    this.emit("project");
  }

  setKey(key: number) {
    this.project.key = key;
    this.emit("project");
  }

  setScale(scale: string) {
    this.project.scale = scale;
    this.emit("project");
  }

  /** Per-track settings the sidebar edits (kept out of components so they can stay prop-immutable). */
  setTrack(id: number, patch: Partial<Pick<Track, "hidden" | "kit" | "vol" | "pan" | "mute" | "solo" | "color">>, kind: "mixer" | "preset" = "preset") {
    const t = this.project.tracks.find((x) => x.id === id);
    if (!t) return;
    Object.assign(t, patch);
    this.emit(kind);
  }

  /** The roll registers how others can drive it (scroll sideways, zoom / fit its rows). */
  setScrollTo(fn: (x: number) => void) {
    this.view.scrollTo = fn;
  }
  setZoomH(fn: (f: number, ax: number) => void) {
    this.view.zoomH = fn;
  }
  /** The arrangement tells the track list its lane height / scroll; the list lets the arrangement be scrolled from over it. */
  /** `fn` returns the visible height of the track list, which limits how far the arrangement has to scroll. */
  setLaneSync(fn: ((scrollY: number, lane: number) => number | void) | undefined) {
    this.view.laneSync = fn;
  }
  /** Where Play starts: "here" = continue from where the playhead is / was paused; "marker" = from the position last clicked (Stop returns there). */
  playFrom: "here" | "marker" = "here";
  setPlayFrom(v: "here" | "marker") {
    this.playFrom = v;
    try {
      localStorage.setItem("composer.playFrom", v);
    } catch {
      /* private mode: just not remembered */
    }
    this.emit("job"); // chrome only
  }
  restorePlayFrom(v: "here" | "marker") {
    this.playFrom = v;
    this.emit("job");
  }
  /** Opens the Item properties panel / the piano roll (Composer registers them, the canvases and menus call them). */
  itemPanel?: () => void;
  openRoll?: () => void;
  setPanelOpeners(o: { item?: () => void; roll?: () => void } | undefined) {
    this.itemPanel = o?.item;
    this.openRoll = o?.roll;
  }
  /** The right-click menu: Composer registers it, the canvases call it with the items specific to what was hit (it adds the track items). */
  contextMenu?: (x: number, y: number, trackId: number, pre: MenuItem[]) => void;
  setContextMenu(fn: ((x: number, y: number, trackId: number, pre: MenuItem[]) => void) | undefined) {
    this.contextMenu = fn;
  }
  setScrollLanes(fn: ((dy: number) => void) | undefined) {
    this.view.scrollLanes = fn;
  }
  setRowControls(rows: { zoom: (f: number) => void; fit: () => void }) {
    this.view.rows = rows;
  }
  setReveal(fn: (n: Note) => void) {
    this.view.reveal = fn;
  }

  /** Tuning (open-string MIDI pitches, highest first) and capo for the tab; stored tab positions that no longer fit are recomputed. */
  setTuning(id: number, tuning: number[] | undefined, capo: number) {
    const t = this.project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.tuning = tuning;
    t.capo = capo > 0 ? capo : undefined;
    this.emit("project");
  }

  /** Alt-click on the eye: show only this track, or everything again if it already is the only one. */
  soloView(id: number) {
    const ts = this.project.tracks;
    const only = ts.every((t) => (t.id === id ? !t.hidden : t.hidden));
    for (const t of ts) t.hidden = only ? undefined : t.id !== id ? true : undefined;
    this.emit("mixer");
  }

  /** Add an empty instrument track (the next free "Guitar 3" style name) and select it. */
  addTrack(kind: TrackKind) {
    const p = this.project;
    const base = { guitar: "Guitar", synth: "Synth", bass: "Bass", drums: "Drums", none: "Track" }[kind];
    const preset = { guitar: "Clean Electric", synth: "Trap Pluck", bass: "Finger", drums: "Trap Kit", none: "" }[kind];
    let n = p.tracks.filter((t) => t.kind === kind).length + 1;
    let name = n === 1 ? base : `${base} ${n}`;
    while (p.tracks.some((t) => t.name === name)) name = `${base} ${++n}`;
    const track: Track = { id: newId(), name, kind, preset, color: COLORS[p.tracks.length % COLORS.length], vol: kind === "synth" ? -10 : -6, pan: 0, mute: false, solo: false, notes: [] };
    p.tracks.push(track);
    this.activeTrack = track.id;
    this.selection.clear();
    this.emit("preset");
  }

  /** Change how a guitar / bass track's notes start (`null` = back to the defaults). Not an undo step, like the other sound settings. */
  setAttack(id: number, patch: Partial<Attack> | null) {
    const t = this.project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.attack = patch ? { ...(t.attack ?? ATTACK_DEFAULTS), ...patch } : undefined;
    this.emit("preset");
  }

  /**
   * Give a track an instrument (or none): its MIDI plays through it. Clips and your own effects are untouched; the devices the
   * old preset brought along (still unedited, `from: "preset"`) are swapped for the new preset's (`presetChain`). Not an undo step.
   */
  setInstrument(id: number, kind: TrackKind, preset: string) {
    const t = this.project.tracks.find((x) => x.id === id);
    if (!t) return;
    if (t.kind !== kind) {
      t.tuning = undefined;
      t.capo = undefined;
      t.kit = undefined;
    }
    const was = `${t.kind}/${t.preset}`;
    t.kind = kind;
    t.preset = kind === "none" ? "" : preset;
    if (t.chain && was !== `${t.kind}/${t.preset}`) {
      const at = Math.max(0, t.chain.findIndex((d) => d.from === "preset"));
      const rest = t.chain.filter((d) => d.from !== "preset");
      const pre = kind === "none" ? [] : presetChain(kind, t.preset, newId);
      t.chain = [...rest.slice(0, Math.min(at, rest.length)), ...pre, ...rest.slice(Math.min(at, rest.length))];
    }
    this.emit("preset");
  }

  renameTrack(id: number, name: string) {
    const t = this.project.tracks.find((x) => x.id === id);
    const clean = name.trim();
    if (!t || !clean || clean === t.name) return;
    t.name = clean;
    this.emit("mixer");
  }

  setYoutube(y: YouTubeRef | undefined) {
    this.project.youtube = y;
    this.emit("project");
  }

  /** A file finished decoding: keep its buffer, and give clips saved as "whole file" their real length. */
  attachAudio(key: string, data: AudioData) {
    audioData.set(key, data);
    resolveClips(this.project, key, data.buffer.duration);
    this.emit("project");
  }

  /** Change an imported file's tempo / alignment. Clips are placed in ticks, so a new tempo / start moves them the way it moves the whole file. */
  setSource(key: string, patch: Partial<Pick<Source, "bpm" | "start">>) {
    const a = this.project.sources?.[key];
    if (!a) return;
    const clips = this.project.tracks.flatMap((t) => (t.clips ?? []).filter((c) => c.src === key));
    if (patch.bpm && patch.bpm !== a.bpm) for (const c of clips) c.tick *= patch.bpm / a.bpm;
    if (patch.start !== undefined && patch.start !== a.start) {
      const shift = (patch.start - a.start) * ticksPerSec({ bpm: patch.bpm ?? a.bpm });
      for (const c of clips) c.tick = Math.max(0, c.tick - shift);
    }
    Object.assign(a, patch);
    this.emit("project");
  }

  /** Register an imported file as a source and put one clip of it, from its start, on `t` at `tick` (a new track if `t` is null). Returns the track. */
  addAudioClip(source: Source, data: AudioData, t: Track | null, tick = 0, name?: string): Track {
    const p = this.project;
    p.sources = { ...p.sources, [source.key]: source };
    audioData.set(source.key, data);
    let track = t;
    if (!track) {
      track = { id: newId(), name: name ?? source.file, kind: "none", preset: "", color: COLORS[p.tracks.length % COLORS.length], vol: -4, pan: 0, mute: false, solo: false, notes: [], eq: undefined };
      p.tracks.push(track);
    }
    (track.clips ??= []).push({ id: newId(), src: source.key, tick, off: 0, len: data.buffer.duration, gain: 1, fadeIn: 0, fadeOut: 0 });
    track.clips.sort((x, y) => x.tick - y.tick);
    // make the timeline long enough to hold the whole file
    const end = tick + (data.buffer.duration * ticksPerSec(source) * p.tempo) / source.bpm;
    p.bars = Math.max(p.bars, Math.min(256, Math.ceil(end / barTicks(p))));
    this.activeTrack = track.id;
    this.selection.clear();
    this.emit("project");
    return track;
  }

  /** Selected clip ids (clip ids are unique across the project). */
  clipSel = new Set<number>();

  /** The track's clips (created empty on first use). */
  clipsFor(t: Track = this.track): Clip[] {
    return (t.clips ??= []);
  }

  /** The track a clip lives on. */
  trackOfClip(id: number): Track | undefined {
    return this.project.tracks.find((t) => t.clips?.some((c) => c.id === id));
  }

  /** Split every clip under `tick` (the selected ones if any are selected) in two. Returns whether anything was cut. */
  splitAt(tick: number, t: Track = this.track): boolean {
    const clips = this.clipsFor(t);
    const sel = [...clips].filter((c) => this.clipSel.size === 0 || this.clipSel.has(c.id));
    let cut = false;
    this.begin();
    for (const c of sel) {
      const at = (tick - c.tick) / clipTps(this.project, c); // seconds into the clip
      if (at <= 0.005 || at >= c.len - 0.005) continue;
      const right: Clip = { ...c, id: newId(), tick, off: c.off + at, len: c.len - at, fadeIn: 0 };
      c.len = at;
      c.fadeOut = 0;
      clips.push(right);
      cut = true;
    }
    clips.sort((x, y) => x.tick - y.tick);
    this.end();
    if (cut) this.emit("project");
    return cut;
  }

  deleteClips(ids: Set<number>, t: Track = this.track) {
    if (!t.clips || !ids.size) return;
    this.begin();
    t.clips = t.clips.filter((c) => !ids.has(c.id));
    this.clipSel.clear();
    this.end();
    this.emit("project");
  }

  /** Clipboard of the arrangement: audio clips and / or MIDI items (with their notes), ticks relative to the earliest one. */
  arrClipboard: { base: number; clips: Clip[]; items: { item: Item; notes: Note[] }[] } | null = null;

  /** Copy (or cut) the selected clips and items of the active track. Returns whether anything was copied. */
  copyArrangement(cut = false, t: Track = this.track): boolean {
    const clips = (t.clips ?? []).filter((c) => this.clipSel.has(c.id));
    const items = this.focusItems(t);
    if (!clips.length && !items.length) return false;
    const base = Math.min(...clips.map((c) => c.tick), ...items.map((i) => i.tick));
    this.arrClipboard = {
      base,
      clips: clips.map((c) => ({ ...c })),
      items: items.map((i) => ({ item: { ...i, hid: i.hid?.map((n) => ({ ...n })) }, notes: this.notesOf(t, i).map((n) => ({ ...n })) })),
    };
    if (cut) {
      if (clips.length) this.deleteClips(new Set(clips.map((c) => c.id)), t);
      if (items.length) this.deleteItems(new Set(items.map((i) => i.id)), t);
    }
    this.toast(`${cut ? "Cut" : "Copied"} ${clips.length + items.length} ${clips.length + items.length === 1 ? "object" : "objects"}`, 1400);
    return true;
  }

  /** Paste the arrangement clipboard at `tick` on the active track (one undo step); the pasted objects become the selection. */
  pasteArrangement(tick: number, t: Track = this.track): boolean {
    const cb = this.arrClipboard;
    if (!cb || t.hidden) return false;
    const at = Math.max(0, Math.round(tick));
    this.begin();
    const madeClips = cb.clips.map((c) => ({ ...c, id: newId(), tick: at + (c.tick - cb.base) }));
    if (madeClips.length) {
      t.clips = [...(t.clips ?? []), ...madeClips].sort((x, y) => x.tick - y.tick);
    }
    const madeItems: Item[] = [];
    if (cb.items.length) {
      const list = this.itemsFor(t);
      for (const { item, notes } of cb.items) {
        const copy: Item = { ...item, id: newId(), tick: at + (item.tick - cb.base), hid: item.hid?.map((n) => ({ ...n })) };
        for (const n of notes) t.notes.push({ ...n, id: newId(), item: copy.id, tick: n.tick - item.tick + copy.tick });
        list.push(copy);
        madeItems.push(copy);
      }
      list.sort((x, y) => x.tick - y.tick);
    }
    this.clipSel = new Set(madeClips.map((c) => c.id));
    this.itemSel = new Set(madeItems.map((i) => i.id));
    this.selection = new Set();
    const need = Math.max(0, ...madeItems.map((i) => i.tick + i.len), ...madeClips.map((c) => c.tick + c.len * clipTps(this.project, c)));
    const bar = barTicks(this.project);
    if (need > this.project.bars * bar) this.project.bars = Math.min(256, Math.ceil(need / bar));
    this.sort();
    this.end();
    this.emit("project");
    return true;
  }

  duplicateClips(ids: Set<number>, t: Track = this.track) {
    if (!t.clips || !ids.size) return;
    this.begin();
    const made: Clip[] = [];
    for (const c of t.clips) if (ids.has(c.id)) made.push({ ...c, id: newId(), tick: c.tick + c.len * clipTps(this.project, c) });
    t.clips.push(...made);
    t.clips.sort((x, y) => x.tick - y.tick);
    this.clipSel = new Set(made.map((c) => c.id));
    this.end();
    this.emit("project");
  }

  // ---- effect chain ----

  /** The track's effect chain, turning the derived one (instrument preset + EQ) into a real, editable list the first time. */
  chainFor(t: Track): FxDevice[] {
    // the derived ids are kept (stable and unique per track), so the engine reuses the live devices and the rig keeps its selection
    if (!t.chain) t.chain = chainOf(t).map((d) => ({ ...d, p: { ...d.p } }));
    return t.chain;
  }

  /** Move a device to position `to` in the chain (drag-and-drop in the rig). */
  moveDeviceTo(trackId: number, id: number, to: number) {
    const h = this.device(trackId, id);
    if (!h) return;
    const [d] = h.c.splice(h.i, 1);
    h.c.splice(Math.max(0, Math.min(h.c.length, to > h.i ? to - 1 : to)), 0, d);
    this.emit("mixer");
  }

  /** Add a device at position `at` (default: the end); returns its id. */
  addDevice(trackId: number, type: FxType, at?: number): number | undefined {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const c = this.chainFor(t);
    if (type === "eq" && c.some((d) => d.type === "eq")) return void this.toast("This track already has its EQ in the chain.", 2500);
    const d = newDevice(type);
    c.splice(Math.max(0, Math.min(c.length, at ?? c.length)), 0, d);
    this.emit("mixer");
    return d.id;
  }

  /** Devices are addressed by id as the UI sees them, which for a not-yet-real chain is the derived id; map it to a position first. */
  private device(trackId: number, id: number): { t: Track; c: FxDevice[]; i: number } | null {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return null;
    const i = chainOf(t).findIndex((d) => d.id === id);
    if (i < 0) return null;
    return { t, c: this.chainFor(t), i };
  }

  removeDevice(trackId: number, id: number) {
    const h = this.device(trackId, id);
    if (!h) return;
    h.c.splice(h.i, 1);
    this.emit("mixer");
  }

  /** Move a device one place earlier (-1) or later (+1) in the chain. */
  moveDevice(trackId: number, id: number, dir: -1 | 1) {
    const h = this.device(trackId, id);
    if (!h) return;
    const j = h.i + dir;
    if (j < 0 || j >= h.c.length) return;
    [h.c[h.i], h.c[j]] = [h.c[j], h.c[h.i]];
    this.emit("mixer");
  }

  patchDevice(trackId: number, id: number, patch: { on?: boolean; p?: Record<string, number> }) {
    const h = this.device(trackId, id);
    if (!h) return;
    const d = h.c[h.i];
    if (patch.on !== undefined) d.on = patch.on;
    if (patch.p) {
      d.p = { ...d.p, ...patch.p };
      delete d.from; // edited: it is yours now, a preset change keeps it
    }
    this.emit("mixer");
  }

  /** Replace the chain's effects with a starting-point preset (the EQ stays where it is, or goes last). */
  loadFxPreset(trackId: number, name: string) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const c = this.chainFor(t);
    const eq = c.find((d) => d.type === "eq") ?? newDevice("eq");
    t.chain = [...presetDevices(name, newId), eq];
    this.emit("mixer");
  }

  /** Replace the track's whole chain with a saved chain preset (devices, bypass, values and the EQ's bands). The Source is untouched. */
  applyRigPreset(trackId: number, preset: RigPreset) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const devices: FxDevice[] = preset.devices.map((d) => ({ id: newId(), type: d.type, on: d.on, p: { ...d.p } }));
    if (!devices.some((d) => d.type === "eq")) devices.push(newDevice("eq"));
    t.chain = devices;
    t.eq = preset.eq?.map((b) => ({ ...b }));
    t.eqSolo = undefined;
    this.emit("mixer");
  }

  // ---- MIDI items ----

  /** Selected item ids (item ids are unique across the project). */
  itemSel = new Set<number>();
  /** Which view last got a pointer: the arrangement (S / Delete / Ctrl+D act on items) or the piano roll (they act on notes). */
  arrFocus = false;
  setArrFocus(on: boolean) {
    this.arrFocus = on;
  }

  /** The track's MIDI items, turning the implicit phrases (notes with less than a bar between them) into real items the first time. */
  itemsFor(t: Track = this.track): Item[] {
    if (t.items) return t.items;
    const bar = barTicks(this.project);
    const out: Item[] = [];
    const mk = (r: { t0: number; t1: number }): Item => {
      const a = Math.floor(r.t0 / bar) * bar;
      return { id: newId(), tick: a, len: Math.max(bar, Math.ceil(r.t1 / bar) * bar - a), gain: 1, fadeIn: 0, fadeOut: 0 };
    };
    let cur: { t0: number; t1: number } | null = null;
    for (const n of t.notes) {
      if (cur && n.tick <= cur.t1 + bar) cur.t1 = Math.max(cur.t1, n.tick + n.dur);
      else {
        if (cur) out.push(mk(cur));
        cur = { t0: n.tick, t1: n.tick + n.dur };
      }
    }
    if (cur) out.push(mk(cur));
    t.items = out;
    return out;
  }

  /** The items the piano roll is showing: the selected ones on the active track (none selected = the roll shows the whole track). */
  focusItems(t: Track = this.track): Item[] {
    return (t.items ?? []).filter((i) => this.itemSel.has(i.id));
  }

  /** The notes the piano roll shows and edits: those of the focused items, or every note of the track when no item is selected. */
  scopeNotes(t: Track = this.track): Note[] {
    return t.notes; // Reaper-style: the roll always shows and edits every note of the track; items only decide who owns a note
  }

  /**
   * Keep items and notes consistent: every note belongs to an item (a note drawn outside every item makes the nearest item, the
   * selected one first, grow toward it: to the right, or to the left with its start moving back; a bar-aligned item is made only
   * when the track has none), an item grows to hold notes that were stretched past its content,
   * items on "auto length" follow their notes in whole bars (growing and shrinking), and no two items overlap.
   * Cheap no-op for tracks without items.
   */
  fitItems() {
    const bar = barTicks(this.project);
    for (const t of this.project.tracks) {
      const items = t.items;
      if (!items) continue;
      items.sort((a, b) => a.tick - b.tick);
      const focus = this.activeTrack === t.id ? items.filter((i) => this.itemSel.has(i.id)) : [];
      for (const n of t.notes) {
        const end = n.tick + Math.max(1, n.dur);
        let own = n.item !== undefined ? items.find((i) => i.id === n.item) : undefined;
        if (own && !(n.tick >= own.tick && n.tick < own.tick + itemSpan(own))) own = undefined; // moved out of its item: it belongs where it is now
        if (!own) {
          // untagged note (just drawn, or from an older file): the item being edited that holds it, else one that extends to it,
          // else the topmost item holding its start, else a new bar-aligned item (items may overlap, nothing is merged)
          own = focus.find((i) => n.tick >= i.tick && n.tick < i.tick + itemSpan(i));
          if (!own) own = ownerOf(items, { ...n, item: undefined });
          if (!own) {
            // outside every item: an item simply grows to hold it (as in Reaper) instead of a new item appearing. The selected item
            // nearest to the note wins, else the nearest item on either side; one before the note grows to the right, one after it
            // grows to the left (its start moves back to the note's bar, its parked notes keep their place).
            const gap = (i: Item) => (n.tick >= i.tick + itemSpan(i) ? n.tick - (i.tick + itemSpan(i)) : i.tick - n.tick);
            const nearest = (list: Item[]) => list.reduce<Item | undefined>((b, i) => (!b || gap(i) < gap(b) ? i : b), undefined);
            const grow = nearest(focus) ?? nearest(items);
            if (grow && n.tick >= grow.tick) {
              const size = Math.ceil((end - grow.tick) / bar) * bar;
              grow.len = size;
              grow.src = size;
              own = grow;
            } else if (grow) {
              const start = Math.max(0, Math.floor(n.tick / bar) * bar);
              const d = grow.tick - start;
              const src = srcLen(grow);
              grow.tick = start;
              grow.len += d;
              grow.src = src + d;
              items.sort((x, y) => x.tick - y.tick);
              grow.hid = grow.hid?.map((h) => ({ ...h, tick: h.tick + d })); // relative to the start, which moved
              own = grow;
            }
          }
          if (!own) {
            const a2 = Math.floor(n.tick / bar) * bar;
            own = { id: newId(), tick: a2, len: Math.max(bar, Math.ceil(end / bar) * bar - a2), gain: 1, fadeIn: 0, fadeOut: 0 };
            items.push(own);
            items.sort((x, y) => x.tick - y.tick);
          }
          n.item = own.id;
        }
        // a note stretched past its item's content grows the content (and the item, when the note starts inside it)
        if (end > own.tick + srcLen(own)) {
          const size = Math.ceil((end - own.tick) / bar) * bar;
          own.src = size;
          if (n.tick < own.tick + own.len) own.len = Math.max(own.len, size);
        }
      }
      // auto length: follow the notes (whole bars), growing and shrinking
      for (const it of items) {
        if (!it.fit || srcLen(it) !== it.len) continue;
        const mine = t.notes.filter((n) => n.item === it.id && n.tick < it.tick + it.len);
        if (!mine.length) continue;
        const size = Math.max(bar, Math.ceil((Math.max(...mine.map((n) => n.tick + Math.max(1, n.dur))) - it.tick) / bar) * bar);
        if (size >= 1 && size !== it.len) {
          it.len = size;
          it.src = size;
        }
      }
      for (const it of items) {
        it.fadeIn = Math.min(it.fadeIn, it.len);
        it.fadeOut = Math.min(it.fadeOut, Math.max(0, it.len - it.fadeIn));
      }
    }
  }

  /** Add an item of `len` ticks at `tick` when the start is free (shortened to fit before the next item). `fit` = auto length. */
  addItemAt(t: Track, tick: number, len: number, opts: { fit?: boolean; name?: string } = {}): Item | null {
    const items = this.itemsFor(t);
    const start = Math.max(0, Math.round(tick));
    const l = Math.round(len);
    if (l < 1) return null;
    this.begin();
    const it: Item = { id: newId(), tick: start, len: l, gain: 1, fadeIn: 0, fadeOut: 0, fit: opts.fit, name: opts.name };
    items.push(it);
    items.sort((x, y) => x.tick - y.tick);
    this.itemSel = new Set([it.id]);
    this.end();
    this.emit("project");
    return it;
  }

  /** Add an empty bar-long item at `tick` (bar aligned) when the space is free. */
  addItem(t: Track, tick: number): Item | null {
    const bar = barTicks(this.project);
    return this.addItemAt(t, Math.floor(tick / bar) * bar, bar);
  }

  /** Notes an item owns (its content, whether or not the item currently plays all of it). */
  notesOf(t: Track, it: Item): Note[] {
    const items = t.items ?? [it];
    return t.notes.filter((n) => ownerOf(items, n) === it);
  }

  /**
   * Change an item's length without forgetting anything: the notes a shorter item no longer covers move into `item.hid`, and a longer
   * one takes back the hidden notes that fit again. (`it` may be mid-drag: calling it with a changing length is fine.)
   */
  resizeItem(t: Track, it: Item, newLen: number) {
    const len = Math.max(1, Math.round(newLen));
    if (len < it.len) {
      const hide = this.notesOf(t, it).filter((n) => n.tick >= it.tick + len && n.tick < it.tick + it.len);
      if (hide.length) {
        it.hid = [...(it.hid ?? []), ...hide.map((n) => ({ ...n, item: undefined, tick: n.tick - it.tick }))];
        const gone = new Set(hide);
        t.notes = t.notes.filter((n) => !gone.has(n));
      }
    } else if (len > it.len && it.hid?.length) {
      const back = it.hid.filter((n) => n.tick < len);
      if (back.length) {
        t.notes.push(...back.map((n) => ({ ...n, item: it.id, tick: n.tick + it.tick })));
        it.hid = it.hid.filter((n) => n.tick >= len);
        if (!it.hid.length) it.hid = undefined;
      }
    }
    it.len = len;
  }

  /** Turn an item's repeats into real notes (and its length into its content), so it can be edited or split freely. */
  private bakeLoop(t: Track, it: Item) {
    const s = srcLen(it);
    if (it.loop === false || it.len <= s) return;
    const base = this.notesOf(t, it).filter((n) => n.tick < it.tick + s);
    for (let k = 1; it.tick + k * s < it.tick + it.len && k < 512; k++) {
      for (const n of base) if (n.tick + k * s < it.tick + it.len) t.notes.push({ ...n, id: newId(), tick: n.tick + k * s });
    }
    it.src = it.len;
  }

  bakeLoops(ids: Set<number>, t: Track = this.track) {
    if (!t.items) return;
    this.begin();
    for (const it of t.items) if (ids.has(it.id)) this.bakeLoop(t, it);
    this.sort();
    this.end();
    this.emit("project");
  }

  /**
   * Merge (glue) the given items into one that spans them all, notes kept in place. Each item's repeats are baked into notes and its
   * gain / fades into the notes' velocities first, so it sounds the same; content in a trimmed item's silent tail is dropped (it was
   * not playing). Needs two or more items. Returns whether it merged.
   */
  mergeItems(ids: Set<number>, t: Track = this.track): boolean {
    const picked = (t.items ?? []).filter((i) => ids.has(i.id)).sort((a, b) => a.tick - b.tick);
    if (picked.length < 2) return false;
    this.begin();
    for (const it of picked) {
      this.bakeLoop(t, it);
      const gone = new Set<Note>();
      for (const n of this.notesOf(t, it)) {
        if (n.tick >= it.tick + it.len) {
          gone.add(n);
          continue;
        }
        const f = itemFactor(it, n.tick);
        if (f !== 1) n.vel = Math.max(1, Math.min(127, Math.round(n.vel * f)));
      }
      if (gone.size) t.notes = t.notes.filter((n) => !gone.has(n));
    }
    const first = picked[0];
    for (const n of t.notes) if (n.item !== undefined && ids.has(n.item)) n.item = first.id;
    const end = Math.max(...picked.map((i) => i.tick + i.len));
    t.items = (t.items ?? []).filter((i) => !ids.has(i.id) || i.id === first.id);
    first.len = end - first.tick;
    first.src = first.len;
    first.gain = 1;
    first.fadeIn = 0;
    first.fadeOut = 0;
    first.fit = false;
    first.loop = true;
    first.hid = undefined;
    this.itemSel = new Set([first.id]);
    this.sort();
    this.end();
    this.emit("project");
    return true;
  }

  /** Split the items under `tick` (the selected ones if any are selected) in two; notes go to the side they start on. */
  splitItems(tick: number, t: Track = this.track): boolean {
    const items = this.itemsFor(t);
    let cut = false;
    this.begin();
    for (const it of [...items]) {
      if (this.itemSel.size && !this.itemSel.has(it.id)) continue;
      if (tick <= it.tick + 1 || tick >= it.tick + it.len - 1) continue;
      this.bakeLoop(t, it);
      const cutAt = tick - it.tick;
      const mineNotes = this.notesOf(t, it);
      const right: Item = { ...it, id: newId(), tick, len: it.tick + it.len - tick, src: Math.max(it.tick + it.len - tick, srcLen(it) - cutAt), fadeIn: 0, name: it.name ? `${it.name} 2` : undefined, hid: it.hid?.map((n) => ({ ...n, tick: n.tick - cutAt })) };
      it.hid = undefined; // the hidden notes (past the old end) belong to the right half
      it.len = cutAt;
      it.src = it.len; // the notes after the cut went with the right half
      it.fadeOut = 0;
      items.push(right);
      for (const n of mineNotes) if (n.tick >= tick) n.item = right.id; // notes after the cut went with the right half
      cut = true;
    }
    items.sort((x, y) => x.tick - y.tick);
    this.end();
    if (cut) this.emit("project");
    return cut;
  }

  deleteItems(ids: Set<number>, t: Track = this.track) {
    if (!t.items || !ids.size) return;
    this.begin();
    const doomed = t.items.filter((i) => ids.has(i.id));
    const dead = new Set(doomed.flatMap((i) => this.notesOf(t, i)));
    t.notes = t.notes.filter((n) => !dead.has(n));
    t.items = t.items.filter((i) => !ids.has(i.id));
    this.itemSel.clear();
    this.selection.clear();
    this.end();
    this.emit("project");
  }

  /** Copy each selected item (with its notes) right after itself, or at the next free spot when that is taken. */
  duplicateItems(ids: Set<number>, t: Track = this.track) {
    const items = t.items;
    if (!items || !ids.size) return;
    this.begin();
    const made: Item[] = [];
    for (const it of [...items].filter((i) => ids.has(i.id)).sort((a, b) => a.tick - b.tick)) {
      const span = itemSpan(it);
      const at = it.tick + span;
      const copy: Item = { ...it, id: newId(), tick: at, hid: it.hid?.map((n) => ({ ...n, id: newId() })) };
      for (const n of this.notesOf(t, it)) t.notes.push({ ...n, id: newId(), item: copy.id, tick: n.tick - it.tick + at });
      made.push(copy);
    }
    items.push(...made);
    this.sort();
    this.itemSel = new Set(made.map((i) => i.id));
    this.end();
    this.emit("project");
  }

  /** Change fades / gain / curve / name / loop / auto length of the given items (one undo step). */
  patchItems(ids: Set<number>, patch: Partial<Pick<Item, "gain" | "fadeIn" | "fadeOut" | "shape" | "name" | "loop" | "fit">>, t: Track = this.track) {
    if (!t.items) return;
    this.begin();
    for (const i of t.items) if (ids.has(i.id)) Object.assign(i, patch);
    this.sort();
    this.end();
    this.emit("project");
  }

  /**
   * Set an item's position and / or length (Item properties). A new start moves its notes with it and is refused when it would land
   * on another item; a new length is cut short at the next item and turns auto length off. Returns whether it was applied.
   */
  setItemGeometry(t: Track, id: number, g: { tick?: number; len?: number }): boolean {
    const items = t.items;
    const it = items?.find((i) => i.id === id);
    if (!items || !it) return false;
    this.begin();
    const ok = true;
    if (g.tick !== undefined) {
      const tick = Math.max(0, Math.round(g.tick));
      if (tick !== it.tick) {
        const owned = this.notesOf(t, it);
        const d = tick - it.tick;
        for (const n of owned) n.tick += d;
        it.tick = tick;
      }
    }
    if (ok && g.len !== undefined) {
      this.resizeItem(t, it, g.len);
      it.fit = false;
    }
    this.sort();
    this.end();
    this.emit("project");
    return ok;
  }

  /** Set the length of the given items to what their notes need (whole bars), also their content length. */
  trimToContent(ids: Set<number>, t: Track = this.track) {
    if (!t.items) return;
    const bar = barTicks(this.project);
    this.begin();
    for (const it of t.items) {
      if (!ids.has(it.id)) continue;
      const mine = this.notesOf(t, it);
      if (!mine.length) continue;
      const want = Math.max(bar, Math.ceil((Math.max(...mine.map((n) => n.tick + Math.max(1, n.dur))) - it.tick) / bar) * bar);
      it.len = it.src = want;
    }
    this.end();
    this.emit("project");
  }

  /** Change fades / gain of the selected clips (one undo step). */
  patchClips(ids: Set<number>, patch: Partial<Pick<Clip, "gain" | "fadeIn" | "fadeOut" | "shape">>, t: Track = this.track) {
    if (!t.clips) return;
    this.begin();
    for (const c of t.clips) if (ids.has(c.id)) Object.assign(c, patch);
    this.end();
    this.emit("project");
  }

  /** Store an edited copy of the track's synth-engine preset (or undefined to go back to the factory sound). */
  setSynthPatch(trackId: number, patch: Patch | undefined) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    t.synth = patch ? { base: t.preset, patch } : undefined;
    this.emit("mixer");
  }

  /** Tweak one drum's sound on a drum track (`null` = back to the kit default). Not an undo step, like the other sound settings. */
  setDrumTweak(trackId: number, pitch: number, patch: DrumTweak | null) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const all = { ...t.drums };
    if (patch) all[pitch] = { ...all[pitch], ...patch };
    else delete all[pitch];
    t.drums = Object.keys(all).length ? all : undefined;
    this.emit("mixer");
  }

  private cloneTrack(src: Track, name: string): Track {
    const j = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
    const copy: Track = {
      ...src,
      id: newId(),
      name,
      solo: false,
      notes: src.notes.map((n) => ({ ...n, id: newId() })),
      items: src.items?.map((i) => ({ ...i, id: newId(), hid: i.hid?.map((n) => ({ ...n, id: newId() })) })),
      chain: src.chain?.map((d) => ({ ...d, id: newId(), p: { ...d.p } })),
      eq: j(src.eq),
      synth: j(src.synth),
      drums: j(src.drums),
      drumSamples: j(src.drumSamples),
      clips: src.clips?.map((c) => ({ ...c, id: newId() })),
    };
    return copy;
  }

  private uniqueName(base: string) {
    let name = base;
    let n = 1;
    while (this.project.tracks.some((x) => x.name === name)) name = `${base} ${++n}`;
    return name;
  }

  /** Copy a whole track (notes, items, clips, effect chain, EQ, sound) right below it and select the copy. Not an undo step, like adding a track. */
  duplicateTrack(id: number): Track | null {
    const tracks = this.project.tracks;
    const i = tracks.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const copy = this.cloneTrack(tracks[i], this.uniqueName(`${tracks[i].name} copy`));
    tracks.splice(i + 1, 0, copy);
    this.activeTrack = copy.id;
    this.selection.clear();
    this.clipSel.clear();
    this.emit("preset");
    return copy;
  }

  /**
   * Cut the clips (all of them when `ids` is empty) of a track at every multiple of `step` ticks, returning the number of pieces.
   * With `spread` > 1 the pieces then alternate over that many tracks (this one and `spread - 1` new empty tracks, same instrument / chain).
   */
  chopClips(t: Track, ids: Set<number>, step: number, spread = 1): number {
    const clips = this.clipsFor(t);
    if (!clips.length || step < 1) return 0;
    const pieces: Clip[] = [];
    for (const c of [...clips].filter((x) => !ids.size || ids.has(x.id))) {
      const tps = clipTps(this.project, c);
      const end = c.tick + c.len * tps;
      pieces.push(c);
      let cur = c;
      for (let p = (Math.floor(c.tick / step) + 1) * step; p < end - 1; p += step) {
        const at = (p - cur.tick) / tps;
        if (at <= 0.005 || at >= cur.len - 0.005) continue;
        const right: Clip = { ...cur, id: newId(), tick: p, off: cur.off + at, len: cur.len - at, fadeIn: 0 };
        cur.len = at;
        cur.fadeOut = 0;
        clips.push(right);
        pieces.push(right);
        cur = right;
      }
    }
    pieces.sort((x, y) => x.tick - y.tick);
    clips.sort((x, y) => x.tick - y.tick);
    if (spread > 1) {
      const at = this.project.tracks.findIndex((x) => x.id === t.id);
      const lanes: Track[] = [t];
      for (let k = 1; k < spread; k++) {
        const lane = this.cloneTrack(t, this.uniqueName(`${t.name} ${k + 1}`));
        lane.clips = [];
        lane.notes = [];
        lane.items = undefined;
        this.project.tracks.splice(at + k, 0, lane);
        lanes.push(lane);
      }
      pieces.forEach((c, i) => {
        if (i % spread === 0) return;
        t.clips = t.clips!.filter((x) => x.id !== c.id);
        lanes[i % spread].clips!.push(c);
      });
      this.clipSel.clear();
      this.emit("preset");
    } else {
      this.clipSel = new Set(pieces.map((c) => c.id));
      this.emit("project");
    }
    return pieces.length;
  }

  /** Move clips (by id) from `src` to the existing track `dest`, keeping their positions. Part of the current undo step if one is open. */
  moveClipsTo(src: Track, ids: Set<number>, dest: Track) {
    if (src.id === dest.id || !src.clips) return;
    const moving = src.clips.filter((c) => ids.has(c.id));
    if (!moving.length) return;
    src.clips = src.clips.filter((c) => !ids.has(c.id));
    dest.clips = [...(dest.clips ?? []), ...moving].sort((x, y) => x.tick - y.tick);
    this.activeTrack = dest.id;
    this.emit("project");
  }

  /**
   * Move MIDI items (by id) with the notes inside them from `src` to `dest`. Items on a track never overlap, so this
   * returns false (and changes nothing) when one would land on an item already there.
   */
  moveItemsTo(src: Track, ids: Set<number>, dest: Track): boolean {
    if (src.id === dest.id) return true;
    const srcItems = this.itemsFor(src);
    const moving = srcItems.filter((i) => ids.has(i.id));
    if (!moving.length) return true;
    const destItems = this.itemsFor(dest);
    const notes = new Set(moving.flatMap((it) => this.notesOf(src, it)));
    src.items = srcItems.filter((i) => !ids.has(i.id));
    src.notes = src.notes.filter((n) => !notes.has(n));
    dest.items = [...destItems, ...moving].sort((a, b) => a.tick - b.tick);
    dest.notes.push(...notes);
    this.activeTrack = dest.id;
    this.sort();
    this.emit("project");
    return true;
  }

  /** Move (or copy) clips of a track to a new track, or to the existing track `destId`. */
  sendClips(t: Track, ids: Set<number>, destId: number | null, move: boolean) {
    const clips = t.clips;
    if (!clips || !ids.size) return;
    const picked = clips.filter((c) => ids.has(c.id)).map((c) => ({ ...c, id: newId() }));
    if (!picked.length) return;
    let dest: Track | undefined;
    if (destId === null) {
      dest = this.cloneTrack(t, this.uniqueName(`${t.name} chop`));
      dest.clips = picked;
      dest.notes = [];
      dest.items = undefined;
      const at = this.project.tracks.findIndex((x) => x.id === t.id);
      this.project.tracks.splice(at + 1, 0, dest);
    } else {
      dest = this.project.tracks.find((x) => x.id === destId);
      if (!dest) return;
      dest.clips = [...(dest.clips ?? []), ...picked].sort((x, y) => x.tick - y.tick);
    }
    if (move) t.clips = clips.filter((c) => !ids.has(c.id));
    this.activeTrack = dest.id;
    this.clipSel = new Set(picked.map((c) => c.id));
    this.emit("preset");
  }

  /** Move a track to position `to` in the list (the arrangement lanes, mixer and Alt+number shortcuts all follow the order). */
  moveTrack(id: number, to: number) {
    const tracks = this.project.tracks;
    const from = tracks.findIndex((x) => x.id === id);
    if (from < 0) return;
    const dest = Math.max(0, Math.min(tracks.length - 1, to));
    if (dest === from) return;
    const [t] = tracks.splice(from, 1);
    tracks.splice(dest, 0, t);
    this.emit("project");
  }

  /** Replace one drum of a sampled kit with the user's own audio file (`null` = back to the kit's sample). */
  async setDrumSample(trackId: number, pitch: number, file: File | null) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const all = { ...t.drumSamples };
    if (file) {
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-1", await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const key = `drumsample:${hash}`;
      await putAudio(key, file);
      all[pitch] = { key, name: file.name };
    } else delete all[pitch];
    t.drumSamples = Object.keys(all).length ? all : undefined;
    this.emit("mixer");
  }

  /** The pads of a drum track, as an editable copy (the General MIDI set is copied on the first edit). */
  private padsFor(t: Track): Pad[] {
    return (t.pads ??= GM_PADS.map((p) => ({ ...p })));
  }

  patchPad(trackId: number, note: number, patch: Partial<Pad>) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const pad = this.padsFor(t).find((p) => p.note === note);
    if (!pad) return;
    if (patch.note !== undefined && patch.note !== note && t.pads!.some((p) => p.note === patch.note)) return void this.toast(`Note ${patch.note} already has a pad.`, 2200);
    Object.assign(pad, patch);
    if (patch.note !== undefined && patch.note !== note && t.drums?.[note]) {
      t.drums[patch.note] = t.drums[note];
      delete t.drums[note];
    }
    this.emit("preset");
  }

  addPad(trackId: number) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    const pads = this.padsFor(t);
    let note = 60;
    while (pads.some((p) => p.note === note) && note < 127) note++;
    pads.push({ note, name: `Pad ${note}`, sound: "tom" });
    pads.sort((a, b) => b.note - a.note);
    this.emit("preset");
  }

  removePad(trackId: number, note: number) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    t.pads = this.padsFor(t).filter((p) => p.note !== note);
    this.emit("preset");
  }

  /** Back to the General MIDI pads. */
  resetPads(trackId: number) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    t.pads = undefined;
    this.emit("preset");
  }

  /** Master section (output level). */
  setMix(patch: Partial<Mix>) {
    this.project.mix = { ...MIX_DEFAULT, ...this.project.mix, ...patch };
    this.emit("mixer");
  }

  setTempo(bpm: number) {
    this.project.tempo = Math.max(30, Math.min(300, Math.round(bpm * 100) / 100));
    this.emit("project");
  }

  /** Replace a track's EQ bands (the EQ editor; not an undo step, like other sound settings). */
  setEq(trackId: number, bands: EqBand[], solo?: number) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t) return;
    t.eq = bands;
    t.eqSolo = solo;
    this.emit("mixer");
  }

  setEqSolo(band: number | undefined) {
    this.track.eqSolo = band;
    this.emit("mixer");
  }

  removeTrack(id: number) {
    const p = this.project;
    p.tracks = p.tracks.filter((t) => t.id !== id);
    if (this.activeTrack === id) this.activeTrack = p.tracks[0]?.id ?? -1;
    this.selection.clear();
    this.emit("project");
  }

  /** Replace the whole project (open / restore / new). Clears selection and undo history. */
  load(p: Project, saved = true) {
    this.project = p;
    this.projectDir = null;
    if (saved) this.savedSig = toSidecar(p, true);
    this.activeTrack = p.tracks[0]?.id ?? -1;
    this.selection.clear();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.pending = null;
    this.emit("preset");
  }

  begin() {
    if (!this.pending) this.pending = clone(this.project);
  }
  end() {
    if (!this.pending) return;
    const before = this.pending;
    this.pending = null;
    this.fitItems();
    const after = clone(this.project);
    if (same(before, after)) return;
    this.undoStack.push({ before, after });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit("notes");
  }
  /** Run an edit as one undo step. */
  edit(fn: () => void) {
    this.begin();
    fn();
    this.sort();
    this.end();
  }
  sort() {
    for (const t of this.project.tracks) t.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
    this.fitItems();
  }

  private restore(s: Snapshot) {
    this.project.tracks.forEach((t, i) => {
      t.notes = s.notes[i]?.map((n) => ({ ...n })) ?? [];
      t.clips = s.clips[i]?.map((c) => ({ ...c }));
      t.items = s.items[i]?.map((it) => ({ ...it, hid: it.hid?.map((n) => ({ ...n })) }));
    });
    this.selection.clear();
    this.clipSel.clear();
    this.itemSel.clear();
    this.emit("notes");
    this.emit("project"); // clips changed: songs must be rescheduled
  }
  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    this.redoStack.push(e);
    this.restore(e.before);
  }
  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    this.undoStack.push(e);
    this.restore(e.after);
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
}
