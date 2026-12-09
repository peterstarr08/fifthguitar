"use client";

import LookSettings from "../LookSettings";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import HelpModal from "../HelpModal";
import Icon from "./Icon";
import * as A from "./actions";
import { audioData } from "./audio";
import { Engine } from "./engine";
import RigPanel, { type RigSel } from "./RigPanel";
import { chainOf } from "./fxchain";
import ItemPanel from "./ItemPanel";
import { PRESETS } from "./instruments";
import { TRACK_COLORS, GRIDS, NOTE_LENGTHS, PPQ, barTicks, gridTicks, lengthLabel, totalTicks, type Source, type Track, type TrackKind } from "./model";
import RollCanvas from "./RollCanvas";
import Arrange from "./Arrange";
import Mixer from "./Mixer";
import { KEY_NAMES, SCALES } from "./scales";
import MenuButton from "./MenuButton";
import { canUseFolders, openProjectFolder, openProjectZip, saveProject, saveProjectFolder } from "./projectFolder";
import { addAudioTrack, bounceWav, downloadMidi, downloadScore, importTab, newProject, openScore, relinkAudio, restoreSession, startAutosave } from "./session";
import { kindIcon } from "./track";
import { Store } from "./store";
import NumField from "./NumField";
import Showcase from "./Showcase";
import VideoDialog from "./VideoDialog";
import SongPanel from "./SongPanel";
import DrumPanel from "./DrumPanel";
import BendLane from "./BendLane";
import TabView from "./TabView";
import VelocityLane from "./VelocityLane";
import YouTubeStrip from "./YouTubeStrip";

