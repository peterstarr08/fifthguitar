"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { model, rendering } from "@coderline/alphatab";
type Beat = model.Beat;
type BoundsLookup = rendering.BoundsLookup;
import type { Engine } from "./engine";
import { TUNINGS, capoOf, tuningOf } from "./fretting";
import { noteName } from "./model";
import NumField from "./NumField";
import type { Store } from "./store";
import { buildTabText, type TabBeat } from "./tab";

type Profile = "scoretab" | "tab";

/**
 * The track as a Guitar Pro style score: staff + tab (or tab alone) drawn by alphaTab from the notes, with the
 * track's tuning and capo, the exact string / fret of a Guitar Pro import, dead notes, grace notes, bends, slides
 * and tuplets, laid out as one horizontal line that scrolls with the piano roll (the roll's left edge sets the tab's:
 * `store.view`, mapped tick -> x through the beats' positions; wheel / drag on the tab drives the roll back).
 * A playhead follows the transport and a click on a beat moves it. Notes without a stored position
 * (drawn in the roll) get the most natural fret on the current tuning.
 * Like the roll, the live parts (playhead, re-render) live in closure state in one effect rather than React state.
 */
export default function TabView({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  const [profile, setProfile] = useState<Profile>("scoretab");
  const [zoom, setZoom] = useState(1);
  const [skipped, setSkipped] = useState(0);
  const [failed, setFailed] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const strs = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = box.current!;
    const el = host.current!;
    const cursor = line.current!;
    const names = strs.current!;
    let namesFor = "";
    let dead = false;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let api: import("@coderline/alphatab").AlphaTabApi | null = null;
    let beats: TabBeat[] = [];
    let main: TabBeat[] = []; // beats that take time (no grace), by tick
    let lastTex = "";
    let lastKey = "";
    let pts: { tick: number; x: number }[] = []; // tick -> x in the rendered tab, one point per beat
    let ptsFor = ""; // lastTex the points were built for
    let off = () => {};

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const lookup = api?.boundsLookup;
      const staff = api?.score?.tracks[0]?.staves[0];
      if (!lookup?.isFinished || !staff || !main.length) {
        cursor.style.visibility = "hidden";
        return;
      }
      const tick = engineRef.current?.tick() ?? 0;
      let lo = 0;
      let hi = main.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (main[mid].tick <= tick) lo = mid;
        else hi = mid - 1;
      }
      const e = main[lo];
      const beat = staff.bars[e.bar]?.voices[0]?.beats[e.index];
      const b = beat && lookup.findBeat(beat);
      if (!b) return;
      const sys = b.barBounds.masterBarBounds.visualBounds;
      const key = `${b.realBounds.x}|${sys.y}|${sys.h}`;
      if (key !== lastKey) {
        lastKey = key;
        cursor.style.transform = `translate(${b.realBounds.x}px, ${sys.y}px)`;
        cursor.style.height = `${sys.h}px`;
        cursor.style.width = `${Math.max(3, b.realBounds.w)}px`;
        cursor.style.visibility = "visible";
      }
      syncScroll(lookup, staff);
      if (namesFor !== lastTex + profile) placeNames(lookup);
    };

    /** alphaTab leaves the tuning header out of the horizontal layout, so the open strings (and capo) are pinned beside the tab. */
    const placeNames = (lookup: BoundsLookup) => {
      const mb = lookup.staffSystems[0]?.bars[0];
      const tabBar = mb?.bars[mb.bars.length - 1]; // the tab staff is the last one in the bar
      if (!tabBar) return;
      namesFor = lastTex + profile;
      const t = store.track;
      const tuning = tuningOf(t);
      const { y, h } = tabBar.realBounds;
      names.replaceChildren();
      tuning.forEach((p, i) => {
        const d = document.createElement("div");
        d.textContent = noteName(p).replace(/-?\d+$/, "");
        d.style.top = `${y + (tuning.length > 1 ? (i * h) / (tuning.length - 1) : h / 2)}px`;
        names.appendChild(d);
      });
      if (capoOf(t)) {
        const c = document.createElement("div");
        c.className = "capo";
        c.textContent = `Capo ${capoOf(t)}`;
        c.style.top = `${y - 14}px`;
        names.appendChild(c);
      }
    };

    const buildPts = (lookup: BoundsLookup, staff: { bars: { voices: { beats: Beat[] }[] }[] }) => {
      const out: { tick: number; x: number }[] = [];
      for (const e of main) {
        const beat = staff.bars[e.bar]?.voices[0]?.beats[e.index];
        const b = beat && lookup.findBeat(beat);
        if (b && (!out.length || b.realBounds.x > out[out.length - 1].x)) out.push({ tick: e.tick, x: b.realBounds.x });
      }
      pts = out;
      ptsFor = lastTex;
    };
    const xOfTick = (t: number) => {
      if (!pts.length) return 0;
      if (t <= pts[0].tick) return pts[0].x;
      let lo = 0;
      let hi = pts.length - 1;
      if (t >= pts[hi].tick) return pts[hi].x + (t - pts[hi].tick) * 0.05; // past the last beat: a little room
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (pts[mid].tick <= t) lo = mid;
        else hi = mid;
      }
      return pts[lo].x + ((t - pts[lo].tick) / (pts[hi].tick - pts[lo].tick)) * (pts[hi].x - pts[lo].x);
    };
    const tickOfX = (x: number) => {
      if (!pts.length) return 0;
      if (x <= pts[0].x) return pts[0].tick;
      let lo = 0;
      let hi = pts.length - 1;
      if (x >= pts[hi].x) return pts[hi].tick + (x - pts[hi].x) / 0.05;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (pts[mid].x <= x) lo = mid;
        else hi = mid;
      }
      return pts[lo].tick + ((x - pts[lo].x) / (pts[hi].x - pts[lo].x)) * (pts[hi].tick - pts[lo].tick);
    };
    /** The tab's left edge shows the tick at the roll's left edge. */
    const syncScroll = (lookup: BoundsLookup, staff: { bars: { voices: { beats: Beat[] }[] }[] }) => {
      if (ptsFor !== lastTex) buildPts(lookup, staff);
      if (!pts.length || store.view.ppt <= 0) return;
      // offset by the first beat so tick 0 shows the clef and tuning, like the roll's gutter
      const want = Math.max(0, xOfTick(store.view.x / store.view.ppt) - pts[0].x);
      if (Math.abs(scroller.scrollLeft - want) > 0.5) scroller.scrollLeft = want;
    };

    const refresh = () => {
      if (!api) return;
      const text = buildTabText(store.project, store.track);
      setSkipped(text.skipped);
      beats = text.beats;
      main = text.beats.filter((x) => !x.grace);
      if (text.tex === lastTex) return;
      lastTex = text.tex;
      lastKey = "";
      pts = [];
      try {
        api.tex(text.tex);
      } catch {
        setFailed("Couldn't draw this track as a tab.");
      }
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 180);
    };

    (async () => {
      let at: typeof import("@coderline/alphatab");
      try {
        at = await import("@coderline/alphatab");
      } catch {
        if (!dead) setFailed("The tab renderer couldn't be loaded.");
        return;
      }
      if (dead) return;
      const s = new at.Settings();
      s.core.useWorkers = false;
      s.core.fontDirectory = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/alphatab/font/`;
      s.core.engine = "svg";
      s.player.enablePlayer = false;
      s.display.scale = zoom;
      s.display.layoutMode = at.LayoutMode.Horizontal;
      s.display.staveProfile = profile === "tab" ? at.StaveProfile.Tab : at.StaveProfile.ScoreTab;
      s.notation.elements.set(at.NotationElement.ScoreTitle, false);
      s.notation.elements.set(at.NotationElement.ScoreSubTitle, false);
      const c = (hex: string) => at.model.Color.fromJson(hex)!;
      const r = s.display.resources;
      r.mainGlyphColor = c("#e6e9ef");
      r.secondaryGlyphColor = c("#9aa3b2");
      r.staffLineColor = c("#5a6272");
      r.barSeparatorColor = c("#7b8496");
      r.barNumberColor = c("#f2c14e");
      r.scoreInfoColor = c("#e6e9ef");
      api = new at.AlphaTabApi(el, s);
      refresh();
      off = store.onChange((kind) => {
        if (kind !== "job" && kind !== "mixer") later();
      });
    })();
    raf = requestAnimationFrame(draw);

    const click = (ev: MouseEvent) => {
      if (suppress) {
        suppress = false;
        return;
      }
      const lookup = api?.boundsLookup;
      if (!lookup?.isFinished) return;
      const r = el.getBoundingClientRect();
      const beat = lookup.getBeatAtPos(ev.clientX - r.left, ev.clientY - r.top);
      if (!beat) return;
      const hit = beats.find((x) => x.bar === beat.voice.bar.index && x.index === beat.index);
      if (hit) engineRef.current?.seek(hit.tick);
    };
    // the tab has no scrollbar of its own: sideways wheel / drag moves the roll, which moves the tab
    const wheel = (ev: WheelEvent) => {
      const dx = ev.deltaX || (ev.shiftKey ? ev.deltaY : 0);
      if (!dx || !pts.length) return;
      ev.preventDefault();
      store.view.scrollTo?.(store.view.x + dx * (store.view.ppt / 0.12) * 0.6);
    };
    let drag: { x0: number; left: number; moved: boolean } | null = null;
    const down = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      drag = { x0: ev.clientX, left: scroller.scrollLeft + 0, moved: false };
    };
    const move = (ev: PointerEvent) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x0;
      if (!drag.moved && Math.abs(dx) < 5) return;
      if (!drag.moved) scroller.setPointerCapture(ev.pointerId);
      drag.moved = true;
      store.view.scrollTo?.(tickOfX(Math.max(0, drag.left - dx) + pts[0].x) * store.view.ppt);
    };
    const up = () => {
      if (drag?.moved) suppress = true;
      drag = null;
    };
    let suppress = false;
    scroller.addEventListener("wheel", wheel, { passive: false });
    scroller.addEventListener("pointerdown", down);
    scroller.addEventListener("pointermove", move);
    scroller.addEventListener("pointerup", up);
    scroller.addEventListener("pointercancel", up);
    el.addEventListener("click", click);

    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      off();
      el.removeEventListener("click", click);
      scroller.removeEventListener("wheel", wheel);
      scroller.removeEventListener("pointerdown", down);
      scroller.removeEventListener("pointermove", move);
      scroller.removeEventListener("pointerup", up);
      scroller.removeEventListener("pointercancel", up);
      try {
        api?.destroy();
      } catch {
        /* already gone */
      }
    };
  }, [store, engineRef, profile, zoom]);

  const t = store.track;
  const tuning = tuningOf(t);
  const label = (strings: number[]) => strings.map((p) => noteName(p).replace(/-?\d+$/, "")).join(" ");
  const current = TUNINGS.find((x) => x.strings.length === tuning.length && x.strings.every((p, i) => p === tuning[i]));
  const choices = current ? TUNINGS : [{ label: `From tab (${tuning.length} strings)`, strings: tuning }, ...TUNINGS];

  return (
    <div className="cp-tabview">
      <div className="cp-tabbar">
        <label title="Open-string pitches of this track, lowest string last. Notes with a stored Guitar Pro position keep it only while the tuning matches.">
          <span>Tuning</span>
          <select
            value={current ? current.label : choices[0].label}
            onChange={(e) => {
              const pick = choices.find((x) => x.label === e.target.value);
              if (pick) store.setTuning(t.id, pick.label === "Standard" && t.kind !== "bass" ? undefined : pick.strings, capoOf(t));
            }}
            aria-label="Tuning"
          >
            {choices.map((x) => (
              <option key={x.label} value={x.label}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <span className="cp-tabstr" title="Open strings, highest first">{tuning.length} strings: {label(tuning)}</span>
        <label>
          <span>Capo</span>
          <NumField value={capoOf(t)} min={0} max={12} onCommit={(v) => store.setTuning(t.id, t.tuning, v)} label="Capo fret" />
        </label>
        <span className="cp-spacer" />
        {skipped > 0 && <span className="cp-notice" title="These notes are lower than the lowest string or beyond the 24th fret on this tuning">{skipped} note{skipped > 1 ? "s" : ""} out of range</span>}
        <button className={profile === "scoretab" ? "on" : ""} onClick={() => setProfile("scoretab")} aria-pressed={profile === "scoretab"} title="Staff and tab, like Guitar Pro">Score + Tab</button>
        <button className={profile === "tab" ? "on" : ""} onClick={() => setProfile("tab")} aria-pressed={profile === "tab"} title="Tab only">Tab</button>
        <button onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.1) * 10) / 10))} aria-label="Zoom out" title="Zoom out">−</button>
        <button onClick={() => setZoom((z) => Math.min(1.8, Math.round((z + 0.1) * 10) / 10))} aria-label="Zoom in" title="Zoom in">+</button>
      </div>
      <div className="cp-tabscroll" ref={box}>
        {failed ? (
          <p className="cp-empty">{failed}</p>
        ) : (
          <div className="cp-tabpage">
            <div className="cp-tabstrings" ref={strs} aria-hidden="true" />
            <div ref={host} />
            <div className="cp-tabcursor" ref={line} />
          </div>
        )}
      </div>
    </div>
  );
}
