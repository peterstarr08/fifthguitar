"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import HelpModal from "../HelpModal";
import Icon from "./Icon";
import * as A from "./actions";
import { audioData } from "./audio";
import { Engine } from "./engine";
import EqPanel from "./EqPanel";
import { FX_PRESETS, PRESETS } from "./instruments";
import { GRIDS, PPQ, barTicks, gridTicks, totalTicks, type Track } from "./model";
import RollCanvas from "./RollCanvas";
import { KEY_NAMES, SCALES } from "./scales";
import MenuButton from "./MenuButton";
import { canUseFolders, openProjectFolder, openProjectZip, saveProject, saveProjectFolder } from "./projectFolder";
import { addAudioTrack, downloadMidi, downloadScore, importTab, newProject, openScore, relinkAudio, restoreSession, startAutosave } from "./session";
import { Store } from "./store";
import NumField from "./NumField";
import Showcase from "./Showcase";
import SongPanel from "./SongPanel";
import ChordPanel from "./ChordPanel";
import DrumPanel from "./DrumPanel";
import VelocityLane from "./VelocityLane";
import YouTubeStrip from "./YouTubeStrip";
import "./composer.css";

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"],
  ["Enter · Home · End", "Playhead to start · start · end"],
  ["B · V · E", "Draw · select · erase tool (right-click also erases)"],
  ["Y · middle-drag", "Pan tool: drag to scroll the roll. On a touch screen: two fingers pan, pinch zooms"],
  ["Click / drag (draw)", "Add a note; drag sideways to set its length"],
  ["Drag note / its right edge", "Move / resize (hold Alt to bypass snap)"],
  ["Shift+click · drag empty (select)", "Add to selection · marquee select"],
  ["← → ↑ ↓", "Nudge selection by grid / semitone (Shift: bar / octave)"],
  ["[ ]  ·  − =", "Shorten / lengthen · velocity down / up (10)"],
  ["Drag in the velocity strip", "Set a note's velocity; drag sideways to paint across notes"],
  ["Ctrl+A / C / X / V", "Select all · copy · cut · paste at playhead"],
  ["Ctrl+D", "Duplicate selection after itself (rounded to whole bars)"],
  ["Q", "Quantize selection (or whole track) to the grid"],
  ["Delete", "Delete selection"],
  ["Ctrl+Z · Ctrl+Y", "Undo · redo"],
  ["Ctrl+S", "Save: a project with songs / stems saves as a folder (or a .zip where the browser can't write folders); otherwise a MusicXML file"],
  ["1–9 · Shift+1–9 · Alt+1–9", "Select · mute · solo track"],
  [", .  ·  N", "Finer / coarser grid · toggle snap"],
  ["M · L · F", "Metronome · loop · follow playhead"],
  ["Ctrl+wheel · Alt+wheel", "Zoom time · zoom rows"],
  ["Click ruler · piano keys", "Move playhead · hear a pitch"],
  ["P", "Show-off view: a full-screen player to film (Space plays, Esc exits)"],
  ["H", "Hide / show the selected track on the roll (it keeps playing). Alt-click an eye: show only that track"],
  ["C", "Open the chord stamp (melodic tracks) and focus its input"],
  ["K", "Scale lock: drawn / moved notes snap to the key's scale"],
  ["G", "Toggle glide: selected notes slide into the next note"],
  ["Drop a file on the page", "Audio → new song track · .musicxml / .mxl / Guitar Pro (.gp .gpx .gp3-5 .gp7) → open, replacing the project (warned first if unsaved)"],
  ["Double-click a track name", "Rename it (Enter confirms, Esc cancels)"],
  ["Audio track: drag waveform", "Slide the song against the grid"],
  ["EQ: drag · wheel · double-click", "Move band · change Q · toggle band"],
];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i;
const ZIP_EXT = /\.zip$/i;
const SCORE_EXT = /\.(musicxml|xml|mxl|gp|gpx|gp3|gp4|gp5|gp7)$/i;
const STEM_ICON = { drums: "drums", bass: "bass", other: "guitar", vocals: "audio" } as const;
const ADD_KINDS: ['guitar' | 'synth' | 'bass' | 'drums', string][] = [
  ['guitar', 'Guitar'],
  ['synth', 'Synth'],
  ['bass', 'Bass'],
  ['drums', 'Drums'],
];

