import { getKv, putKv } from "@/components/composer/persist";
import * as d from "./doc";
import type { Editor } from "./editor";

/* Getting scores in and out: files on disk and the autosaved copy in the browser. */

export const ACCEPT = ".gp,.gp3,.gp4,.gp5,.gpx,.gp7,.xml,.musicxml,.mxl";
const AUTOSAVE = "tabs-autosave";

const safeName = (title: string) => title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Untitled";

function download(data: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

type SavePicker = (o: object) => Promise<{ name: string; createWritable(): Promise<{ write(d: BlobPart): Promise<void>; close(): Promise<void> }> }>;

/** Save as a Guitar Pro 7 / 8 file: a save dialog where the browser has one (desktop), else a download. */
export async function saveGp(editor: Editor) {
  try {
    const bytes = d.writeGp(d.unpack(editor.snapshot));
    const name = `${safeName(editor.score.title || editor.fileName.replace(/\.[^.]+$/, ""))}.gp`;
    const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    if (picker && matchMedia("(pointer: fine)").matches) {
      const handle = await picker({ suggestedName: name, types: [{ description: "Guitar Pro", accept: { "application/octet-stream": [".gp"] } }] });
      const out = await handle.createWritable();
      await out.write(bytes as BlobPart);
      await out.close();
      editor.markSaved(handle.name);
      editor.notify(`Saved ${handle.name}`);
    } else {
      download(bytes, name, "application/octet-stream");
      editor.markSaved(name);
      editor.notify(`Downloaded ${name}`);
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    console.error(e);
    editor.notify("The file couldn't be saved.");
  }
}

export function exportMidi(editor: Editor) {
  try {
    download(d.writeMidi(editor.score), `${safeName(editor.score.title)}.mid`, "audio/midi");
  } catch (e) {
    console.error(e);
    editor.notify("The MIDI file couldn't be made.");
  }
}

export async function openFile(editor: Editor, file: File) {
  try {
    const score = d.readScoreFile(new Uint8Array(await file.arrayBuffer()));
    if (!score.title) score.title = file.name.replace(/\.[^.]+$/, "");
    editor.player?.stop();
    editor.load(score, file.name);
    editor.notify(`Opened ${file.name}`);
  } catch (e) {
    console.error(e);
    editor.notify(`Couldn't read ${file.name}. Supported: Guitar Pro 3 to 8 and MusicXML.`);
  }
}

/** True when it's fine to throw the current score away. */
export const confirmDiscard = (editor: Editor) => !editor.dirty || window.confirm("Discard the changes you haven't saved to a file?");

export async function restore(): Promise<{ score: d.Score; fileName: string; saved: boolean } | null> {
  try {
    const raw = await getKv(AUTOSAVE);
    if (!raw) return null;
    const { snapshot, fileName, saved } = JSON.parse(raw) as { snapshot: string; fileName: string; saved: boolean };
    return { score: d.unpack(snapshot), fileName, saved };
  } catch (e) {
    console.error(e);
    return null;
  }
}

/** Keep a copy in the browser a moment after every change, and at once when the page is hidden (phones kill tabs). */
export function startAutosave(editor: Editor): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let written = "";
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const value = JSON.stringify({ snapshot: editor.snapshot, fileName: editor.fileName, saved: !editor.dirty });
    if (value === written) return;
    written = value;
    putKv(AUTOSAVE, value).catch(() => (written = ""));
  };
  let last = editor.snapshot;
  const off = editor.subscribe(() => {
    if (editor.snapshot === last && timer === undefined) return;
    last = editor.snapshot;
    clearTimeout(timer);
    timer = setTimeout(write, 800);
  });
  const hidden = () => document.visibilityState === "hidden" && write();
  document.addEventListener("visibilitychange", hidden);
  return () => {
    off();
    document.removeEventListener("visibilitychange", hidden);
    write();
  };
}