import { DRUM_KEYS, KEYS_MAP } from "./keys";
import ContextMenu, { type MenuItem } from "./ContextMenu";
import KeysHud from "./KeysHud";
import "./composer.css";

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"],
  ["Enter · Home · End", "Playhead to start · start · end"],
  ["B · V · E", "Draw · select · erase tool (right-click also erases)"],
  ["Y · middle-drag", "Pan tool: drag to scroll the roll. On a touch screen: two fingers pan, pinch zooms"],
  ["Click / drag (draw)", "Add a note; drag sideways to set its length"],
  ["Drag note / its right edge", "Move / resize (hold Alt to bypass snap)"],
  ["Shift+click · drag empty (select)", "Add to selection · marquee select"],
  ["← → ↑ ↓", "Move the selected notes by one grid step / semitone (Shift: a bar / an octave; Alt+← →: fine, a quarter of the grid)"],
  ["Ctrl+← →", "Select the previous / next note (from the playhead when nothing is selected); Shift adds to the selection"],
  ["Ctrl+↑ ↓", "Select the note above / below in the same chord (Shift adds)"],
  ["[ ]", "Shorten / lengthen the selected notes by one grid step (Shift: fine steps; Alt: move the start, the end stays)"],
  ["− =", "Velocity down / up (10)"],
  ["Drag in the velocity strip", "Set a note's velocity; drag sideways to paint across notes"],
  ["Ctrl+A / C / X / V", "Select all · copy · cut · paste at playhead"],
  ["Ctrl+D", "Duplicate selection after itself (rounded to whole bars)"],
  ["Q", "Quantize selection (or whole track) to the grid"],
  ["Drag the ruler (arrangement or roll)", "Select a time range (snaps to the grid, Alt = free). Drag one of its edges to resize it; a plain click on the ruler still moves the playhead; Shift+click clears the selection"],
  ["Shift+L · Loop sel button", "Loop over the selected time range: playback cycles inside it (the Loop button still loops the whole project). The selection is also what video export preselects"],
  ["Shift+I", "Open the rig at its Source block: the instrument, its samples / pick attack, or the synth's oscillators, filter and envelopes"],
  ["Hold Alt / Shift while dragging", "Free movement: bypasses snap for as long as the key is held (press it after the drag has started; for audio clips Alt held at the start still means 'move the whole song'). Works for notes, clips, items, fades and the playhead"],
  ["Drag a track's grip (left of its number)", "Reorder tracks: drag up or down, the amber line shows where it lands"],
  ["Right-click a track, clip or item", "Context menu: split / chop (every bar, beat or grid step), chop and spread the pieces over 2-4 new tracks, move or copy clips to a new track (or another track with the same song), duplicate / delete, and for the track: rename, duplicate track, mute / solo / hide, move up / down, piano roll, rig, remove"],
  ["Ctrl+drag on empty lane space", "Draw a new MIDI item (Ctrl+click = one bar). Ctrl+drag an item copies it. F2 / right-click > Item properties opens its properties: name, start, length, loop source, auto length, gain, fades"],
  ["Alt+drag an audio clip", "Slip edit: the clip stays put and the audio inside it slides. After a split both halves still hold the whole file, so each can be slipped, or trimmed outward, on its own. (Alt+drag on empty lane space still moves every clip of the track.)"],
  ["Resize an item", "Drag its right edge: shorter parks the notes (a … marks the item; stretch it to get them back), longer repeats the content (loop source). Hold Ctrl while dragging to extend the item with empty room instead of repeating. Resizing turns Auto length off"],
  ["Piano roll: select, copy, paste (FL Studio style)", "Ctrl+drag on empty space = marquee select (any tool), Shift+click toggles, Ctrl+A all, Ctrl+drag a note = copy it, Ctrl+C / X / V paste at the playhead, Ctrl+B (or D) clones the selection after itself, Delete removes"],
  ["Shift+K", "Keyboard player: hold keys to play (several = a chord, the readout names it), the roll lights the keys. Z S X D C V G B H N J M , L . ; / lower row (C to E), Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P upper row an octave higher; ← → shift the octave. On a drum track: A kick, S snare, D clap, F hat, G open hat, H tom, J rim, K crash (Q W E R T Y U I above and Z X C V B N M , below repeat them: alternate hands for drills)"],
  ["Shift+F", "Open / close the rig of the selected track: Source → effects in order → Output. Tap a block to edit it with dials, tap its light to bypass, drag it to move it in the chain, + adds a device after the selected block"],
  ["Dials", "Drag up / down (Shift = fine), mouse wheel, or arrow keys when focused; double-click resets"],
  ["Shift+M", "Open / close the mixer (each track's rig at a glance, pan, level, mute / solo, master)"],
  ["Shift+E", "Open / close the editor (piano roll + lanes), which fills the whole arrangement area; double-click a track item opens it too; Esc closes"],
  ["Arrangement", "Wheel scrolls tracks, Shift+wheel scrolls sideways, Ctrl+wheel zooms, Alt+wheel changes lane height"],
  ["Delete", "Delete selection (audio track: selected clips)"],
  ["S", "Audio track: split the clip(s) at the playhead (selected ones, else all under it). MIDI track with the arrangement focused: split the item(s)"],
  ["Items", "MIDI track, in the arrangement: click selects an item, drag moves it with its notes, drag an edge trims, Ctrl-drag copies, Ctrl+D / Delete / Ctrl+A act on items, double-click empty lane space makes one"],
  ["Fades", "Select a clip or item, then drag the white squares at its top corners. Clips that overlap crossfade automatically (equal power); pick another curve in the Song / Items tab"],
  ["Drag clip", "Audio track: move a clip (snaps); drag its edge to trim; Alt-drag moves the whole song; Shift-click multi-selects; Ctrl+D duplicates"],
  ["Ctrl+Z · Ctrl+Y", "Undo · redo"],
  ["Ctrl+S", "Save: a project with songs / stems saves as a folder (or a .zip where the browser can't write folders); otherwise a MusicXML file"],
  ["Draw / resize a note", "FL Studio style: the next note you click in gets the length of the last note you drew or resized (ghost note under the cursor shows it). The grid is separate (toolbar; default 1/16, remembered)"],
  ["T", "Triplets on / off (the note length and, if linked, the grid)"],
  ["Alt+1–9 · Shift+1–9 · Alt+Shift+1–9", "Select · mute · solo track"],
  [", .  ·  N", "Finer / coarser grid · toggle snap"],
  ["M · L · F", "Metronome · loop · follow playhead"],
  ["Ctrl+wheel · Alt+wheel", "Zoom time · zoom rows"],
  ["Z · Fit button", "Fit the notes (or the selection) to the roll's height; the buttons beside it make the rows shorter / taller"],
  ["Click ruler · piano keys", "Move playhead · hear a pitch"],
  ["P", "Show-off view: a full-screen player to film (Space plays, Esc exits)"],
  ["H", "Hide / show the selected track on the roll (it keeps playing). Alt-click an eye: show only that track"],
  ["K", "Scale lock: drawn / moved notes snap to the key's scale"],
  ["G", "Toggle glide: selected notes slide into the next note (one continuous slide on guitar / bass)"],
  ["U / Shift+U", "Bend up: cycle the selected notes through none, ½, 1, 1½, 2, bend + release, pre-bend + release (guitar / bass)"],
  ["W", "Toggle vibrato on the selected notes (guitar / bass)"],
  ["X", "Toggle palm mute on the selected notes (guitar / bass)"],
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
  // the bottom panel that shares the space with the arrangement: the piano-roll editor, the sound (instrument) editor, or the mixer
  type Panel = "editor" | "rig" | "mixer" | "item";
  const [panel, setPanel] = useState<Panel | null>(null);
  const panelRef = useRef<Panel | null>(null);
  useEffect(() => {
    panelRef.current = panel;
  }, [panel]);
  const edOpen = panel === "editor";
  const mixOpen = panel === "mixer";
  const rigOpen = panel === "rig";
  const [rigSel, setRigSel] = useState<RigSel>("source");
  const itemOpen = panel === "item";
  const { setEdOpen, setMixOpen, setRigOpen, setItemOpen } = useMemo(() => {
    const mk = (name: Panel) => (v: boolean | ((x: boolean) => boolean)) => setPanel((cur) => ((typeof v === "function" ? v(cur === name) : v) ? name : cur === name ? null : cur));
    return { setEdOpen: mk("editor"), setMixOpen: mk("mixer"), setRigOpen: mk("rig"), setItemOpen: mk("item") };
  }, []);
  // must be stable: it is an effect dependency of <Arrange>, and an inline arrow re-ran that whole effect on every render
  // (canvas cleared = flicker, lane height / scroll reset, drags dropped)
  const openEditor = useCallback(() => setEdOpen(true), [setEdOpen]);
  const [dockTab, setDockTab] = useState("vel");
  const [show, setShow] = useState(false);
  /** the video export dialog: null = closed, else the playhead tick it was opened at */
  const [video, setVideo] = useState<number | null>(null);
  const videoRef = useRef(false);
  const closeVideo = useCallback(() => setVideo(null), []);
  const openVideo = () => {
    engineRef.current?.stop();
    setVideo(engineRef.current?.tick() ?? 0);
  };
  useEffect(() => {
    videoRef.current = video !== null;
  }, [video]);
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const menuBuilder = useRef<(x: number, y: number, id: number, pre: MenuItem[]) => void>(() => {});
  /** drag-to-reorder of the track list: which track is being dragged and where it would land */
  const [reorder, setReorder] = useState<{ id: number; to: number } | null>(null);
  const startReorder = (e: React.PointerEvent, id: number) => {
    e.stopPropagation();
    e.preventDefault();
    const list = listRef.current;
    if (!list) return;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const rows = [...list.querySelectorAll<HTMLElement>(".cp-track")];
    const slot = (y: number) => {
      let k = 0;
      rows.forEach((r, i) => {
        const b = r.getBoundingClientRect();
        if (y > b.top + b.height / 2) k = i;
      });
      return k;
    };
    const from = rows.findIndex((r) => r.dataset.id === String(id));
    setReorder({ id, to: from });
    const move = (ev: PointerEvent) => setReorder({ id, to: slot(ev.clientY) });
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      store.moveTrack(id, slot(ev.clientY));
      setReorder(null);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const showRef = useRef(false);
  const keysOn = store.keys.on;
  const keysOct = store.keys.oct;
  /** keys currently down in the keyboard player: code -> its note's release function and pitch */
  const heldKeys = useRef(new Map<string, { release: () => void; pitch: number }>());
  const releaseAllKeys = useCallback(() => {
    heldKeys.current.forEach((h, code) => {
      h.release();
      store.holdNote(h.pitch, -1);
      heldKeys.current.delete(code);
    });
  }, [store]);
  // the track list's width, draggable by its right edge (remembered in this browser)
  const [tracksW, setTracksW] = useState(252);
  useEffect(() => {
    const w = Number(localStorage.getItem("fifthguitar-tracks-w"));
    if (w >= 160 && w <= 560) setTracksW(w); // eslint-disable-line react-hooks/set-state-in-effect
  }, []);
  const startSplit = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = tracksW;
    let w = w0;
    const move = (ev: PointerEvent) => {
      w = Math.max(160, Math.min(560, w0 + ev.clientX - x0));
      setTracksW(w);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try {
        localStorage.setItem("fifthguitar-tracks-w", String(Math.round(w)));
      } catch {
        /* private mode */
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const loopBefore = useRef(true);
  const showActions = useRef({ enter: () => {}, exit: () => {} });
  const posRef = useRef<HTMLSpanElement>(null);
  const audioIn = useRef<HTMLInputElement>(null);
  const scoreIn = useRef<HTMLInputElement>(null);
  const tabAddIn = useRef<HTMLInputElement>(null);
  const relinkIn = useRef<HTMLInputElement>(null);
  const relinkFor = useRef<Source | null>(null);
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

  // the track list follows the arrangement's lane height and vertical scroll, so each row sits beside its lane (like Reaper's track panel)
  useEffect(() => {
    const sync = (sy: number, lane: number) => {
      const el = listRef.current;
      if (!el) return;
      el.style.transform = `translateY(${-sy}px)`;
      el.style.setProperty("--lane", `${lane}px`);
      el.dataset.size = lane < 46 ? "s" : lane < 58 ? "m" : "l";
      return el.parentElement?.clientHeight;
    };
    store.setLaneSync(sync);
    sync(0, 64);
    return () => store.setLaneSync(undefined);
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
    engineRef.current?.stop(); // pause where the arrangement's playhead is (it used to rewind to 0)
    void document.documentElement.requestFullscreen?.().catch(() => {});
    setShow(true);
  };
  const exitShow = useCallback(() => {
    store.setLoop(loopBefore.current);
    engineRef.current?.stop();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setShow(false);
  }, [store]);
  useEffect(() => {
    showRef.current = show;
    showActions.current = { enter: enterShow, exit: exitShow };
  });

  // remember the Play-from choice
  useEffect(() => {
    try {
      const v = localStorage.getItem("composer.playFrom");
      if (v === "here" || v === "marker") store.restorePlayFrom(v);
      const g = Number(localStorage.getItem("composer.gridDiv"));
      if (localStorage.getItem("composer.gridDiv") !== null && Number.isFinite(g) && g >= 0) store.restoreGrid(g);
    } catch {
      /* storage blocked */
    }
  }, [store]);

  const toggleKeys = useCallback(() => {
    const on = !store.keys.on;
    if (!on) releaseAllKeys();
    else void engineRef.current?.unlock();
    store.setKeys(on, store.keys.oct);
    store.toast(on ? "Keyboard player on: hold keys to play (chords too), ← → change octave" : "Keyboard player off", 2400);
  }, [store, releaseAllKeys]);

  // release held keyboard-player notes on key up, and when the window loses focus
  useEffect(() => {
    const up = (e: KeyboardEvent) => {
      const h = heldKeys.current.get(e.code);
      if (!h) return;
      h.release();
      store.holdNote(h.pitch, -1);
      heldKeys.current.delete(e.code);
    };
    window.addEventListener("keyup", up);
    window.addEventListener("blur", releaseAllKeys);
    return () => {
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", releaseAllKeys);
      releaseAllKeys();
    };
  }, [store, releaseAllKeys]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input[type=text], input[type=number], textarea")) return;
      if (el.tagName === "SELECT" && e.key !== "Escape") return;
      if (el.matches("input[type=range]") && e.key.startsWith("Arrow")) return; // the slider owns its arrows
      const eng = engineRef.current;
      if (!eng || videoRef.current) return; // the video dialog is modal: no editing or transport behind it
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

      // keyboard player: the computer keyboard plays the selected track, notes sound while the key is held (Shift+K toggles; Left / Right = octave)
      if (store.keys.on && !ctrl && !e.altKey && !e.shiftKey) {
        const t = store.track;
        const pitch = t.kind === "drums" ? DRUM_KEYS[e.code] : KEYS_MAP[e.code] === undefined ? undefined : Math.min(127, 12 * (store.keys.oct + 1) + KEYS_MAP[e.code]);
        if (pitch !== undefined) {
          e.preventDefault();
          if (e.repeat || heldKeys.current.has(e.code)) return;
          if (t.kind === "none") return store.toast("This track has no instrument: pick one in the track list (or the FX panel) to play it", 2600);
          void eng.unlock();
          heldKeys.current.set(e.code, { release: eng.noteOn(t.id, pitch, 100), pitch });
          store.holdNote(pitch, 1);
          return;
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          store.setKeys(true, Math.max(0, Math.min(7, store.keys.oct + (e.key === "ArrowRight" ? 1 : -1))));
          return;
        }
      }
      const bar = barTicks(store.project);
      const g = gridTicks(store.project, store.gridDiv);
      const k = e.key.toLowerCase();
      const done = () => e.preventDefault();

      // arrangement copy / cut / paste: audio clips and MIDI items (with their notes) when the arrangement was the last thing clicked
      if (ctrl && !e.altKey && !e.shiftKey && (k === "c" || k === "x" || k === "v") && (store.arrFocus || store.clipSel.size)) {
        if (k === "v") {
          if (store.arrClipboard) { done(); store.pasteArrangement(eng.tick()); return; }
        } else if (store.clipSel.size || store.itemSel.size) {
          done();
          store.copyArrangement(k === "x");
          return;
        }
      }

      // clips: split / delete / duplicate / select all act on the track's audio clips when some are selected (or the track holds only audio)
      if (store.track.clips?.length && (store.clipSel.size || !store.track.notes.length)) {
        const t = store.track;
        if (!ctrl && !e.altKey && k === "s") { done(); store.splitAt(eng.tick()); return; }
        if (ctrl && k === "d") { done(); return store.duplicateClips(new Set(store.clipSel)); }
        if (ctrl && k === "a") { done(); store.clipSel = new Set(t.clips?.map((c) => c.id)); return store.emit("project"); }
        if (!ctrl && (e.key === "Delete" || e.key === "Backspace")) { done(); return store.deleteClips(new Set(store.clipSel)); }
      }

      // MIDI items: while the arrangement was the last thing clicked, S / Delete / Ctrl+D / Ctrl+A act on items instead of notes
      if (store.arrFocus) {
        const t = store.track;
        if (!ctrl && !e.altKey && k === "s") { done(); store.splitItems(eng.tick()); return; }
        if (store.itemSel.size) {
          if (ctrl && k === "d") { done(); return store.duplicateItems(new Set(store.itemSel)); }
          if (!ctrl && (e.key === "Delete" || e.key === "Backspace")) { done(); return store.deleteItems(new Set(store.itemSel)); }
        }
        if (ctrl && k === "a") { done(); store.itemSel = new Set(store.itemsFor(t).map((i) => i.id)); return store.emit("project"); }
      }

      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (digit && !ctrl) {
        const n = Number(digit[1]);
        if (!e.altKey && !e.shiftKey) return; // plain digits do nothing: note length is remembered from the last note drawn (FL Studio style)
        const t = store.project.tracks[n - 1];
        if (t) {
          done();
          if (e.altKey && e.shiftKey) t.solo = !t.solo;
          else if (e.shiftKey) t.mute = !t.mute;
          else return store.setActive(t.id); // Alt+number
          store.emit("mixer");
        }
        return;
      }
      const reveal = (n: { id: number } | null | undefined) => {
        const note = n && store.track.notes.find((m) => m.id === n.id);
        if (note) store.view.reveal?.(note);
      };
      // Ctrl+arrows: select the previous / next note (Shift adds), or walk up / down through a chord
      if (ctrl && !e.altKey && e.key.startsWith("Arrow")) {
        done();
        const n =
          e.key === "ArrowLeft" || e.key === "ArrowRight"
            ? A.selectStep(store, e.key === "ArrowRight" ? 1 : -1, eng.tick(), e.shiftKey)
            : A.selectVertical(store, e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
        if (n) {
          eng.preview(store.track.id, n.pitch, n.vel);
          reveal(n);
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
          case "b": done(); return A.duplicate(store); // FL Studio's "clone": a copy right after the selection
          case "d": done(); return A.duplicate(store);
          case "s": done(); return void saveProject(store).catch((err) => store.toast(err instanceof Error ? err.message : "Couldn't save."));
        }
        return;
      }
      const fine = Math.max(10, Math.round(g / 4)); // Alt = fine steps (a quarter of the grid), like Alt-dragging off the grid
      const arrow = (dt: number, dr: number) => {
        done();
        if (!store.selection.size) {
          if (panelRef.current === "editor") store.toast("Select notes first: click one, Ctrl+A, or Ctrl+← / → to pick one from the playhead", 2600);
          return;
        }
        const p = A.nudge(store, dt, dr);
        if (p !== null && dr) eng.preview(store.track.id, p);
        reveal(store.track.notes.find((n) => store.selection.has(n.id)));
      };
      switch (e.key) {
        case " ": done(); return void eng.toggle();
        case "Enter": done(); return eng.seek(0);
        case "Home": done(); return eng.seek(0);
        case "End": done(); return eng.seek(totalTicks(store.project));
        case "Delete":
        case "Backspace": done(); return A.deleteSelected(store);
        case "E": done(); return setEdOpen((v) => !v);
        case "M": done(); return setMixOpen((v) => !v);
        case "I": done(); setRigSel("source"); return setRigOpen(true);
        case "F": done(); return setRigOpen((v) => !v);
        case "F2": done(); return setItemOpen((v) => !v);
        case "K": done(); return toggleKeys();
        case "L": done(); return store.toggleLoopSel();
        case "Escape": {
          // DAW behaviour: with the piano roll open, the first Esc drops the selection (notes, items, clips), the next one closes the roll
          if (panelRef.current === "editor" && (store.selection.size || store.itemSel.size || store.clipSel.size)) {
            store.selection = new Set();
            store.itemSel = new Set();
            store.clipSel = new Set();
            store.arrFocus = false;
            store.emit("project");
            return;
          }
          return setPanel(null);
        }
        case "ArrowLeft": return arrow(-(e.altKey ? fine : e.shiftKey ? bar : g), 0);
        case "ArrowRight": return arrow(e.altKey ? fine : e.shiftKey ? bar : g, 0);
        case "ArrowUp": return arrow(0, store.track.kind === "drums" ? -1 : e.shiftKey ? -12 : -1);
        case "ArrowDown": return arrow(0, store.track.kind === "drums" ? 1 : e.shiftKey ? 12 : 1);
        case "[": done(); return e.altKey ? A.moveStart(store, -g) : A.resize(store, -g);
        case "]": done(); return e.altKey ? A.moveStart(store, g) : A.resize(store, g);
        case "{": done(); return A.resize(store, -fine); // Shift+[ / ]: fine
        case "}": done(); return A.resize(store, fine);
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
        case "z": done(); return store.view.rows?.fit();
        case "m": return toggle(() => (store.metronome = !store.metronome));
        case "l": return toggle(() => (store.loop = !store.loop));
        case "f": return toggle(() => (store.follow = !store.follow));
        case "n": return toggle(() => (store.snap = !store.snap));
        case "k": return toggle(() => (store.lock = !store.lock));
        case "t": {
          done();
          store.setNote(undefined, !store.triplet);
          store.toast(`Note length: ${lengthLabel(store.noteDiv, store.triplet)}`, 1600);
          return;
        }
        case "p": done(); return showActions.current.enter();
        case "h": done(); return store.setTrack(store.track.id, { hidden: store.track.hidden ? undefined : true }, "mixer");
        case "g": done(); return A.toggleGlide(store);
        case "u": done(); return A.cycleBend(store, e.shiftKey ? -1 : 1);
        case "w": done(); return A.toggleVibrato(store);
        case "x": done(); return A.togglePalmMute(store);
        case ",":
        case ".": {
          const order = [1, 2, 4, 8].filter((d) => GRIDS.some((x) => x.div === d));
          const i = Math.max(0, order.indexOf(store.gridDiv));
          return toggle(() => store.setGrid(order[clamp(i + (k === "," ? 1 : -1), 0, order.length - 1)]));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, setEdOpen, setMixOpen, setRigOpen, setItemOpen, toggleKeys, releaseAllKeys]);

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
    if (videoRef.current) return e.preventDefault(); // don't swap the project under an export
    e.preventDefault();
    void handleFiles([...e.dataTransfer.files]);
  };

  const removeTrack = (t: Track) => {
    if (!window.confirm(`Remove "${t.name}"? This can't be undone.`)) return;
    store.removeTrack(t.id);
  };

  /** The right-click menu of a track: `pre` is whatever is specific to what was clicked (clip / item actions), then the track's own. */
  const openTrackMenu = (x: number, y: number, id: number, pre: MenuItem[]) => {
    const tracks = store.project.tracks;
    const i = tracks.findIndex((t) => t.id === id);
    const t = tracks[i];
    if (!t) return;
    const hasPre = pre.length > 0;
    const items: MenuItem[] = [
      ...pre,
      ...(hasPre ? [{ sep: true }] : []),
      { label: "Rename", onClick: () => setRenaming(t.id) },
      { label: "Colour", sub: TRACK_COLORS.map(([label, hex]) => ({ label, swatch: hex, on: t.color === hex, onClick: () => store.setTrack(t.id, { color: hex }, "mixer") })) },
      { label: "Duplicate track", hint: t.clips?.length ? "shares the audio" : undefined, onClick: () => store.duplicateTrack(t.id) },
      { sep: true },
      { label: "Mute", on: t.mute, onClick: () => upd("mixer", () => (t.mute = !t.mute)) },
      { label: "Solo", on: t.solo, onClick: () => upd("mixer", () => (t.solo = !t.solo)) },
      { label: "Hide on the roll", on: !!t.hidden, onClick: () => store.setTrack(t.id, { hidden: t.hidden ? undefined : true }, "mixer") },
      { sep: true },
      { label: "Move up", disabled: i === 0, onClick: () => store.moveTrack(t.id, i - 1) },
      { label: "Move down", disabled: i === tracks.length - 1, onClick: () => store.moveTrack(t.id, i + 1) },
      { sep: true },
      { label: "Open piano roll", hint: "Shift+E", onClick: () => { store.setActive(t.id); setEdOpen(true); } },
      { label: "Rig (sound + effects)", hint: "Shift+F", onClick: () => { store.setActive(t.id); setRigOpen(true); } },
      { sep: true },
      { label: "Remove track…", danger: true, onClick: () => removeTrack(t) },
    ];
    setMenu({ x, y, items });
  };
  useEffect(() => {
    menuBuilder.current = openTrackMenu;
  });
  useEffect(() => {
    store.setPanelOpeners({ item: () => setItemOpen(true), roll: () => setEdOpen(true) });
    return () => store.setPanelOpeners(undefined);
  }, [store, setItemOpen, setEdOpen]);
  useEffect(() => {
    store.setContextMenu((x, y, id, pre) => menuBuilder.current(x, y, id, pre));
    return () => store.setContextMenu(undefined);
  }, [store]);


  /** One track in the list: fixed height (the arrangement's lane height, kept in sync), same layout for every kind. */
  const trackRow = (t: Track, i: number) => {
    const sources = [...new Set((t.clips ?? []).map((c) => c.src))].map((k) => store.project.sources?.[k]).filter((x): x is Source => !!x);
    const lost = sources.find((x) => !audioData.has(x.key)); // a file this track's clips need that isn't loaded
    const src0 = sources[0];
    const fxCount = chainOf(t).filter((d) => d.type !== "eq" && d.on).length;
    const select = () => store.setActive(t.id);
    return (
      <div key={t.id} data-id={t.id} className={`cp-track${t.id === store.activeTrack ? " active" : ""}${t.mute ? " muted" : ""}${reorder?.id === t.id ? " dragging" : ""}${reorder && reorder.id !== t.id && reorder.to === i ? (p.tracks.findIndex((x) => x.id === reorder.id) < i ? " drop-after" : " drop-before") : ""}`} style={{ ["--c" as string]: t.color }} onPointerDown={select} onContextMenu={(e) => { e.preventDefault(); store.setActive(t.id); openTrackMenu(e.clientX, e.clientY, t.id, []); }}>
        <div className="cp-track-head">
          <span className="cp-grip" role="button" aria-label={`Drag to reorder ${t.name}`} title="Drag up or down to reorder tracks" onPointerDown={(e) => startReorder(e, t.id)}><Icon name="grip" size={12} /></span>
          <label className="cp-num mono" title="Track colour">
            {i + 1}
            <input type="color" list="cp-track-colors" value={t.color} aria-label={`Colour of ${t.name}`} onChange={(e) => store.setTrack(t.id, { color: e.target.value }, "mixer")} />
          </label>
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
            <button className="cp-name" onDoubleClick={() => setRenaming(t.id)} title={`Select (Alt+${i + 1}) · double-click to rename`}>
              <span className="cp-kind"><Icon name={src0?.stem ? STEM_ICON[src0.stem] : kindIcon(t)} size={16} /></span>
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
          <button className={`cp-mini${t.mute ? " on" : ""}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => upd("mixer", () => (t.mute = !t.mute))} title="Mute (Shift+number)" aria-pressed={t.mute}>M</button>
          <button className={`cp-mini solo${t.solo ? " on" : ""}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => upd("mixer", () => (t.solo = !t.solo))} title="Solo (Alt+Shift+number)" aria-pressed={t.solo}>S</button>
        </div>
        <div className="cp-track-sub">
          {lost ? (
            <button className="primary" onClick={() => { relinkFor.current = lost; relinkIn.current?.click(); }}>
              Relink “{lost.file}”
            </button>
          ) : (
            <select
              value={t.kind === "none" ? "none" : `${t.kind}|${t.preset}`}
              aria-label={`${t.name} instrument`}
              title={src0 ? `Audio: ${src0.file}${src0.stem ? ` (${src0.stem} stem)` : ""}, ${src0.bpm} BPM` : "The instrument this track's MIDI plays through"}
              onChange={(e) => {
                const [kind, preset] = e.target.value.split("|");
                store.setInstrument(t.id, kind as TrackKind, preset ?? "");
                e.target.blur();
              }}
            >
              <option value="none">{src0 && !t.notes.length ? `♪ ${src0.file}` : "No instrument"}</option>
              {(["synth", "guitar", "bass", "drums"] as const).map((k) => (
                <optgroup key={k} label={k === "synth" ? "Synth / keys" : k[0].toUpperCase() + k.slice(1)}>
                  {PRESETS[k].map((n) => (
                    <option key={n} value={`${k}|${n}`}>{n}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
          <button className={`cp-mini cp-tbtn${fxCount ? " on-fx" : ""}`} onClick={() => { store.setActive(t.id); setRigOpen(true); }} title="Rig: the sound source and every effect after it, in order (Shift+F)" aria-label={`${t.name} rig`}>FX{fxCount ? <b>{fxCount}</b> : null}</button>
          <button className="cp-mini cp-tbtn" onClick={() => { store.setActive(t.id); setEdOpen(true); }} title="Open the piano roll for this track (Shift+E)" aria-label={`Open ${t.name} in the editor`}><Icon name="rowsFit" size={14} /></button>
          <button className="cp-mini cp-del" onClick={() => removeTrack(t)} aria-label={`Remove ${t.name}`} title="Remove this track"><Icon name="close" size={12} /></button>
        </div>
      </div>
    );
  };

  const hasClips = !!active.clips?.length;
  const tabs: [string, string][] = (
    active.kind === "none" ? [["vel", "Velocity"], ...(hasClips ? ([["song", "Song"]] as [string, string][]) : [])] : active.kind === "drums" ? [["vel", "Velocity"], ["drums", "Drums"]] : active.kind === "synth" ? [["vel", "Velocity"], ["tab", "Tab"]] : [["vel", "Velocity"], ["bend", "Bend"], ["tab", "Tab"]]);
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
            { label: "Audio mix (.wav)", icon: "download", onClick: () => { const e = engineRef.current; if (e) bounceWav(store, e); }, title: "Renders the mix and saves it as a 16-bit stereo WAV" },
            { label: "Video of the show-off view…", icon: "present", onClick: openVideo, title: "A video file with the sound: vertical for phones, landscape for YouTube, any range of bars or time" },
            { label: "Project folder / zip… (Save as)", icon: "open", divider: true, onClick: () => void saveProjectFolder(store, true).catch(fail), title: "Notes, the original song and the stems, in a folder you pick" },
          ]}
        />
        <button onClick={() => { if (okToReplace("A new project")) newProject(store); }} title="Start a new project"><Icon name="new" />New</button>
        <LookSettings />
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
          <button
            className={`cp-sq${store.playFrom === "marker" ? " on" : ""}`}
            aria-pressed={store.playFrom === "marker"}
            aria-label="Play from the marker"
            title={store.playFrom === "marker" ? "Play starts from the marker (where you last clicked) and Stop returns there. Click to continue from the current position instead." : "Play continues from the current position. Click to start from the marker (where you last clicked) and return there on Stop."}
            onClick={() => {
              const next = store.playFrom === "marker" ? "here" : "marker";
              store.setPlayFrom(next);
              store.toast(next === "marker" ? "Play starts from the marker (last click); Stop returns there" : "Play continues from the current position", 2400);
            }}
          >
            <Icon name="restart" size={14} />
          </button>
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
        {edOpen && (
          <div className="cp-group">
            <div className="cp-seg" role="group" aria-label="Tool">
              {(["draw", "select", "erase", "hand"] as const).map((t) => (
                <button key={t} className={store.tool === t ? "on" : ""} aria-pressed={store.tool === t} onClick={() => upd("project", () => (store.tool = t))} aria-label={t === "hand" ? "Pan" : undefined} title={t === "hand" ? "Pan (Y): drag to scroll the roll" : `${t[0].toUpperCase() + t.slice(1)} (${t === "draw" ? "B" : t === "select" ? "V" : "E"})`}>
                  <Icon name={t} />
                  {t === "hand" ? null : <span className="cp-lbl">{t === "draw" ? "Draw" : t === "select" ? "Select" : "Erase"}</span>}
                </button>
              ))}
            </div>
            {(
              <>
                <label className="cp-field"><span className="cp-cap">Note</span>
                  <select aria-label="Note length" title="Length of the notes you add (keys 1 2 4 8 6 3)" value={store.noteDiv} onChange={(e) => { store.setNote(Number(e.target.value)); e.target.blur(); }}>
                    {NOTE_LENGTHS.map((l) => (
                      <option key={l.div} value={l.div}>{l.label} ({l.key})</option>
                    ))}
                  </select>
                </label>
                <button className={`cp-sq${store.dawMode ? " on" : ""}`} aria-pressed={store.dawMode} aria-label="DAW-style note length" title="DAW-style drawing: click adds a note with the length of the last note you dragged or resized (still snapped to the grid). Off = the Note dropdown sets the length." onClick={() => store.toggle("dawMode")}>↔</button>
                <button className={`cp-sq${store.triplet ? " on" : ""}`} aria-pressed={store.triplet} aria-label="Triplets" title="Triplets (T)" onClick={() => store.setNote(undefined, !store.triplet)}>T</button>
                <button className={`cp-sq${store.linkGrid ? " on" : ""}`} aria-pressed={store.linkGrid} aria-label="Grid follows note length" title="Grid follows note length (so triplets land on a triplet grid)" onClick={() => store.toggle("linkGrid")}><Icon name="link" size={15} /></button>
              </>
            )}
          </div>
        )}
        <div className="cp-group">
          <label className="cp-field"><span className="cp-cap">Grid</span>
            <select aria-label="Grid" title="Snap grid" value={store.gridDiv} onChange={(e) => upd("project", () => store.setGrid(Number(e.target.value)))}>
              {GRIDS.map((g) => (
                <option key={g.label} value={g.div}>{g.label}</option>
              ))}
            </select>
          </label>
          {toggleBtn("Snap", "snap", "Snap to grid (N)", "snap")}
        </div>
        {edOpen && (
          <div className="cp-group">
            <label className="cp-field"><span className="cp-cap">Key</span>
              <select aria-label="Key" title="Key (tonic)" value={p.key} onChange={(e) => store.setKey(Number(e.target.value))}>
                {KEY_NAMES.map((n, i) => (
                  <option key={n} value={i}>{n}</option>
                ))}
              </select>
              <select aria-label="Scale" title="Scale" value={p.scale} onChange={(e) => store.setScale(e.target.value)}>
                {Object.keys(SCALES).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            {toggleBtn("Lock", "lock", "Scale lock (K): drawn and moved notes snap to the scale", "lock")}
          </div>
        )}
        <div className="cp-group">
          {toggleBtn("Click", "metronome", "Metronome (M)", "click")}
          {toggleBtn("Loop", "loop", "Loop (L)", "loop")}
          <button
            className={store.loopSel ? "on" : ""}
            onClick={() => store.toggleLoopSel()}
            disabled={!store.loopRange}
            title={store.loopRange ? "Loop over the selected time range (Shift+L)" : "Loop selection: first drag on the ruler to select a time range"}
            aria-label="Loop selection"
            aria-pressed={store.loopSel}
          >
            <Icon name="loop" />
            <span className="cp-lbl">Loop sel</span>
          </button>
          {store.loopRange && (
            <button onClick={() => store.setLoopRange(null)} title="Clear the time selection (Shift+click the ruler)" aria-label="Clear time selection">
              <Icon name="close" />
              <span className="cp-lbl">Sel</span>
            </button>
          )}
          {toggleBtn("Follow", "follow", "Follow playhead (F)", "follow")}
        </div>
        {edOpen && active.kind !== "drums" && (
          <div className="cp-group" role="group" aria-label="Row zoom">
            <button onClick={() => store.view.rows?.zoom(1 / 1.25)} title="Shorter rows: see more pitches (Alt+wheel)" aria-label="Shorter rows"><Icon name="rowsShorter" /></button>
            <button onClick={() => store.view.rows?.fit()} title="Fit the notes vertically (Z); fits the selection if there is one" aria-label="Fit notes vertically"><Icon name="rowsFit" /><span className="cp-lbl">Fit</span></button>
            <button onClick={() => store.view.rows?.zoom(1.25)} title="Taller rows: see fewer pitches (Alt+wheel)" aria-label="Taller rows"><Icon name="rowsTaller" /></button>
          </div>
        )}
        <span className="cp-spacer" />
        <div className="cp-group" role="group" aria-label="Keyboard player">
          <button className={keysOn ? "on" : ""} aria-pressed={keysOn} onClick={toggleKeys} title="Keyboard player: play the selected track with the computer keyboard, hold a key to sustain, press several for chords (Shift+K)"><Icon name="mixer" size={15} /><span className="cp-lbl">Keys</span></button>
          {keysOn && (
            <>
              <button onClick={() => store.setKeys(true, Math.max(0, keysOct - 1))} aria-label="Octave down" title="Octave down (←)">−</button>
              <span className="cp-hint" title="The lower row starts on this C">C{keysOct}</span>
              <button onClick={() => store.setKeys(true, Math.min(7, keysOct + 1))} aria-label="Octave up" title="Octave up (→)">+</button>
              <KeysHud store={store} />
            </>
          )}
        </div>
        <div className="cp-group cp-views" role="group" aria-label="Panels">
          <button className={edOpen ? "on" : ""} aria-pressed={edOpen} onClick={() => setEdOpen(!edOpen)} title="Piano roll editor for the selected track: notes, velocity, tab, chords (Shift+E, or double-click a track item)"><Icon name="rowsFit" size={15} /><span className="cp-lbl">Piano roll</span></button>
          <button className={rigOpen ? "on" : ""} aria-pressed={rigOpen} onClick={() => setRigOpen(!rigOpen)} title="Rig of the selected track: source (instrument / synth) → effects in order → output, all with dials (Shift+F; Shift+I opens the source)"><Icon name="synth" size={15} /><span className="cp-lbl">Rig</span></button>
          <button className={mixOpen ? "on" : ""} aria-pressed={mixOpen} onClick={() => setMixOpen(!mixOpen)} title="Mixer: levels, pan, mute / solo, master (Shift+M)"><Icon name="mixer" size={15} /><span className="cp-lbl">Mixer</span></button>
        </div>
      </div>

      <div className="cp-body" style={{ "--tracks-w": `${tracksW}px` } as React.CSSProperties}>
        <aside className="cp-tracks" aria-label="Tracks" onWheel={(e) => store.view.scrollLanes?.(e.deltaY)}>
          <div className="cp-side-head">Tracks</div>
          <div className="cp-track-viewport">
            <datalist id="cp-track-colors">
              {TRACK_COLORS.map(([name, hex]) => (
                <option key={hex} value={hex} label={name} />
              ))}
            </datalist>
            <div className="cp-track-list" ref={listRef}>
              {p.tracks.map(trackRow)}
            </div>
          </div>
          <div className="cp-addwrap" ref={addRef}>
            {addOpen && (
              <div className="cp-menu" role="menu" aria-label="Add a track">
                <button role="menuitem" onClick={() => { store.addTrack("none"); setAddOpen(false); }}>
                  <Icon name="plus" size={16} />
                  Empty track
                </button>
                <hr />
                {ADD_KINDS.map(([k, label]) => (
                  <button key={k} role="menuitem" onClick={() => { store.addTrack(k); setAddOpen(false); }}>
                    <Icon name={k} size={16} />
                    {label} track
                  </button>
                ))}
                <hr />
                <button role="menuitem" onClick={() => { audioIn.current?.click(); setAddOpen(false); }}>
                  <Icon name="import" size={16} />
                  Audio file…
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
        <div className="cp-tsplit" role="separator" aria-orientation="vertical" aria-label="Resize the track list" onPointerDown={startSplit} onDoubleClick={() => { setTracksW(252); localStorage.setItem("fifthguitar-tracks-w", "252"); }} title="Drag to resize the track list (double-click resets)"><span /></div>
        <div className="cp-main">
          {ytOpen && <YouTubeStrip store={store} engineRef={engineRef} />}
          <div className="cp-arr-main">
            <div className="cp-arr-slot">
              <Arrange store={store} engineRef={engineRef} onOpen={openEditor} />
              {p.tracks.length === 0 && (
                <div className="cp-empty" role="status">
                  <h3>No tracks yet</h3>
                  <p>A track holds MIDI and audio. Give it an instrument to hear its MIDI; audio plays whatever the instrument.</p>
                  <div className="cp-row">
                    <button className="primary" onClick={() => store.addTrack("none")}>Empty track</button>
                    <button onClick={() => store.addTrack("synth")}>Synth track</button>
                    <button onClick={() => store.addTrack("drums")}>Drums track</button>
                    <button onClick={() => audioIn.current?.click()}>Audio file…</button>
                  </div>
                </div>
              )}
            </div>
            {mixOpen && (
              <div className="cp-editor open cp-bottom" style={{ height: 400 }}>
                <div className="cp-ed-head">
                  <strong>Mixer</strong>
                  <span className="cp-dim">levels, pan, master (effects live in each track&apos;s rig)</span>
                  <span className="cp-spacer" />
                  <button className="cp-collapse" onClick={() => setPanel(null)} aria-label="Close mixer" title="Close mixer (Esc)"><Icon name="chevDown" size={14} /></button>
                </div>
                <Mixer store={store} engineRef={engineRef} onOpenFx={(id) => { store.setActive(id); setRigOpen(true); }} />
              </div>
            )}
            {itemOpen && (
              <div className="cp-editor open cp-bottom" style={{ height: 300 }}>
                <div className="cp-ed-head">
                  <span className="cp-ed-dot" style={{ background: store.track.color }} />
                  <strong>{store.track.name}</strong>
                  <span className="cp-dim">item properties</span>
                  <span className="cp-spacer" />
                  <button className="cp-collapse" onClick={() => setPanel(null)} aria-label="Close item properties" title="Close (Esc)"><Icon name="chevDown" size={14} /></button>
                </div>
                <ItemPanel store={store} engineRef={engineRef} />
              </div>
            )}
            {rigOpen && (
              <div className="cp-editor open cp-bottom" style={{ height: 540 }}>
                <div className="cp-ed-head">
                  <span className="cp-ed-dot" style={{ background: store.track.color }} />
                  <strong>{store.track.name}</strong>
                  <span className="cp-dim">rig: source → effects → output</span>
                  <span className="cp-spacer" />
                  <button className="cp-collapse" onClick={() => setPanel(null)} aria-label="Close rig" title="Close (Esc)"><Icon name="chevDown" size={14} /></button>
                </div>
                <RigPanel store={store} engineRef={engineRef} sel={rigSel} onSel={setRigSel} onOpenDrums={() => { setDockTab("drums"); setDockOpen(true); setEdOpen(true); }} />
              </div>
            )}
            {/* the piano-roll editor is always mounted (hidden when closed) so the roll keeps its zoom / scroll, which the arrangement shares */}
            <div className={`cp-editor cp-full${edOpen ? " open" : ""}`} aria-hidden={!edOpen} onPointerDownCapture={() => store.setArrFocus(false)}>
              <div className="cp-ed-head">
                <span className="cp-ed-dot" style={{ background: store.track.color }} />
                <strong>{store.track.name}</strong>
                <span className="cp-dim">piano roll</span>
                <span className="cp-spacer" />
                <button onClick={() => setPanel(null)} aria-label="Back to the arrangement" title="Back to the arrangement (Esc)"><Icon name="rowsFit" size={14} /> Arrangement</button>
              </div>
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
              {dockOpen && tab === "bend" && <BendLane store={store} />}
              {dockOpen && tab === "tab" && <TabView store={store} engineRef={engineRef} />}
              {dockOpen && tab === "drums" && <DrumPanel store={store} engineRef={engineRef} />}
              {dockOpen && tab === "song" && <SongPanel store={store} engineRef={engineRef} />}
              
            </div>
          </div>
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
            {store.job.kind === "stems" && <button onClick={() => { store.setActive(store.job!.trackId); setDockTab("song"); setDockOpen(true); }} title="Go to the song being processed">Show</button>}
            <button onClick={() => store.job?.cancel()}>Cancel</button>
          </div>
        ) : (
          <span className="cp-status-idle">{store.playing ? "Playing" : "Ready"}</span>
        )}
        <span className="cp-spacer" />
        <span className="cp-notice" role="status">{store.notice}</span>
      </footer>

      {/* portalled to <body> so none of the Composer's compact control styles leak into the player */}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
      {show && createPortal(<Showcase store={store} engineRef={engineRef} onExit={exitShow} onExport={() => { exitShow(); openVideo(); }} />, document.body)}
      {video !== null && <VideoDialog store={store} engineRef={engineRef} head={video} onClose={closeVideo} />}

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
