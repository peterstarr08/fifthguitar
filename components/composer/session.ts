import { audioData, decode, sha1 } from "./audio";
import { flatEq } from "./eq";
import { GP_RE, parseGuitarPro } from "./gp";
import { exportMidi } from "./midi";
import { splitIntoStems } from "./stems";
import { STEM_NAMES } from "./stemsDsp";
import { exportMusicXml, fromSidecar, importMusicXml, readScoreFile, toSidecar } from "./musicxml";
import { COLORS, PPQ, barTicks, defaultProject, newId, totalTicks, type Track } from "./model";
import { getAudio, getKv, putAudio, putKv } from "./persist";
import type { Store } from "./store";

const SESSION_KEY = "session";
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** Decode a song file and add it as an audio track aligned to bar 1. */
export async function addAudioTrack(store: Store, file: File) {
  const bytes = await file.arrayBuffer();
  const key = await sha1(bytes);
  const [data] = await Promise.all([decode(bytes.slice(0)), putAudio(key, file).catch(() => undefined)]);
  const p = store.project;
  const track: Track = {
    id: newId(),
    name: stem(file.name),
    kind: "audio",
    preset: "",
    color: COLORS[p.tracks.length % COLORS.length],
    vol: -4,
    pan: 0,
    mute: false,
    solo: false,
    notes: [],
    audio: { key, file: file.name, start: 0, bpm: p.tempo },
    eq: flatEq(),
  };
  audioData.set(track.id, data);
  p.tracks.push(track);
  // make the timeline long enough to hold the whole song
  const songTicks = (data.buffer.duration * p.tempo * PPQ) / 60;
  p.bars = Math.max(p.bars, Math.min(256, Math.ceil(songTicks / barTicks(p))));
  store.activeTrack = track.id;
  store.selection.clear();
  store.emit("project");
}

const STEM_COLOR = { drums: "#ff9470", bass: "#f2c14e", other: "#8ab4ff", vocals: "#ff7fa8" } as const;
const STEM_LABEL = { drums: "Drums", bass: "Bass", other: "Other", vocals: "Vocals" } as const;

/**
 * Turn the four WAV files a stem split produced into tracks, inserted right below the song they came from and
 * aligned exactly like it (same offset and BPM). The original is muted (not removed) so the stems replace it in the mix.
 */
export async function addStems(store: Store, sourceId: number, wavs: ArrayBuffer[]): Promise<boolean> {
  const src = store.project.tracks.find((t) => t.id === sourceId);
  if (!src?.audio) return false;
  const made: Track[] = [];
  for (let i = 0; i < STEM_NAMES.length; i++) {
    const stemName = STEM_NAMES[i];
    const bytes = wavs[i];
    const key = await sha1(bytes);
    await putAudio(key, new Blob([bytes], { type: "audio/wav" })).catch(() => undefined);
    const data = await decode(bytes.slice(0));
    const t: Track = {
      id: newId(),
      name: `${src.name} · ${STEM_LABEL[stemName]}`,
      kind: "audio",
      preset: "",
      color: STEM_COLOR[stemName],
      vol: -4,
      pan: 0,
      mute: false,
      solo: false,
      notes: [],
      audio: { key, file: `${stem(src.audio.file)}-${stemName}.wav`, start: src.audio.start, bpm: src.audio.bpm, stem: stemName, of: src.audio.key },
      eq: flatEq(),
    };
    audioData.set(t.id, data);
    made.push(t);
  }
  const p = store.project;
  const at = p.tracks.findIndex((t) => t.id === sourceId);
  p.tracks.splice(at < 0 ? p.tracks.length : at + 1, 0, ...made);
  if (at >= 0) p.tracks[at].mute = true;
  // only follow the new tracks if you're still looking at the song; if you've moved on, leave your selection alone
  if (store.activeTrack === sourceId) {
    store.activeTrack = made[0].id;
    store.selection.clear();
  }
  store.emit("project");
  return true;
}

/**
 * Start splitting a song into stems as a global background job: progress and Cancel live in the status bar and
 * survive switching tracks / tabs. Only one job runs at a time.
 */
export function startStemSplit(store: Store, trackId: number) {
  if (store.job) return void store.toast("Another task is already running.");
  const src = store.project.tracks.find((t) => t.id === trackId);
  const data = audioData.get(trackId);
  if (!src?.audio || !data) return;
  const job = splitIntoStems(data.buffer, (p) => store.updateJob({ text: p.text, pct: p.pct, etaSec: p.etaSec }));
  store.setJob({ kind: "stems", trackId, title: `Splitting "${src.name}" into stems`, text: "Starting…", cancel: () => job.cancel() });
  void (async () => {
    try {
      const { wavs, backend } = await job.promise;
      store.updateJob({ text: "Building the stem tracks…", pct: undefined, etaSec: undefined });
      const ok = await addStems(store, trackId, wavs);
      store.toast(ok ? `Added 4 stem tracks for "${src.name}" (${backend === "webgpu" ? "on the GPU" : "on the CPU"})` : `"${src.name}" was removed while splitting, so the stems were discarded`, ok ? 8000 : 10000);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.toast(/cancelled/.test(msg) ? "Stem splitting cancelled" : `Stem splitting failed: ${msg}`, /cancelled/.test(msg) ? 4000 : 20000);
    } finally {
      store.setJob(null);
    }
  })();
}