export default function Composer() {
  const [store] = useState(() => new Store());
  const engineRef = useRef<Engine | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [ytOpen, setYtOpen] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);
  const [dockTab, setDockTab] = useState("vel");
  const [show, setShow] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const showRef = useRef(false);
  const loopBefore = useRef(true);
  const showActions = useRef({ enter: () => {}, exit: () => {} });
  const posRef = useRef<HTMLSpanElement>(null);
  const audioIn = useRef<HTMLInputElement>(null);
  const scoreIn = useRef<HTMLInputElement>(null);
  const tabAddIn = useRef<HTMLInputElement>(null);
  const relinkIn = useRef<HTMLInputElement>(null);
  const relinkFor = useRef<Track | null>(null);
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);

  useEffect(() => {
    const engine = new Engine(store);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [store]);

  // leaving the page ends any running background task (the worker would otherwise keep a 170 MB model alive)
  useEffect(() => () => store.job?.cancel(), [store]);

  // restore the last session first, then start autosaving (so the blank default never overwrites it)
  useEffect(() => {
    let dead = false;
    let stop: (() => void) | undefined;
    void restoreSession(store).then((ok) => {
      if (dead) return;
      if (ok) store.toast("Restored your last session");
      stop = startAutosave(store);
    });
    return () => {
      dead = true;
      stop?.();
    };
  }, [store]);

  // bar.beat readout: written straight to the DOM so playback never re-renders React
  useEffect(() => {
    let raf = 0;
    let shown = "";
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const eng = engineRef.current;
      if (!eng || !posRef.current) return;
      const pr = store.project;
      const t = Math.floor(eng.tick());
      const label = `${Math.floor(t / barTicks(pr)) + 1}.${Math.floor((t % barTicks(pr)) / ((PPQ * 4) / pr.beatUnit)) + 1}`;
      if (label !== shown) posRef.current.textContent = shown = label;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [store]);

  // the add-track menu closes on an outside click or Escape
  useEffect(() => {
    if (!addOpen) return;
    const away = (e: PointerEvent) => {
      if (!addRef.current?.contains(e.target as Node)) setAddOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAddOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [addOpen]);

  /** Show-off view: stop, rewind, play once through (no loop), and take the whole screen. */
  const enterShow = () => {
    loopBefore.current = store.loop;
    store.setLoop(false);
    engineRef.current?.stop(0);
    void document.documentElement.requestFullscreen?.().catch(() => {});
    setShow(true);
  };
  const exitShow = useCallback(() => {
    store.setLoop(loopBefore.current);
    engineRef.current?.stop(0);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setShow(false);
  }, [store]);
  useEffect(() => {
    showRef.current = show;
    showActions.current = { enter: enterShow, exit: exitShow };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input[type=text], input[type=number], textarea")) return;
      if (el.tagName === "SELECT" && e.key !== "Escape") return;
      const eng = engineRef.current;
      if (!eng) return;
      if (showRef.current) {
        // while the show-off player is up, only transport keys do anything
        if (e.key === " ") {
          e.preventDefault();
          void eng.toggle();
        } else if (e.key === "Escape") {
          e.preventDefault();
          showActions.current.exit();
        } else if (e.key === "Home" || e.key === "Enter") {
          e.preventDefault();
          eng.seek(0);
        }
        return;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      const bar = barTicks(store.project);
      const g = gridTicks(store.project, store.gridDiv);
      const k = e.key.toLowerCase();
      const done = () => e.preventDefault();

      if (e.code.startsWith("Digit") && !ctrl) {
        const t = store.project.tracks[Number(e.code.slice(5)) - 1];
        if (t) {
          done();
          if (e.altKey) t.solo = !t.solo;
          else if (e.shiftKey) t.mute = !t.mute;
          else return store.setActive(t.id);
          store.emit("mixer");
        }
        return;
      }
      if (ctrl) {
        switch (k) {
          case "z": done(); return e.shiftKey ? store.redo() : store.undo();
          case "y": done(); return store.redo();
          case "a": done(); return A.selectAll(store);
          case "c": done(); return A.copy(store);
          case "x": done(); return A.cut(store);
          case "v": done(); return A.paste(store, eng.tick());
          case "d": done(); return A.duplicate(store);
          case "s": done(); return void saveProject(store).catch((err) => store.toast(err instanceof Error ? err.message : "Couldn't save."));
        }
        return;
      }
      const arrow = (dt: number, dr: number) => {
        done();
        const p = A.nudge(store, dt, dr);
        if (p !== null && dr) eng.preview(store.track.id, p);
      };
      switch (e.key) {
        case " ": done(); return void eng.toggle();
        case "Enter": done(); return eng.seek(0);
        case "Home": done(); return eng.seek(0);
        case "End": done(); return eng.seek(totalTicks(store.project));
        case "Delete":
        case "Backspace": done(); return A.deleteSelected(store);
        case "ArrowLeft": return arrow(-(e.shiftKey ? bar : g), 0);
        case "ArrowRight": return arrow(e.shiftKey ? bar : g, 0);
        case "ArrowUp": return arrow(0, store.track.kind === "drums" ? -1 : e.shiftKey ? -12 : -1);
        case "ArrowDown": return arrow(0, store.track.kind === "drums" ? 1 : e.shiftKey ? 12 : 1);
        case "[": done(); return A.resize(store, -g);
        case "]": done(); return A.resize(store, g);
        case "-": done(); return A.velocity(store, -10);
        case "=":
        case "+": done(); return A.velocity(store, 10);
        case "?": done(); return setHelpOpen(true);
      }
      const toggle = (f: () => void) => (done(), f(), store.emit("project"));
      switch (k) {
        case "b": return toggle(() => (store.tool = "draw"));
        case "v": return toggle(() => (store.tool = "select"));
        case "e": return toggle(() => (store.tool = "erase"));
        case "y": return toggle(() => (store.tool = "hand"));
        case "q": done(); return A.quantize(store);
        case "m": return toggle(() => (store.metronome = !store.metronome));
        case "l": return toggle(() => (store.loop = !store.loop));
        case "f": return toggle(() => (store.follow = !store.follow));
        case "n": return toggle(() => (store.snap = !store.snap));
        case "k": return toggle(() => (store.lock = !store.lock));
        case "p": done(); return showActions.current.enter();
        case "h": done(); return store.setTrack(store.track.id, { hidden: store.track.hidden ? undefined : true }, "mixer");
        case "g": done(); return A.toggleGlide(store);
        case "c": {
          const kind = store.track.kind;
          if (kind === "drums" || kind === "audio") return;
          done();
          setDockTab("chords");
          setDockOpen(true);
          requestAnimationFrame(() => document.getElementById("cp-chord-input")?.focus());
          return;
        }
        case ",":
        case ".": {
          const order = [1, 2, 4, 8].filter((d) => GRIDS.some((x) => x.div === d));
          const i = Math.max(0, order.indexOf(store.gridDiv));
          return toggle(() => (store.gridDiv = order[clamp(i + (k === "," ? 1 : -1), 0, order.length - 1)]));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  const p = store.project;
  const active = store.track;
  const eng = () => engineRef.current;
  const upd = (kind: "mixer" | "preset" | "project", f: () => void) => {
    f();
    store.emit(kind);
  };
  const fail = (e: unknown) => store.toast(e instanceof Error ? e.message : "Something went wrong.");

  /** Opening replaces the project, so ask first when it has changes that were never saved to a file. */
  const okToReplace = (what: string) =>
    !store.isDirty() || window.confirm(`This project has changes that aren't saved to a file.\n\n${what} will replace it. Continue?\n\n(Cancel, then use Save to keep it.)`);

  const handleFiles = async (files: File[]) => {
    for (const f of files) {
      try {
        if (SCORE_EXT.test(f.name)) {
          if (okToReplace(`Opening "${f.name}"`)) await openScore(store, f);
        } else if (ZIP_EXT.test(f.name)) {
          if (okToReplace(`Opening "${f.name}"`)) await openProjectZip(store, f);
        }
        else if (AUDIO_EXT.test(f.name) || f.type.startsWith("audio/")) await addAudioTrack(store, f);
        else store.toast(`Don't know how to open ${f.name}`);
      } catch (e) {
        fail(e instanceof Error && !/Unable to decode/i.test(e.message) ? e : new Error(`Couldn't read ${f.name}.`));
      }
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    void handleFiles([...e.dataTransfer.files]);
  };

  const removeTrack = (t: Track) => {
    if (store.project.tracks.length <= 1) return void store.toast("A project needs at least one track.");
    if (!window.confirm(`Remove "${t.name}"? This can't be undone.`)) return;
    audioData.delete(t.id);
    store.removeTrack(t.id);
  };

  const trackRow = (t: Track, i: number) => {
    const isAudio = t.kind === "audio";
    const linked = !isAudio || audioData.has(t.id);
    return (
      <div key={t.id} className={`cp-track${t.id === store.activeTrack ? " active" : ""}${t.mute ? " muted" : ""}`} style={{ ["--c" as string]: t.color }}>
        <div className="cp-track-head">
          <span className="cp-num mono">{i + 1}</span>
          {renaming === t.id ? (
            <input
              type="text"
              className="cp-rename"
              autoFocus
              defaultValue={t.name}
              aria-label="Track name"
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                store.renameTrack(t.id, e.target.value);
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                  e.currentTarget.value = t.name;
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <button className="cp-name" onClick={() => store.setActive(t.id)} onDoubleClick={() => setRenaming(t.id)} title={`Select (${i + 1}) · double-click to rename`}>
              <span className="cp-kind"><Icon name={t.audio?.stem ? STEM_ICON[t.audio.stem] : t.kind} size={17} /></span>
              <span className="cp-name-text">{t.name}</span>
              {store.loading.has(t.id) && <span className="cp-load" role="status" aria-label="Loading sounds" title="Loading sounds…" />}
            </button>
          )}
          <button
            className={`cp-mini cp-eye${t.hidden ? " off" : ""}`}
            onClick={(e) => (e.altKey ? store.soloView(t.id) : store.setTrack(t.id, { hidden: t.hidden ? undefined : true }, "mixer"))}
            title="Show / hide on the roll (H). Alt-click: show only this track. The sound is not affected."
            aria-label={`${t.hidden ? "Show" : "Hide"} ${t.name} on the roll`}
            aria-pressed={!t.hidden}
          >
            <Icon name={t.hidden ? "eyeOff" : "eye"} size={14} />
          </button>
          <button className={`cp-mini${t.mute ? " on" : ""}`} onClick={() => upd("mixer", () => (t.mute = !t.mute))} title="Mute (Shift+number)" aria-pressed={t.mute}>M</button>
          <button className={`cp-mini solo${t.solo ? " on" : ""}`} onClick={() => upd("mixer", () => (t.solo = !t.solo))} title="Solo (Alt+number)" aria-pressed={t.solo}>S</button>
        </div>
        {isAudio ? (
          linked ? (
            <div className="cp-sub" title={t.audio?.file}>♪ {t.audio?.file} · {t.audio?.bpm} BPM</div>
          ) : (
            <button className="primary" onClick={() => { relinkFor.current = t; relinkIn.current?.click(); }}>
              Relink “{t.audio?.file}”
            </button>
          )
        ) : (
          <select
            value={t.preset}
            aria-label={`${t.name} sound`}
            onChange={(e) => {
              upd("preset", () => (t.preset = e.target.value));
              e.target.blur();
            }}
          >
            {PRESETS[t.kind].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        )}
        {!isAudio && t.id === store.activeTrack && (
          <div className="cp-fxrow">
            <label>
              <span>FX</span>
              <select value={t.fx ?? "None"} aria-label={`${t.name} effect`} onChange={(e) => { store.setTrack(t.id, { fx: e.target.value }); e.target.blur(); }}>
                {FX_PRESETS.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            {t.kind !== "drums" && (
              <label title="Sidechain: this track dips on every kick">
                <span>Duck</span>
                <select value={t.duck ?? 0} aria-label={`${t.name} sidechain duck`} onChange={(e) => { store.setTrack(t.id, { duck: Number(e.target.value) }, "mixer"); e.target.blur(); }}>
                  <option value={0}>Off</option>
                  <option value={0.35}>Light</option>
                  <option value={0.6}>Medium</option>
                  <option value={0.85}>Heavy</option>
                </select>
              </label>
            )}
            <button className="cp-mini cp-del" onClick={() => removeTrack(t)} aria-label={`Remove ${t.name}`} title="Remove this track"><Icon name="close" size={12} /></button>
          </div>
        )}
        {isAudio && t.id === store.activeTrack && (
          <div className="cp-fxrow">
            <button className="cp-mini cp-del" onClick={() => removeTrack(t)} aria-label={`Remove ${t.name}`} title="Remove this track"><Icon name="close" size={12} /></button>
          </div>
        )}
        <div className="cp-sliders">
          <label>
            <span>Vol</span>
            <input type="range" min={-40} max={6} step={0.5} value={t.vol} onChange={(e) => upd("mixer", () => (t.vol = Number(e.target.value)))} aria-label={`${t.name} volume`} />
          </label>
          <label>
            <span>Pan</span>
            <input type="range" min={-1} max={1} step={0.05} value={t.pan} onChange={(e) => upd("mixer", () => (t.pan = Number(e.target.value)))} onDoubleClick={() => upd("mixer", () => (t.pan = 0))} aria-label={`${t.name} pan`} />
          </label>
        </div>
      </div>
    );
  };

  const isAudio = active.kind === "audio";
  const tabs: [string, string][] =
    isAudio ? [["song", "Song"], ["eq", "EQ"]] : active.kind === "drums" ? [["vel", "Velocity"], ["drums", "Drums"]] : [["vel", "Velocity"], ["chords", "Chords"]];
  const tab = tabs.some(([id]) => id === dockTab) ? dockTab : tabs[0][0];
  const toggleBtn = (label: string, key: "snap" | "metronome" | "loop" | "follow" | "lock", title: string, icon: string) => (
    <button className={store[key] ? "on" : ""} onClick={() => store.toggle(key)} title={title} aria-label={label} aria-pressed={store[key]}>
      <Icon name={icon} />
      <span className="cp-lbl">{label}</span>
    </button>
  );

  return (
    <div className="cp" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="cp-app">
        <Link className="back-link" href="/">← Fifth Guitar</Link>
        <input type="text" className="cp-title" value={p.name} aria-label="Project name" onChange={(e) => upd("project", () => (p.name = e.target.value))} onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur(); }} />
        <span className="cp-spacer" />
        <button className="cp-sq" disabled={!store.canUndo} onClick={() => store.undo()} aria-label="Undo" title="Undo (Ctrl+Z)"><Icon name="undo" /></button>
        <button className="cp-sq" disabled={!store.canRedo} onClick={() => store.redo()} aria-label="Redo" title="Redo (Ctrl+Y)"><Icon name="redo" /></button>
        <span className="cp-div" />
        <button onClick={() => audioIn.current?.click()} title="Import a song (mp3, wav, ogg, m4a, flac), or drop a file on the page"><Icon name="import" />Import song</button>
        <button className={ytOpen ? "on" : ""} onClick={() => setYtOpen(!ytOpen)} aria-pressed={ytOpen} title="YouTube reference video"><Icon name="youtube" />YouTube</button>
        <button className="cp-showoff" onClick={enterShow} title="Show-off view: a full-screen player to film (P)"><Icon name="present" />Show off</button>
        <span className="cp-div" />
        <MenuButton
          label="Open"
          icon="open"
          title="Open replaces the project (you are warned first if there are unsaved changes). To add a tab as extra tracks, use Add track."
          items={[
            { label: "File… (MusicXML, Guitar Pro, project .zip)", icon: "open", onClick: () => scoreIn.current?.click() },
            {
              label: "Project folder…",
              icon: "open",
              disabled: !canUseFolders(),
              title: canUseFolders() ? "Open a folder saved with Save (notes, songs and stems)" : "This browser can't open folders; open the project's .zip instead",
              onClick: () => {
                if (okToReplace("Opening a project folder")) openProjectFolder(store).catch(fail);
              },
            },
          ]}
        />
        <button onClick={() => void saveProject(store).catch(fail)} title="Save (Ctrl+S). A project with songs or stems saves as a folder; otherwise a MusicXML file."><Icon name="save" />Save</button>
        <MenuButton
          label="Export"
          icon="download"
          items={[
            { label: "MusicXML file only", icon: "save", onClick: () => downloadScore(store), title: "Just the notes and settings, no audio" },
            { label: "MIDI file (.mid)", icon: "download", onClick: () => downloadMidi(store) },
            { label: "Project folder / zip… (Save as)", icon: "open", divider: true, onClick: () => void saveProjectFolder(store, true).catch(fail), title: "Notes, the original song and the stems, in a folder you pick" },
          ]}
        />
        <button onClick={() => { if (okToReplace("A new project")) newProject(store); }} title="Start a new project"><Icon name="new" />New</button>
        <button className="help-btn" onClick={() => setHelpOpen(true)} aria-label="Shortcuts" title="Shortcuts (?)"><Icon name="help" size={18} /></button>
        <input ref={audioIn} type="file" accept="audio/*,.flac,.m4a,.opus" hidden multiple onChange={(e) => { void handleFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input ref={scoreIn} type="file" accept=".musicxml,.xml,.mxl,.gp,.gpx,.gp3,.gp4,.gp5,.gp7,.zip" hidden onChange={(e) => { void handleFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input
          ref={tabAddIn}
          type="file"
          accept=".gp,.gpx,.gp3,.gp4,.gp5,.gp7"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) importTab(store, f, "add").catch((err) => fail(err));
          }}
        />
        <input
          ref={relinkIn}
          type="file"
          accept="audio/*,.flac,.m4a,.opus"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            const t = relinkFor.current;
            e.target.value = "";
            if (f && t) relinkAudio(store, t, f).catch(() => fail(new Error(`Couldn't read ${f.name}.`)));
          }}
        />
      </header>

      <div className="cp-bar" role="toolbar" aria-label="Transport and editing">
        <div className="cp-group">
          <button className="primary cp-play" onClick={() => void eng()?.toggle()} aria-label={store.playing ? "Pause" : "Play"} title="Play / pause (Space)"><Icon name={store.playing ? "pause" : "play"} size={18} /></button>
          <button className="cp-sq" onClick={() => { eng()?.stop(0); }} aria-label="Stop and rewind" title="Stop and rewind"><Icon name="stop" size={14} /></button>
          <span className="cp-pos mono" title="Bar.beat" ref={posRef}>1.1</span>
        </div>
        <div className="cp-group">
          <label className="cp-field"><span>BPM</span>
            <NumField label="Tempo" className="w64" value={p.tempo} min={30} max={300} step={0.1} onCommit={(v) => store.setTempo(v)} />
          </label>
          <label className="cp-field"><span>Time</span>
            <NumField label="Beats per bar" className="w44" value={p.beatsPerBar} min={1} max={16} onCommit={(v) => upd("project", () => (p.beatsPerBar = Math.round(v)))} />
            <span className="cp-slash">/</span>
            <select aria-label="Beat unit" value={p.beatUnit} onChange={(e) => upd("project", () => (p.beatUnit = Number(e.target.value) as 4 | 8))}>
              <option value={4}>4</option>
              <option value={8}>8</option>
            </select>
          </label>
          <label className="cp-field"><span>Bars</span>
            <NumField label="Bars" className="w52" value={p.bars} min={1} max={256} onCommit={(v) => upd("project", () => (p.bars = Math.round(v)))} />
          </label>
        </div>
        <div className="cp-group">
          <div className="cp-seg" role="group" aria-label="Tool">
            {(["draw", "select", "erase", "hand"] as const).map((t) => (
              <button key={t} className={store.tool === t ? "on" : ""} aria-pressed={store.tool === t} onClick={() => upd("project", () => (store.tool = t))} aria-label={t === "hand" ? "Pan" : undefined} title={t === "hand" ? "Pan (Y): drag to scroll the roll" : `${t[0].toUpperCase() + t.slice(1)} (${t === "draw" ? "B" : t === "select" ? "V" : "E"})`}>
                <Icon name={t} />
                {t === "draw" ? "Draw" : t === "select" ? "Select" : t === "erase" ? "Erase" : null}
              </button>
            ))}
          </div>
          <label className="cp-field"><span>Grid</span>
            <select aria-label="Grid" value={store.gridDiv} onChange={(e) => upd("project", () => (store.gridDiv = Number(e.target.value)))}>
              {GRIDS.map((g) => (
                <option key={g.label} value={g.div}>{g.label}</option>
              ))}
            </select>
          </label>
          {toggleBtn("Snap", "snap", "Snap to grid (N)", "snap")}
        </div>
        <div className="cp-group">
          <label className="cp-field"><span>Key</span>
            <select aria-label="Key" value={p.key} onChange={(e) => store.setKey(Number(e.target.value))}>
              {KEY_NAMES.map((n, i) => (
                <option key={n} value={i}>{n}</option>
              ))}
            </select>
            <select aria-label="Scale" value={p.scale} onChange={(e) => store.setScale(e.target.value)}>
              {Object.keys(SCALES).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          {toggleBtn("Lock", "lock", "Scale lock (K): drawn and moved notes snap to the scale", "lock")}
        </div>
        <div className="cp-group">
          {toggleBtn("Click", "metronome", "Metronome (M)", "click")}
          {toggleBtn("Loop", "loop", "Loop (L)", "loop")}
          {toggleBtn("Follow", "follow", "Follow playhead (F)", "follow")}
        </div>
      </div>

      <div className="cp-body">
        <aside className="cp-tracks" aria-label="Tracks">
          <div className="cp-side-head">Tracks</div>
          {p.tracks.map(trackRow)}
          <div className="cp-addwrap" ref={addRef}>
            {addOpen && (
              <div className="cp-menu" role="menu" aria-label="Add a track">
                {ADD_KINDS.map(([k, label]) => (
                  <button key={k} role="menuitem" onClick={() => { store.addTrack(k); setAddOpen(false); }}>
                    <Icon name={k} size={16} />
                    {label} track
                  </button>
                ))}
                <hr />
                <button role="menuitem" onClick={() => { audioIn.current?.click(); setAddOpen(false); }}>
                  <Icon name="import" size={16} />
                  Song (audio file)…
                </button>
                <button role="menuitem" onClick={() => { tabAddIn.current?.click(); setAddOpen(false); }}>
                  <Icon name="open" size={16} />
                  Guitar Pro tab…
                </button>
              </div>
            )}
            <button className="cp-add" onClick={() => setAddOpen(!addOpen)} aria-haspopup="menu" aria-expanded={addOpen}>
              <Icon name="plus" size={14} />
              Add track
            </button>
          </div>
        </aside>
        <div className="cp-main">
          {ytOpen && <YouTubeStrip store={store} engineRef={engineRef} />}
          <RollCanvas store={store} engineRef={engineRef} />
          <div className="cp-tabs" role="tablist">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id && dockOpen}
                onClick={() => {
                  setDockTab(id);
                  setDockOpen(true);
                }}
              >
                {label}
              </button>
            ))}
            <span className="cp-spacer" />
            <button className="cp-collapse" onClick={() => setDockOpen(!dockOpen)} aria-label={dockOpen ? "Collapse panel" : "Expand panel"} aria-expanded={dockOpen}><Icon name={dockOpen ? "chevDown" : "chevUp"} size={14} /></button>
          </div>
          {dockOpen && tab === "vel" && <VelocityLane store={store} />}
          {dockOpen && tab === "chords" && <ChordPanel store={store} engineRef={engineRef} />}
          {dockOpen && tab === "drums" && <DrumPanel store={store} engineRef={engineRef} />}
          {dockOpen && tab === "song" && <SongPanel store={store} engineRef={engineRef} />}
          {dockOpen && tab === "eq" && <EqPanel store={store} engineRef={engineRef} />}
        </div>
      </div>

      <footer className="cp-status">
        {store.job ? (
          <div className="cp-job" role="status" aria-live="polite">
            <span className="cp-job-title">{store.job.title}</span>
            <div className={`cp-prog-bar${store.job.pct === undefined ? " indeterminate" : ""}`}>
              <div style={store.job.pct === undefined ? undefined : { width: `${Math.max(2, Math.round(store.job.pct * 100))}%` }} />
            </div>
            <span className="cp-job-text">
              {store.job.text}
              {store.job.pct !== undefined ? ` ${Math.round(store.job.pct * 100)}%` : ""}
              {store.job.etaSec === undefined ? "" : store.job.etaSec < 90 ? ` · about ${Math.max(1, Math.round(store.job.etaSec))} s left` : ` · about ${Math.round(store.job.etaSec / 60)} min left`}
            </span>
            <button onClick={() => { store.setActive(store.job!.trackId); setDockTab("song"); setDockOpen(true); }} title="Go to the song being processed">Show</button>
            <button onClick={() => store.job?.cancel()}>Cancel</button>
          </div>
        ) : (
          <span className="cp-status-idle">{store.playing ? "Playing" : "Ready"}</span>
        )}
        <span className="cp-spacer" />
        <span className="cp-notice" role="status">{store.notice}</span>
      </footer>

      {/* portalled to <body> so none of the Composer's compact control styles leak into the player */}
      {show && createPortal(<Showcase store={store} engineRef={engineRef} onExit={exitShow} />, document.body)}

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} title="Composer shortcuts">
        <table className="cp-keys">
          <tbody>
            {SHORTCUTS.map(([k, d]) => (
              <tr key={k}>
                <td><kbd>{k}</kbd></td>
                <td>{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </HelpModal>
    </div>
  );
}
