import { unzipSync, zipSync } from "fflate";
import { audioData, decode, sha1 } from "./audio";
import { downloadScore, restoreAudio } from "./session";
import { exportMusicXml, importMusicXml, readScoreFile } from "./musicxml";
import { getAudio, putAudio } from "./persist";
import type { Store } from "./store";

/*
 * Project folders. A song with its stems is more than one file, so a project that has audio saves as a folder:
 *
 *   My Song/
 *     My Song.musicxml        notes, tempo, mixer, EQ, alignment (the same MusicXML the plain Save writes)
 *     audio/original.mp3      the files exactly as they were imported
 *     stems/original-drums.wav  ... -bass, -other, -vocals
 *
 * Where the browser has the File System Access API (Chrome / Edge) it is a real folder you pick once; Save then
 * rewrites it in place. Elsewhere the same layout is downloaded as a .zip. Opening matches audio files to tracks by
 * content hash, so a file you renamed or moved still finds its track.
 */

interface FsHandle { kind: "file" | "directory"; name: string }
interface FsFile extends FsHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(d: Blob | BufferSource): Promise<void>; close(): Promise<void> }>;
}
export interface FsDir extends FsHandle {
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<FsDir>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FsFile>;
  entries(): AsyncIterable<[string, FsFile | FsDir]>;
  requestPermission?(o: { mode: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}
type Picker = (o?: { mode?: "read" | "readwrite"; id?: string }) => Promise<FsDir>;
const picker = (): Picker | undefined => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker;

export const canUseFolders = () => typeof picker() === "function";
const AUDIO_RE = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i;
const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "_").trim();
const stemOf = (s: string) => s.replace(/\.[^.]+$/, "");
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

interface Out {
  path: string; // relative to the project folder, forward slashes
  data: Blob | Uint8Array;
}

/** Everything a project folder contains, plus the names of audio files that could not be found. */
async function collect(store: Store): Promise<{ files: Out[]; missing: string[]; base: string }> {
  const p = store.project;
  const base = safe(p.name) || "composition";
  const files: Out[] = [{ path: `${base}.musicxml`, data: new Blob([exportMusicXml(p)], { type: "application/vnd.recordare.musicxml+xml" }) }];
  const missing: string[] = [];
  const done = new Map<string, string>(); // content key -> path already written
  const used = new Set<string>();
  for (const t of p.tracks) {
    if (t.kind !== "audio" || !t.audio) continue;
    if (done.has(t.audio.key)) continue;
    const blob = await getAudio(t.audio.key).catch(() => undefined);
    if (!blob) {
      missing.push(t.audio.file);
      continue;
    }
    const dir = t.audio.stem ? "stems" : "audio";
    let name = safe(t.audio.file) || "audio";
    for (let n = 2; used.has(`${dir}/${name}`); n++) name = `${stemOf(safe(t.audio.file))}-${n}${/\.[^.]+$/.exec(t.audio.file)?.[0] ?? ""}`;
    used.add(`${dir}/${name}`);
    done.set(t.audio.key, `${dir}/${name}`);
    files.push({ path: `${dir}/${name}`, data: blob });
  }
  return { files, missing, base };
}

async function writeFile(root: FsDir, path: string, data: Blob | Uint8Array) {
  const parts = path.split("/");
  let dir = root;
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
  const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
  await w.write(data instanceof Blob ? data : (data as unknown as BufferSource));
  await w.close();
}

async function hasProjectFile(dir: FsDir): Promise<boolean> {
  for await (const [name, h] of dir.entries()) if (h.kind === "file" && /\.musicxml$/i.test(name)) return true;
  return false;
}

/**
 * Save the project as a folder (or a .zip where folders aren't available). `pick` forces the folder chooser
 * ("Save as"); otherwise a folder used before in this session is rewritten in place.
 */
export async function saveProjectFolder(store: Store, pick = false) {
  const { files, missing, base } = await collect(store);
  const warn = missing.length ? ` (${missing.length} audio file${missing.length > 1 ? "s" : ""} not found: relink ${missing.length > 1 ? "them" : "it"} first)` : "";
  const pickDir = picker();
  if (pickDir) {
    try {
      let dir = store.projectDir as FsDir | null;
      if (dir && !pick) {
        if (dir.requestPermission && (await dir.requestPermission({ mode: "readwrite" })) !== "granted") dir = null;
      } else dir = null;
      if (!dir) {
        const parent = await pickDir({ mode: "readwrite", id: "fifthguitar-projects" });
        // picking an existing project folder rewrites it; anything else gets a new sub-folder named after the project
        dir = (await hasProjectFile(parent)) ? parent : await parent.getDirectoryHandle(base, { create: true });
      }
      store.toast("Saving project folder…");
      for (const f of files) await writeFile(dir, f.path, f.data);
      store.projectDir = dir;
      store.markSaved();
      store.toast(`Saved to folder "${dir.name}": ${files.length} file${files.length > 1 ? "s" : ""}${warn}`);
    } catch (e) {
      if (isAbort(e)) return store.toast("Save cancelled");
      throw e;
    }
    return;
  }
  // no folder access: the same layout as a zip (audio is already compressed, so it is stored, not deflated)
  const entries: Record<string, Uint8Array | [Uint8Array, { level: 0 | 6 }]> = {};
  for (const f of files) {
    const bytes = f.data instanceof Blob ? new Uint8Array(await f.data.arrayBuffer()) : f.data;
    entries[`${base}/${f.path}`] = [bytes, { level: /\.musicxml$/i.test(f.path) ? 6 : 0 }];
  }
  const zip = zipSync(entries);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
  a.download = `${base}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  store.markSaved();
  store.toast(`Saved ${a.download} (this browser can't write folders, so it is a zip with the same layout)${warn}`);
}

/** Ctrl+S / Save: a project with audio (or one already tied to a folder) saves as a folder, otherwise a plain MusicXML file. */
export async function saveProject(store: Store) {
  const hasAudio = store.project.tracks.some((t) => t.kind === "audio");
  if (!hasAudio && !store.projectDir) return downloadScore(store);
  return saveProjectFolder(store);
}

// ---- opening ---------------------------------------------------------------------------------------------

interface InFile {
  path: string;
  read: () => Promise<ArrayBuffer>;
  file?: () => Promise<File>;
}

/** Load a project from a flat list of files (a picked folder, or an unzipped archive). */
async function loadFromFiles(store: Store, all: InFile[]) {
  const scores = all.filter((f) => /\.(musicxml|xml|mxl)$/i.test(f.path)).sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  if (!scores.length) throw new Error("No project file (.musicxml) found in there.");
  const score = scores[0];
  const scoreFile = score.file ? await score.file() : new File([await score.read()], score.path.split("/").pop() ?? "project.musicxml");
  const project = importMusicXml(await readScoreFile(scoreFile));
  store.load(project);

  // match audio files to the project's tracks by content hash
  const wanted = new Map<string, number[]>();
  for (const t of project.tracks) if (t.kind === "audio" && t.audio) wanted.set(t.audio.key, [...(wanted.get(t.audio.key) ?? []), t.id]);
  let relinked = 0;
  for (const f of all.filter((x) => AUDIO_RE.test(x.path))) {
    if (!wanted.size) break;
    const bytes = await f.read();
    const key = await sha1(bytes);
    const ids = wanted.get(key);
    if (!ids) continue;
    await putAudio(key, new Blob([bytes])).catch(() => undefined);
    const data = await decode(bytes.slice(0));
    for (const id of ids) audioData.set(id, data);
    wanted.delete(key);
    relinked++;
  }
  await restoreAudio(store); // anything not in the folder may still be in this browser's own store
  const lost = project.tracks.filter((t) => t.kind === "audio" && !audioData.has(t.id)).length;
  store.toast(`Opened "${project.name}"${relinked ? `: ${relinked} audio file${relinked > 1 ? "s" : ""} restored` : ""}${lost ? `; ${lost} track${lost > 1 ? "s need" : " needs"} relinking` : ""}`);
}

/** Open a project folder chosen with the browser's folder picker. Later saves go back into it. */
export async function openProjectFolder(store: Store) {
  const pickDir = picker();
  if (!pickDir) throw new Error("This browser can't open folders. Save as a .zip instead and open that.");
  let root: FsDir;
  try {
    root = await pickDir({ mode: "read", id: "fifthguitar-projects" });
  } catch (e) {
    if (isAbort(e)) return;
    throw e;
  }
  const all: InFile[] = [];
  const walk = async (dir: FsDir, prefix: string, depth: number) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === "file") {
        const fh = h as FsFile;
        all.push({ path: prefix + name, read: async () => (await fh.getFile()).arrayBuffer(), file: () => fh.getFile() });
      } else if (depth < 3) await walk(h as FsDir, `${prefix}${name}/`, depth + 1);
    }
  };
  await walk(root, "", 0);
  await loadFromFiles(store, all);
  store.projectDir = root;
}

/** Open a project that was saved as a .zip. */
export async function openProjectZip(store: Store, file: File) {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  } catch {
    throw new Error("That .zip file couldn't be read.");
  }
  const all: InFile[] = Object.entries(entries)
    .filter(([path]) => !path.endsWith("/") && !path.startsWith("__MACOSX"))
    .map(([path, bytes]) => ({ path, read: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }));
  await loadFromFiles(store, all);
  store.projectDir = null;
}
