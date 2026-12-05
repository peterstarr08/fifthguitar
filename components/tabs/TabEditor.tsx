"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadAlphaTab } from "./alphatab";
import { GROUPS, commands, keyName } from "./commands";
import Dialogs, { type FileActions } from "./Dialogs";
import * as d from "./doc";
import { Editor } from "./editor";
import { ACCEPT, confirmDiscard, exportMidi, openFile, restore, saveGp, startAutosave } from "./files";
import Keypad, { Cmd, CommandGroup } from "./Keypad";
import ScoreView from "./ScoreView";
import TrackPanel, { TrackSelect } from "./TrackPanel";
import "./tabs.css";

const COMPACT = "(max-width: 860px), (max-height: 520px), (pointer: coarse)";

function useMedia(query: string) {
  return useSyncExternalStore(
    (f) => {
      const m = matchMedia(query);
      m.addEventListener("change", f);
      return () => m.removeEventListener("change", f);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/** Loads the score engine and the autosaved song, then shows the editor. */
export default function TabEditor() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        await loadAlphaTab();
        const saved = await restore();
        if (gone) return;
        const e = new Editor(saved?.score ?? d.newScore());
        if (saved) e.load(saved.score, saved.fileName, saved.saved);
        setEditor(e);
      } catch (e) {
        console.error(e);
        if (!gone) setError((e as Error).message || "The editor couldn't start.");
      }
    })();
    return () => {
      gone = true;
    };
  }, []);

  if (!editor)
    return (
      <main className="feature-page">
        <h1>Tab Editor</h1>
        <p>{error || "A free guitar tab editor that opens and saves Guitar Pro files. Loading…"}</p>
      </main>
    );
  return <Workspace editor={editor} />;
}

