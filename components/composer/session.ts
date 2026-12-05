import { audioData, decode, sha1 } from "./audio";
import type { Engine } from "./engine";
import { GP_RE, parseGuitarPro } from "./gp";
import { exportMidi } from "./midi";
import { splitIntoStems } from "./stems";
import { STEM_NAMES } from "./stemsDsp";
import { exportMusicXml, fromSidecar, importMusicXml, readScoreFile, toSidecar } from "./musicxml";
import { barTicks, defaultProject, newId, totalTicks, type Source, type Track } from "./model";
import { getAudio, getKv, putAudio, putKv } from "./persist";
import type { Store } from "./store";

const SESSION_KEY = "session";
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** Decode an audio file and put it on `track` at `tick` (a new track when `track` is null, aligned to bar 1). */
export async function addAudioTrack(store: Store, file: File, track: Track | null = null, tick = 0) {
  const bytes = await file.arrayBuffer();
  const key = await sha1(bytes);
  const [data] = await Promise.all([decode(bytes.slice(0)), putAudio(key, file).catch(() => undefined)]);
  const existing = store.project.sources?.[key];
  const source: Source = existing ?? { key, file: file.name, start: 0, bpm: store.project.tempo };
  store.addAudioClip(source, data, track, tick, stem(file.name));
}

const STEM_COLOR = { drums: "#ff9470", bass: "#f2c14e", other: "#8ab4ff", vocals: "#ff7fa8" } as const;
const STEM_LABEL = { drums: "Drums", bass: "Bass", other: "Other", vocals: "Vocals" } as const;

/**
 * Turn the four WAV files a stem split produced into tracks, inserted right below the track the song was on and
 * laid out exactly like it (same clips, offsets and BPM). The original track is muted (not removed) so the stems replace it in the mix.
 */
