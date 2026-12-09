"use client";

import { useEffect, useRef } from "react";
import type { AlphaTabApi, model, rendering } from "@coderline/alphatab";
import { FONT_DIR, SOUNDFONT_URL, at } from "./alphatab";
import * as d from "./doc";
import type { Editor } from "./editor";

/*
 * The page of music: alphaTab engraves it and plays it; this component draws the editing cursor, the selection and
 * bar-length warnings over it and turns taps into cursor positions. It follows the editor through its own
 * subscription (not React renders): the score is redrawn only when `docVersion` or a view setting changes.
 */

type BarBounds = rendering.BarBounds;
type MasterBarBounds = rendering.MasterBarBounds;
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const inside = (b: Box, x: number, y: number, pad = 0) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
const distance = (lo: number, len: number, v: number) => (v < lo ? lo - v : v > lo + len ? v - lo - len : 0);
// alphaTab's render worker sends bounds back without `BarBounds.bar`, so it is read off the beats
const barOf = (b: BarBounds): model.Bar | undefined => b.beats[0]?.beat.voice.bar;

export default function ScoreView({ editor }: { editor: Editor }) {
  const scroller = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const alpha = at();
    const scroll = scroller.current!;
    const el = host.current!;
    const over = overlay.current!;

    // phones start a little smaller so a couple of bars fit across
    const baseScale = () => editor.zoom * (scroll.clientWidth < 560 ? 0.85 : 1);

    const settings = new alpha.Settings();
    settings.core.fontDirectory = FONT_DIR;
    settings.core.includeNoteBounds = true;
    settings.core.enableLazyLoading = false;
    settings.display.scale = baseScale();
    settings.player.playerMode = alpha.PlayerMode.EnabledSynthesizer;
    settings.player.soundFont = SOUNDFONT_URL;
    settings.player.scrollElement = scroll;
    settings.player.scrollOffsetY = -24;
    settings.player.enableUserInteraction = false; // taps are handled here, to drive the editing cursor
    const api: AlphaTabApi = new alpha.AlphaTabApi(el, settings);

    let drawnDoc = -1;
    let drawnView = "";
    let drawnTracks = "";
    let cursorKey = "";
    let frame = 0;
    let follow = false; // scroll the cursor into view after the next overlay pass
    let tapped = false;

    // ------------------------------------------------------------ drawing the score

    const trackList = () => (editor.allTracks ? editor.score.tracks : [editor.track]);

    const profile = () => {
      const stringed = trackList().every((t) => t.staves.every((s) => d.staffKind(s) === "strings"));
      if (!stringed) return alpha.StaveProfile.Default;
      if (editor.notation === "tab") return alpha.StaveProfile.Tab;
      return editor.notation === "score" ? alpha.StaveProfile.Score : alpha.StaveProfile.ScoreTab;
    };

    const draw = () => {
      const tracks = trackList().map((t) => editor.score.tracks.indexOf(t));
      const view = `${editor.notation}|${editor.horizontal}|${editor.zoom}|${editor.allTracks}`;
      const trackKey = tracks.join();
      if (editor.docVersion === drawnDoc && view === drawnView && trackKey === drawnTracks) return;
      const sameShape = view === drawnView && trackKey === drawnTracks;
      if (view !== drawnView || trackKey !== drawnTracks) {
        api.settings.display.scale = baseScale();
        api.settings.display.layoutMode = editor.horizontal ? alpha.LayoutMode.Horizontal : alpha.LayoutMode.Page;
        api.settings.display.staveProfile = profile();
        api.updateSettings();
      }
      const contentChanged = editor.docVersion !== drawnDoc;
      // Only `reuseViewport`: with `firstChangedMasterBar` as well, the worker hands back stale bounds and the cursor drifts.
      drawnDoc = editor.docVersion;
      drawnView = view;
      drawnTracks = trackKey;
      follow = true;
      if (contentChanged && editor.playing) api.pause();
      api.renderScore(editor.score, tracks, sameShape ? { reuseViewport: true } : undefined);
    };

    // ------------------------------------------------------------ where things are

    /** The rendered staves of a bar that belong to the cursor's staff: [notation, tab] or just one. */
    const barsFor = (mb: MasterBarBounds): BarBounds[] =>
      mb.bars
        .filter((b) => {
          const staff = barOf(b)?.staff;
          return staff?.track.index === editor.cursor.track && staff.index === editor.cursor.staff;
        })
        .sort((a, b) => a.realBounds.y - b.realBounds.y);

    const hasTab = () => editor.kind === "strings" && editor.notation !== "score";

    /** x of a beat of the cursor's voice, from whichever stave drew it. */
    const beatBox = (bars: BarBounds[], index: number): Box | null => {
      for (let i = bars.length - 1; i >= 0; i--) {
        const hit = bars[i].beats.find((b) => b.beat.voice.index === editor.cursor.voice && b.beat.index === index);
        if (hit) return { x: hit.onNotesX, y: hit.realBounds.y, w: hit.realBounds.w, h: hit.realBounds.h };
      }
      return null;
    };

    const add = (cls: string, box: Box) => {
      const div = document.createElement("div");
      div.className = cls;
      div.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`;
      over.appendChild(div);
      return div;
    };

    const paint = () => {
      frame = 0;
      over.replaceChildren();
      const lookup = api.boundsLookup;
      if (!lookup?.isFinished || api.score !== editor.score) return;
      const c = editor.cursor;

      // bars whose beats don't add up to the time signature
      for (const system of lookup.staffSystems)
        for (const mb of system.bars) {
          // until the next engraving is done, the positions can be of bars the song no longer has
          const bars = barsFor(mb);
          if (!bars.length || !editor.score.masterBars[mb.index]) continue;
          const fill = d.barFill(editor.score, barOf(bars[0])!.voices[c.voice], mb.index);
          if (fill === "over" || (fill === "under" && mb.index !== c.bar)) {
            const b = mb.visualBounds;
            add("tb-badbar", { x: b.x, y: b.y, w: b.w, h: b.h }).title = fill === "over" ? "Too many beats in this bar" : "This bar is not full";
          }
        }

      const mb = lookup.findMasterBarByIndex(c.bar);
      const bars = mb ? barsFor(mb) : [];
      if (!mb || !bars.length) return;

      if (editor.anchor) {
        for (const beat of editor.beats()) {
          const other = lookup.findMasterBarByIndex(beat.voice.bar.index);
          if (!other) continue;
          for (const bar of barsFor(other)) {
            const hit = bar.beats.find((b) => b.beat === beat);
            if (hit) add("tb-selection", { x: hit.realBounds.x, y: bar.realBounds.y - 4, w: hit.realBounds.w, h: bar.realBounds.h + 8 });
          }
        }
      }

      const target = hasTab() ? bars[bars.length - 1] : bars[0];
      const area = target.realBounds;
      const box = beatBox(bars, c.beat);
      const x = box ? box.x : area.x + area.w / 2;
      add("tb-curbar", { x: mb.visualBounds.x, y: area.y - 6, w: mb.visualBounds.w, h: area.h + 12 });
      const strings = editor.staff.tuning.length;
      let spot: HTMLElement;
      if (hasTab() && strings > 1) {
        const gap = area.h / (strings - 1);
        const y = area.y + (strings - c.string) * gap;
        const h = Math.max(14, gap * 1.15);
        spot = add("tb-cursor", { x: x - h * 0.65, y: y - h / 2, w: h * 1.3, h });
      } else spot = add("tb-cursor tb-cursor-column", { x: x - 11, y: area.y - 8, w: 22, h: area.h + 16 });

      const key = `${c.track}/${c.staff}/${c.bar}/${c.beat}/${c.string}`;
      if (follow || key !== cursorKey) {
        cursorKey = key;
        follow = false;
        // a tap is already on screen; anything else scrolls just enough to keep the cursor visible
        if (!tapped && !editor.playing) spot.scrollIntoView({ block: "nearest", inline: "nearest" });
        tapped = false;
      }
    };
    const repaint = () => {
      frame ||= requestAnimationFrame(paint);
    };

    // ------------------------------------------------------------ taps

    const pick = (ev: { clientX: number; clientY: number }) => {
      const lookup = api.boundsLookup;
      if (!lookup?.isFinished || api.score !== editor.score) return null;
      const r = el.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      const system =
        lookup.staffSystems.find((s) => inside(s.realBounds, x, y, 8)) ??
        [...lookup.staffSystems].sort((a, b) => distance(a.realBounds.y, a.realBounds.h, y) - distance(b.realBounds.y, b.realBounds.h, y))[0];
      if (!system?.bars.length) return null;
      const mb = [...system.bars].sort((a, b) => distance(a.realBounds.x, a.realBounds.w, x) - distance(b.realBounds.x, b.realBounds.w, x))[0];
      const drawn = mb.bars.filter((b) => b.beats.length);
      const bar = [...drawn].sort((a, b) => distance(a.realBounds.y, a.realBounds.h, y) - distance(b.realBounds.y, b.realBounds.h, y))[0];
      if (!bar) return null;
      const staff = barOf(bar)!.staff;
      const voice = bar.beats.some((b) => b.beat.voice.index === editor.cursor.voice) ? editor.cursor.voice : 0;
      const beats = bar.beats.filter((b) => b.beat.voice.index === voice);
      const beat = beats.sort((a, b) => Math.abs(a.onNotesX - x) - Math.abs(b.onNotesX - x))[0]?.beat;
      const patch: Partial<d.Cursor> = {
        track: staff.track.index,
        staff: staff.index,
        bar: mb.index,
        voice,
        beat: beat?.index ?? 0,
      };
      const strings = staff.tuning.length;
      if (strings > 1) {
        const mine = drawn.filter((b) => barOf(b)!.staff === staff).sort((a, b) => a.realBounds.y - b.realBounds.y);
        const tab = editor.notation !== "score" && bar === mine[mine.length - 1];
        if (tab) {
          const row = Math.round((y - bar.realBounds.y) / (bar.realBounds.h / (strings - 1)));
          patch.string = strings - Math.max(0, Math.min(strings - 1, row));
        } else if (beat) {
          const note: model.Note | null = lookup.getNoteAtPos(beat, x, y);
          if (note) patch.string = note.string;
        }
      } else patch.string = 1;
      return patch;
    };

    const click = (ev: MouseEvent) => {
      const patch = pick(ev);
      if (!patch) return;
      tapped = true;
      editor.goTo(patch, ev.shiftKey);
    };
    // dragging with a mouse selects a range (a finger scrolls instead; touch uses the Select button)
    let dragFrom: Partial<d.Cursor> | null = null;
    let dragged = false;
    const down = (ev: PointerEvent) => {
      dragged = false;
      dragFrom = ev.pointerType === "mouse" && ev.button === 0 && !ev.shiftKey ? pick(ev) : null;
    };
    const move = (ev: PointerEvent) => {
      if (!dragFrom || !(ev.buttons & 1)) return;
      const to = pick(ev);
      if (!to || to.track !== dragFrom.track || to.staff !== dragFrom.staff || (to.bar === dragFrom.bar && to.beat === dragFrom.beat && !dragged)) return;
      if (!dragged) {
        dragged = true;
        editor.goTo(dragFrom);
      }
      tapped = true;
      editor.goTo({ bar: to.bar, beat: to.beat }, true);
    };
    const up = () => (dragFrom = null);
    const clickUnlessDragged = (ev: MouseEvent) => {
      if (!dragged) click(ev);
      dragged = false;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    el.addEventListener("click", clickUnlessDragged);

    // ------------------------------------------------------------ playing

    // volumes baked into the loaded MIDI; later changes are applied as a factor of these
    let baked: number[] = [];
    const applyMixer = () => {
      editor.score.tracks.forEach((t, i) => {
        api.changeTrackMute([t], t.playbackInfo.isMute);
        api.changeTrackSolo([t], t.playbackInfo.isSolo);
        api.changeTrackVolume([t], t.playbackInfo.volume / Math.max(1, baked[i] ?? t.playbackInfo.volume));
      });
    };
    const applyTransport = () => {
      api.metronomeVolume = editor.metronome ? 1 : 0;
      api.countInVolume = editor.countIn ? 1 : 0;
      if (api.playbackSpeed !== editor.speed) api.playbackSpeed = editor.speed;
      api.isLooping = editor.loop;
    };

    /** Ticks of the selection (to play or loop just that), or null. */
    const selectedRange = () => {
      const cache = api.tickCache;
      if (!cache || !editor.anchor) return null;
      const beats = editor.beats();
      if (beats.length < 2) return null;
      const first = beats[0];
      const last = beats[beats.length - 1];
      return { startTick: cache.getBeatStart(first), endTick: cache.getBeatStart(last) + last.playbackDuration };
    };

    // alphaTab throws if a preview is started again before the last one has begun, so they are spaced out
    let previewAt = 0;
    let previewTimer: ReturnType<typeof setTimeout> | undefined;

    editor.attach({
      playPause() {
        if (!api.isReadyForPlayback) return editor.notify(`Sounds are still loading (${editor.soundProgress}%).`);
        if (editor.playing) return api.pause();
        // A note preview counts as playing inside alphaTab, which would make it ignore play()
        clearTimeout(previewTimer);
        api.pause();
        applyTransport();
        applyMixer();
        const range = selectedRange();
        api.playbackRange = range;
        const beat = editor.beat;
        if (api.tickCache) api.tickPosition = range?.startTick ?? (beat ? api.tickCache.getBeatStart(beat) : api.tickCache.getMasterBarStart(editor.masterBar));
        api.play();
      },
      stop() {
        api.stop();
      },
      audition(note) {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(
          () => {
            if (!api.isReadyForPlayback || editor.playing) return;
            previewAt = Date.now();
            api.playNote(note);
          },
          Math.max(0, previewAt + 300 - Date.now()),
        );
      },
      print() {
        api.print();
      },
    });

    const offs = [
      api.postRenderFinished.on(() => {
        follow = true;
        repaint();
      }),
      api.soundFontLoad.on((e) => {
        const percent = e.total ? Math.round((e.loaded / e.total) * 100) : 0;
        if (percent !== editor.soundProgress) editor.report({ soundProgress: percent });
      }),
      api.playerReady.on(() => {
        applyTransport();
        applyMixer();
        editor.report({ playerReady: true });
      }),
      // not `midiLoaded`: subscribing to it recurses forever in alphaTab 1.8.4 (its worker player's getter calls itself)
      api.midiLoad.on(() => {
        baked = editor.score.tracks.map((t) => t.playbackInfo.volume);
      }),
      api.playerStateChanged.on((e) => {
        editor.report({ playing: e.state === alpha.synth.PlayerState.Playing });
      }),
      api.error.on((e) => {
        console.error(e);
        editor.notify("Part of the score couldn't be drawn or played.");
      }),
    ];

    const sync = () => {
      draw();
      if (api.isReadyForPlayback) {
        applyTransport();
        applyMixer();
      }
      repaint();
    };
    const unsubscribe = editor.subscribe(sync);
    // opening the keypad or the track list shrinks the page: keep the cursor in sight
    const resized = new ResizeObserver(() => {
      follow = true;
      repaint();
    });
    resized.observe(scroll);
    draw();

    return () => {
      unsubscribe();
      resized.disconnect();
      clearTimeout(previewTimer);
      offs.forEach((off) => off());
      cancelAnimationFrame(frame);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("click", clickUnlessDragged);
      editor.attach(null);
      api.destroy();
    };
  }, [editor]);

  return (
    <div className="tb-scroll" ref={scroller}>
      <div className="tb-page">
        <div ref={host} />
        <div className="tb-overlay" ref={overlay} aria-hidden="true" />
      </div>
    </div>
  );
}