function Workspace({ editor }: { editor: Editor }) {
  useSyncExternalStore(editor.subscribe, editor.getVersion, editor.getVersion);
  const compact = useMedia(COMPACT);
  // null = follow the device: shown on touch screens, and for drums and keys, which have no frets to type
  const [keypadChoice, setKeypad] = useState<boolean | null>(null);
  const [tracksChoice, setTracks] = useState<boolean | null>(null);
  const tracks = tracksChoice ?? !compact;
  // a small screen has room for the score plus one of the two, not both
  const keypad = keypadChoice ?? ((compact && !tracks) || (!compact && editor.kind !== "strings"));
  const showTracks = (on: boolean) => {
    setTracks(on);
    if (compact) setKeypad(on ? false : null);
  };
  const showKeypad = (on: boolean) => {
    setKeypad(on);
    if (compact && on) setTracks(false);
  };
  const input = useRef<HTMLInputElement>(null);

  const files = useMemo<FileActions>(
    () => ({
      newFile() {
        if (!confirmDiscard(editor)) return;
        editor.player?.stop();
        editor.load(d.newScore(), "");
      },
      openFile() {
        if (confirmDiscard(editor)) input.current?.click();
      },
      save: () => void saveGp(editor),
      exportMidi: () => exportMidi(editor),
      print: () => editor.player?.print(),
    }),
    [editor],
  );

  useEffect(() => startAutosave(editor), [editor]);

  useEffect(() => {
    const warn = (ev: BeforeUnloadEvent) => {
      if (editor.dirty) ev.preventDefault();
    };
    const key = (ev: KeyboardEvent) => {
      if (editor.dialog) return;
      const target = ev.target as HTMLElement;
      if (target.closest("input, select, textarea")) return;
      const name = keyName(ev);
      const extend = ev.shiftKey;
      const done = () => ev.preventDefault();
      if (name === "ctrl+s") return done(), files.save();
      if (name === "ctrl+o") return done(), files.openFile();
      if (name === "space") return done(), editor.player?.playPause();
      if (name === "escape") return editor.clearSelection();
      if (/^\d$/.test(name)) return done(), editor.typeDigit(Number(name));
      if (name === "arrowleft" || name === "shift+arrowleft") return done(), editor.left(extend);
      if (name === "arrowright" || name === "shift+arrowright") return done(), editor.right(extend);
      if (name === "ctrl+arrowleft" || name === "ctrl+shift+arrowleft") return done(), editor.prevBar(extend);
      if (name === "ctrl+arrowright" || name === "ctrl+shift+arrowright") return done(), editor.nextBar(extend);
      if (name === "arrowup") return done(), editor.up();
      if (name === "arrowdown") return done(), editor.down();
      if (name === "home") return done(), editor.first(extend);
      if (name === "end") return done(), editor.last(extend);
      const cmd = commands().find((c) => c.keys?.includes(name));
      if (!cmd) return;
      // Enter on a focused button should press that button
      if (name === "enter" && target.closest("button, a")) return;
      done();
      if (!cmd.disabled?.(editor)) cmd.run(editor);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("beforeunload", warn);
    };
  }, [editor, files]);

  const c = editor.cursor;
  const mb = editor.masterBar;
  const fill = d.barFill(editor.score, editor.bar.voices[c.voice], c.bar);
  const note = editor.note;

  return (
    <div
      className="tb"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file && confirmDiscard(editor)) void openFile(editor, file);
      }}
    >
      <header className="tb-top">
        <Link href="/" className="tb-back" aria-label="Back to all tools" title="All tools">
          ←
        </Link>
        <button type="button" className="tb-title" onClick={() => editor.open("song")} title="Song info">
          <strong>{editor.score.title || "Untitled"}</strong>
          <span>
            {editor.score.artist || (editor.dirty ? "Not saved to a file" : editor.fileName || "Tab Editor")}
            {editor.dirty && editor.score.artist ? " · not saved" : ""}
          </span>
        </button>
        <div className="tb-transport">
          <button type="button" className="primary tb-play" onClick={() => editor.player?.playPause()} aria-label={editor.playing ? "Pause" : "Play"} title="Play / pause (Space)">
            {editor.playing ? "❚❚" : editor.playerReady ? "▶" : `${editor.soundProgress}%`}
          </button>
          <button type="button" onClick={() => editor.player?.stop()} aria-label="Stop" title="Stop">
            ■
          </button>
          <button type="button" className={`tb-wide${editor.loop ? " on" : ""}`} aria-pressed={editor.loop} onClick={() => editor.set("loop", !editor.loop)} title="Loop the selection or the song">
            Loop
          </button>
          <button type="button" className={`tb-wide${editor.metronome ? " on" : ""}`} aria-pressed={editor.metronome} onClick={() => editor.set("metronome", !editor.metronome)}>
            Click
          </button>
          <select className="tb-wide" value={editor.speed} onChange={(e) => editor.set("speed", Number(e.target.value))} aria-label="Playback speed" title="Playback speed">
            {[...new Set([0.25, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.25, 1.5, 2, editor.speed])]
              .sort((a, b) => a - b)
              .map((s) => (
                <option key={s} value={s}>
                  {Math.round(s * 100)}%
                </option>
              ))}
          </select>
          <button type="button" onClick={() => editor.open("tempo")} title="Tempo">
            ♩={Math.round(d.tempoAt(editor.score, c.bar))}
          </button>
        </div>
        <span className="tb-spacer" />
        <Cmd editor={editor} cmd="undo" label="↶" />
        <Cmd editor={editor} cmd="redo" label="↷" />
        <button type="button" className="tb-wide" onClick={files.openFile}>
          Open
        </button>
        <button type="button" className="tb-wide" onClick={files.save}>
          Save .gp
        </button>
        <button type="button" onClick={() => editor.open("menu")} aria-label="Menu" title="Menu">
          ☰
        </button>
      </header>

      <div className="tb-main">
        <aside className="tb-palette">
          {GROUPS.filter((g) => editor.kind === "strings" || (g.id !== "slide" && g.id !== "harmonic")).map((g) => (
            <section key={g.id}>
              <h3>{g.label}</h3>
              <div className="tb-grid">
                <CommandGroup editor={editor} group={g.id} />
              </div>
            </section>
          ))}
        </aside>
        <div className="tb-center">
          <ScoreView editor={editor} />
          {editor.message && (
            <div className="tb-toast" role="status">
              {editor.message}
            </div>
          )}
          <div className="tb-status">
            <TrackSelect editor={editor} />
            <button type="button" onClick={() => editor.open("bar")} title="Bar settings">
              Bar {c.bar + 1}/{editor.score.masterBars.length} · {mb.timeSignatureNumerator}/{mb.timeSignatureDenominator}
            </button>
            {fill === "over" && <span className="bad">too many beats</span>}
            {fill === "under" && <span className="bad">bar not full</span>}
            <span className="tb-wide">
              {c.voice > 0 && `Voice ${c.voice + 1} · `}
              {note && editor.kind === "strings" && `${d.pitchName(note.realValue)} (string ${editor.staff.tuning.length - c.string + 1}, fret ${note.fret})`}
            </span>
            <span className="tb-spacer" />
            <button type="button" className={tracks ? "on" : ""} aria-pressed={tracks} onClick={() => showTracks(!tracks)}>
              Tracks
            </button>
            <button type="button" className={keypad ? "on" : ""} aria-pressed={keypad} onClick={() => showKeypad(!keypad)}>
              Keypad
            </button>
          </div>
        </div>
      </div>

      {tracks && <TrackPanel editor={editor} />}
      {keypad && <Keypad editor={editor} onHide={() => setKeypad(false)} />}

      <input
        ref={input}
        type="file"
        hidden
        // phones grey out unknown extensions when `accept` is set, so only filter on desktop
        accept={compact ? undefined : ACCEPT}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void openFile(editor, file);
          e.target.value = "";
        }}
      />
      <Dialogs editor={editor} files={files} />
    </div>
  );
}
