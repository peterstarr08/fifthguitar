import { toSidecar } from "./musicxml";
import { COLORS, defaultProject, newId, type AudioInfo, type Note, type Project, type Track, type TrackKind, type YouTubeRef } from "./model";

type Snapshot = Note[][]; // notes per track, by track order

export type ChangeKind = "notes" | "mixer" | "preset" | "project" | "job";

/** A long-running background task (currently only stem splitting). Lives in the store, not a panel, so switching tracks or tabs can't lose it. */
export interface Job {
  kind: "stems";
  trackId: number;
  title: string;
  text: string;
  pct?: number; // 0..1 when known
  etaSec?: number;
  cancel: () => void;
}
type Listener = (kind: ChangeKind) => void;

const MAX_UNDO = 300;
const clone = (p: Project): Snapshot => p.tracks.map((t) => t.notes.map((n) => ({ ...n })));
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
  activeTrack: number = this.project.tracks[0].id;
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
  tool: "draw" | "select" | "erase" | "hand" = "draw";
  gridDiv = 4; // subdivisions per quarter note, 0 = bar
  snap = true;
  lock = false; // snap drawn / moved notes to the project scale
  follow = true;
  /** Horizontal view shared by the roll and the lanes under it (written by the roll each frame). */
  view = { x: 0, ppt: 0.12 };
  drawn = 0; // bumped on every roll repaint so lanes know to follow
  lastLen = 120; // length of the most recently drawn note, reused for the next one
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
    this.listeners.forEach((l) => l(kind));
  }

  get track(): Track {
    return this.project.tracks.find((t) => t.id === this.activeTrack) ?? this.project.tracks[0];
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

  toggle(key: "snap" | "metronome" | "loop" | "follow" | "lock") {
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
  setTrack(id: number, patch: Partial<Pick<Track, "duck" | "fx" | "preset" | "hidden">>, kind: "mixer" | "preset" = "preset") {
    const t = this.project.tracks.find((x) => x.id === id);
    if (!t) return;
    Object.assign(t, patch);
    this.emit(kind);
  }

  /** Alt-click on the eye: show only this track, or everything again if it already is the only one. */
  soloView(id: number) {
    const ts = this.project.tracks;
    const only = ts.every((t) => (t.id === id ? !t.hidden : t.hidden));
    for (const t of ts) t.hidden = only ? undefined : t.id !== id ? true : undefined;
    this.emit("mixer");
  }

  /** Add an empty instrument track (the next free "Guitar 3" style name) and select it. */
  addTrack(kind: Exclude<TrackKind, "audio">) {
    const p = this.project;
    const base = { guitar: "Guitar", synth: "Synth", bass: "Bass", drums: "Drums" }[kind];
    const preset = { guitar: "Clean Electric", synth: "Trap Pluck", bass: "Finger", drums: "Trap Kit" }[kind];
    let n = p.tracks.filter((t) => t.kind === kind).length + 1;
    let name = n === 1 ? base : `${base} ${n}`;
    while (p.tracks.some((t) => t.name === name)) name = `${base} ${++n}`;
    const track: Track = { id: newId(), name, kind, preset, color: COLORS[p.tracks.length % COLORS.length], vol: kind === "synth" ? -10 : -6, pan: 0, mute: false, solo: false, notes: [] };
    p.tracks.push(track);
    this.activeTrack = track.id;
    this.selection.clear();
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

  /** Change an imported song's tempo / alignment. */
  setSong(trackId: number, patch: Partial<AudioInfo>) {
    const t = this.project.tracks.find((x) => x.id === trackId);
    if (!t?.audio) return;
    Object.assign(t.audio, patch);
    this.emit("project");
  }

  setTempo(bpm: number) {
    this.project.tempo = Math.max(30, Math.min(300, Math.round(bpm * 100) / 100));
    this.emit("project");
  }

  setEqSolo(band: number | undefined) {
    this.track.eqSolo = band;
    this.emit("mixer");
  }

  removeTrack(id: number) {
    const p = this.project;
    p.tracks = p.tracks.filter((t) => t.id !== id);
    if (this.activeTrack === id) this.activeTrack = p.tracks[0].id;
    this.selection.clear();
    this.emit("project");
  }

  /** Replace the whole project (open / restore / new). Clears selection and undo history. */
  load(p: Project, saved = true) {
    this.project = p;
    this.projectDir = null;
    if (saved) this.savedSig = toSidecar(p, true);
    this.activeTrack = p.tracks[0].id;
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
  }

  private restore(s: Snapshot) {
    this.project.tracks.forEach((t, i) => (t.notes = s[i]?.map((n) => ({ ...n })) ?? []));
    this.selection.clear();
    this.emit("notes");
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