export async function addStems(store: Store, trackId: number, srcKey: string, wavs: ArrayBuffer[]): Promise<boolean> {
  const p = store.project;
  const srcTrack = p.tracks.find((t) => t.id === trackId);
  const srcSource = p.sources?.[srcKey];
  if (!srcTrack || !srcSource) return false;
  const made: Track[] = [];
  for (let i = 0; i < STEM_NAMES.length; i++) {
    const stemName = STEM_NAMES[i];
    const bytes = wavs[i];
    const key = await sha1(bytes);
    await putAudio(key, new Blob([bytes], { type: "audio/wav" })).catch(() => undefined);
    const data = await decode(bytes.slice(0));
    p.sources = { ...p.sources, [key]: { key, file: `${stem(srcSource.file)}-${stemName}.wav`, start: srcSource.start, bpm: srcSource.bpm, stem: stemName, of: srcKey } };
    audioData.set(key, data);
    made.push({
      id: newId(),
      name: `${srcTrack.name} · ${STEM_LABEL[stemName]}`,
      kind: "none",
      preset: "",
      color: STEM_COLOR[stemName],
      vol: -4,
      pan: 0,
      mute: false,
      solo: false,
      notes: [],
      clips: (srcTrack.clips ?? []).filter((c) => c.src === srcKey).map((c) => ({ ...c, id: newId(), src: key })),
    });
  }
  const at = p.tracks.findIndex((t) => t.id === trackId);
  p.tracks.splice(at < 0 ? p.tracks.length : at + 1, 0, ...made);
  if (at >= 0) p.tracks[at].mute = true;
  // only follow the new tracks if you're still looking at the song; if you've moved on, leave your selection alone
  if (store.activeTrack === trackId) {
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
export function startStemSplit(store: Store, trackId: number, srcKey: string) {
  if (store.job) return void store.toast("Another task is already running.");
  const src = store.project.tracks.find((t) => t.id === trackId);
  const data = audioData.get(srcKey);
  if (!src || !data) return;
  const job = splitIntoStems(data.buffer, (p) => store.updateJob({ text: p.text, pct: p.pct, etaSec: p.etaSec }));
  store.setJob({ kind: "stems", trackId, title: `Splitting "${src.name}" into stems`, text: "Starting…", cancel: () => job.cancel() });
  void (async () => {
    try {
      const { wavs, backend } = await job.promise;
      store.updateJob({ text: "Building the stem tracks…", pct: undefined, etaSec: undefined });
      const ok = await addStems(store, trackId, srcKey, wavs);
      store.toast(ok ? `Added 4 stem tracks for "${src.name}" (${backend === "webgpu" ? "on the GPU" : "on the CPU"})` : `"${src.name}" was removed while splitting, so the stems were discarded`, ok ? 8000 : 10000);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.toast(/cancelled/.test(msg) ? "Stem splitting cancelled" : `Stem splitting failed: ${msg}`, /cancelled/.test(msg) ? 4000 : 20000);
    } finally {
      store.setJob(null);
    }
  })();
}

/** Attach a file to an imported source whose data is missing (e.g. a project opened on another machine). */
export async function relinkAudio(store: Store, source: Source, file: File) {
  const bytes = await file.arrayBuffer();
  const key = await sha1(bytes);
  const data = await decode(bytes.slice(0));
  await putAudio(key, file).catch(() => undefined);
  if (key !== source.key) {
    store.toast("That file differs from the original; alignment may be off.");
    const p = store.project;
    const next: Source = { ...source, key, file: file.name };
    const sources = { ...p.sources };
    delete sources[source.key];
    p.sources = { ...sources, [key]: next };
    for (const t of p.tracks) for (const c of t.clips ?? []) if (c.src === source.key) c.src = key;
  } else source.file = file.name;
  store.attachAudio(key, data);
}

/** Load decoded audio for every imported file that doesn't have it yet, from IndexedDB. */
export async function restoreAudio(store: Store) {
  for (const src of Object.values(store.project.sources ?? {})) {
    if (audioData.has(src.key)) continue;
    try {
      const blob = await getAudio(src.key);
      if (blob) store.attachAudio(src.key, await decode(await blob.arrayBuffer()));
    } catch {
      /* leave it unlinked; the track strip offers Relink */
    }
  }
  store.emit("project");
}

/** Imported files some clip uses whose audio isn't loaded. */
export const missingAudio = (store: Store): Source[] => {
  const used = new Set(store.project.tracks.flatMap((t) => (t.clips ?? []).map((c) => c.src)));
  return Object.values(store.project.sources ?? {}).filter((s) => used.has(s.key) && !audioData.has(s.key));
};

export async function restoreSession(store: Store): Promise<boolean> {
  try {
    const json = await getKv(SESSION_KEY);
    const p = json ? fromSidecar(json) : null;
    if (!p) return false;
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
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void putKv(SESSION_KEY, toSidecar(store.project, true)).catch(() => undefined), 1500);
  };
  const off = store.onChange((kind) => {
    if (kind === "job") return; // progress ticks aren't edits
    arm();
  });
  // autosave only starts once the previous session has been restored; anything edited before that moment
  // (a click right after load) would otherwise wait for the next edit to be saved
  if (store.isDirty()) arm();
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

/** 16-bit stereo WAV from two float channels. */
function wavBytes(left: Float32Array, right: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const n = left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 4, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 4, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 4, true);
  // the limiter lets sharp peaks through: turn the whole file down rather than chop them (that is audible as crackle)
  let peak = 0;
  for (const ch of [left, right]) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ch[i]));
  const gain = peak > 0.99 ? 0.99 / peak : 1;
  const q = (x: number) => Math.round(Math.max(-1, Math.min(1, x * gain)) * 32767);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, q(left[i]), true);
    v.setInt16(46 + i * 4, q(right[i]), true);
  }
  return new Uint8Array(buf);
}

/** Bounce the project to a WAV file: renders the mix offline (nothing plays) and saves it. */
export function bounceWav(store: Store, eng: Pick<Engine, "render">) {
  if (store.job) return void store.toast("Another task is already running.");
  let cancel = false;
  store.setJob({ kind: "bounce", trackId: store.activeTrack, title: "Bouncing to WAV", text: "Rendering the mix…", cancel: () => (cancel = true) });
  void (async () => {
    try {
      const out = await eng.render({ cancelled: () => cancel, onProgress: (pct) => store.updateJob({ pct }) });
      if (!out) return void store.toast("Bounce cancelled");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([wavBytes(out.left, out.right, out.sampleRate)], { type: "audio/wav" }));
      a.download = `${store.project.name.replace(/[\\/:*?"<>|]+/g, "_") || "composition"}.wav`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      store.toast("Bounced " + a.download, 5000);
    } catch (e) {
      store.toast(`Bounce failed: ${e instanceof Error ? e.message : String(e)}`, 12000);
    } finally {
      store.setJob(null);
    }
  })();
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