/** Attach a file to an audio track whose data is missing (e.g. a project opened on another machine). */
export async function relinkAudio(store: Store, track: Track, file: File) {
  if (!track.audio) return;
  const bytes = await file.arrayBuffer();
  const key = await sha1(bytes);
  const data = await decode(bytes.slice(0));
  await putAudio(key, file).catch(() => undefined);
  if (key !== track.audio.key) store.toast("That file differs from the original; alignment may be off.");
  track.audio.key = key;
  track.audio.file = file.name;
  audioData.set(track.id, data);
  store.emit("project");
}

/** Load decoded audio for every audio track that doesn't have it yet, from IndexedDB. */
export async function restoreAudio(store: Store) {
  for (const t of store.project.tracks) {
    if (t.kind !== "audio" || !t.audio || audioData.has(t.id)) continue;
    try {
      const blob = await getAudio(t.audio.key);
      if (blob) audioData.set(t.id, await decode(await blob.arrayBuffer()));
    } catch {
      /* leave it unlinked; the track strip offers Relink */
    }
  }
  store.emit("project");
}

export const missingAudio = (store: Store) => store.project.tracks.filter((t) => t.kind === "audio" && !audioData.has(t.id));

export async function restoreSession(store: Store): Promise<boolean> {
  try {
    const json = await getKv(SESSION_KEY);
    const p = json ? fromSidecar(json) : null;
    if (!p || !p.tracks.length) return false;
    for (const t of p.tracks) t.notes ??= [];
    store.load(p, false); // restored autosave: not yet saved to a file
    await restoreAudio(store);
    return true;
  } catch {
    return false;
  }
}

/** Save the whole project (notes included) to IndexedDB shortly after the last change. */
export function startAutosave(store: Store) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = store.onChange((kind) => {
    if (kind === "job") return; // progress ticks aren't edits
    clearTimeout(timer);
    timer = setTimeout(() => void putKv(SESSION_KEY, toSidecar(store.project, true)).catch(() => undefined), 1500);
  });
  return () => {
    off();
    clearTimeout(timer);
  };
}

export function downloadScore(store: Store) {
  const xml = exportMusicXml(store.project);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([xml], { type: "application/vnd.recordare.musicxml+xml" }));
  a.download = `${store.project.name.replace(/[\\/:*?"<>|]+/g, "_") || "composition"}.musicxml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  store.markSaved();
  store.toast("Saved " + a.download);
}

export function downloadMidi(store: Store) {
  const bytes = exportMidi(store.project);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "audio/midi" }));
  a.download = `${store.project.name.replace(/[\\/:*?"<>|]+/g, "_") || "composition"}.mid`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  store.toast("Exported " + a.download);
}

/**
 * Import a Guitar Pro tab. "replace" is what Open does: the tab becomes the project (tempo, meter, tracks); the
 * caller is responsible for warning about unsaved work first. "add" is the Add track menu: the tab's tracks join
 * the current project, whose tempo and meter stay as they are.
 */
export async function importTab(store: Store, file: File, mode: "replace" | "add") {
  const { project, warnings, tabTempo } = await parseGuitarPro(await file.arrayBuffer(), file.name);
  const p = store.project;
  const n = project.tracks.length;
  if (mode === "replace") {
    store.load(project);
    store.toast(`Opened "${project.name}": ${n} track${n > 1 ? "s" : ""} at ${tabTempo} BPM${warnings.length ? " (" + warnings.join("; ") + ")" : ""}`);
    return;
  }
  p.tracks.push(...project.tracks);
  const need = Math.max(...project.tracks.flatMap((t) => t.notes.map((x) => x.tick + x.dur)));
  if (need > totalTicks(p)) p.bars = Math.min(256, Math.ceil(need / barTicks(p)));
  if (tabTempo !== Math.round(p.tempo)) warnings.unshift(`the tab is ${tabTempo} BPM; the project stays at ${p.tempo}`);
  if (project.beatsPerBar !== p.beatsPerBar || project.beatUnit !== p.beatUnit) warnings.unshift(`the tab is ${project.beatsPerBar}/${project.beatUnit}; the project is ${p.beatsPerBar}/${p.beatUnit}`);
  store.activeTrack = project.tracks[0].id;
  store.selection.clear();
  store.emit("preset");
  store.toast(`Added ${n} track${n > 1 ? "s" : ""} from "${project.name}"${warnings.length ? " (" + warnings.join("; ") + ")" : ""}`);
}

export async function openScore(store: Store, file: File) {
  if (GP_RE.test(file.name)) return importTab(store, file, "replace");
  const p = importMusicXml(await readScoreFile(file));
  store.load(p);
  await restoreAudio(store);
  const missing = missingAudio(store);
  store.toast(missing.length ? `Opened. ${missing.length} audio file(s) need relinking.` : `Opened ${file.name}`);
}

export function newProject(store: Store) {
  store.load(defaultProject());
}
