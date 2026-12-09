"use client";

import { useEffect, useRef, type RefObject } from "react";
import { PEAK_CHUNK, audioData } from "./audio";
import type { MenuItem } from "./ContextMenu";
import { addAudioTrack } from "./session";
import { audioClipMenu, midiItemMenu } from "./menus";
import type { Engine } from "./engine";
import { GUTTER, barTicks, beatTicks, clipTps, fadeCurve, gridTicks, newId, srcLen, totalTicks, withCrossfades, type Clip, type FadeShape, type Item, type Note, type Track } from "./model";
import type { Store } from "./store";
import { rangeAnchor } from "./rangesel";

const RULER = 22;
/** room to scroll past the last track */
const END_PAD = 48;
const LANE_MIN = 34;
const LANE_MAX = 140;
const EDGE = 7;
const HANDLE_Y0 = 2; // fade handles live in the top strip of a clip / item, below its top edge
const HANDLE_Y1 = 16;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

type Part = "move" | "l" | "r" | "fi" | "fo" | "slip";

/** Which fade handle (if any) is under the pointer: `ly` is the y inside the lane, the fade lengths are in pixels. */
function fadeHit(sx: number, ly: number, x0: number, x1: number, fiPx: number, foPx: number): "fi" | "fo" | null {
  if (ly < HANDLE_Y0 || ly > HANDLE_Y1) return null;
  const di = Math.abs(sx - (x0 + fiPx));
  const dOut = Math.abs(sx - (x1 - foPx));
  if (Math.min(di, dOut) > 7) return null;
  return di <= dOut ? "fi" : "fo";
}

interface Region {
  t0: number;
  t1: number;
  notes: Note[];
}

/** MIDI "items": a track's notes grouped into phrases (a gap of more than a bar starts a new one). */
function regionsOf(t: Track, gap: number): Region[] {
  const out: Region[] = [];
  let cur: Region | null = null;
  for (const n of t.notes) {
    if (!cur || n.tick > cur.t1 + gap) out.push((cur = { t0: n.tick, t1: n.tick + n.dur, notes: [n] }));
    else {
      cur.notes.push(n);
      cur.t1 = Math.max(cur.t1, n.tick + n.dur);
    }
  }
  return out;
}

type Drag =
  | { mode: "scrub" }
  | { mode: "loopr"; t0: number; moved: boolean; seekTo: number; shift: boolean }
  | { mode: "draw"; track: Track; t0: number; t1: number }
  | { mode: "item"; track: Track; part: Part; ref: number; orig: Map<number, Item>; noteOrig: Map<number, number>; tick0: number; y0: number; moved: boolean; dest?: Track }
  | { mode: "clip"; track: Track; part: Part; ref: number; orig: Map<number, Clip>; tick0: number; y0: number; moved: boolean; dest?: Track };

/**
 * Arrangement view: every track as a lane on one timeline (Reaper / Ableton style). Shares its horizontal view with the piano
 * roll below it (`store.view`), so bar lines line up. Same architecture as the roll: closure state, one rAF loop, repaint when
 * something changed; nothing per-frame goes through React.
 */
export default function Arrange({ store, engineRef, onOpen }: { store: Store; engineRef: RefObject<Engine | null>; onOpen: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!;
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    let W = 0;
    let H = 0;
    let lane = 64;
    let scrollY = 0;
    let drag: Drag | null = null;
    let sig = "";
    let raf = 0;

    const xOf = (t: number) => GUTTER + t * store.view.ppt - store.view.x;
    const tickAt = (x: number) => (x - GUTTER + store.view.x) / store.view.ppt;
    const gridT = () => gridTicks(store.project, store.gridDiv);
    const snap = (t: number, off: boolean) => (store.snap && !off ? Math.round(t / gridT()) * gridT() : Math.round(t));
    const laneTop = (i: number) => RULER + i * lane - scrollY;
    // the track list on the left mirrors the lanes: tell it the lane height / scroll whenever they change
    let listH = Infinity; // visible height of the track list
    const syncList = () => {
      listH = store.view.laneSync?.(scrollY, lane) || Infinity;
    };
    // the list can be shorter than the lanes (the Add track button sits under it; on narrow screens it is a strip above them),
    // so scroll far enough for whichever is shorter to reach the last track
    const maxScroll = () => Math.max(0, store.project.tracks.length * lane + END_PAD - Math.min(H - RULER, listH));

    // Setting cv.width / height clears the canvas and ResizeObserver runs just before paint, so repaint here (not on the
    // next rAF) or the browser shows one blank frame; skip entirely when the size didn't change.
    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (w === W && h === H && bw === cv.width && bh === cv.height) return;
      W = w;
      H = h;
      cv.width = bw;
      cv.height = bh;
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      sig = sigOf();
      draw();
    };

    const tpsOf = (c: Clip) => clipTps(store.project, c);
    const clipRect = (_t: Track, c: Clip) => ({ x0: xOf(c.tick), x1: xOf(c.tick + c.len * tpsOf(c)) });
    /** The track's clips whose file is loaded (the ones that can be drawn / played). */
    const audioClips = (t: Track): Clip[] => (t.clips ?? []).filter((c) => audioData.has(c.src) && store.project.sources?.[c.src]);

    // ---- drawing ----
    const draw = () => {
      const p = store.project;
      g.clearRect(0, 0, W, H);
      g.fillStyle = "#14171c";
      g.fillRect(0, 0, W, H);
      const bar = barTicks(p);
      const beat = beatTicks(p);
      const ppt = store.view.ppt;

      g.save();
      g.beginPath();
      g.rect(0, RULER, W, H - RULER);
      g.clip();

      p.tracks.forEach((t, i) => {
        const y = laneTop(i);
        if (y > H || y + lane < RULER) return;
        const active = t.id === store.activeTrack;
        g.fillStyle = active ? "#1c212a" : i % 2 ? "#161a20" : "#13161b";
        g.fillRect(GUTTER, y, W - GUTTER, lane);
      });

      // grid lines (bars, and beats when there is room)
      const t0 = Math.max(0, Math.floor(tickAt(GUTTER) / beat) * beat);
      for (let tk = t0; tk <= tickAt(W) + beat; tk += beat) {
        const isBar = tk % bar === 0;
        if (!isBar && beat * ppt < 14) continue;
        const x = Math.round(xOf(tk)) + 0.5;
        if (x < GUTTER) continue;
        g.strokeStyle = isBar ? "#3a404c" : "#22262e";
        g.beginPath();
        g.moveTo(x, RULER);
        g.lineTo(x, H);
        g.stroke();
      }

      // lane contents
      p.tracks.forEach((t, i) => {
        const y = laneTop(i);
        if (y > H || y + lane < RULER) return;
        const alpha = t.mute ? 0.35 : t.hidden ? 0.5 : 1;
        g.globalAlpha = alpha;
        const moving = drag && (drag.mode === "clip" || drag.mode === "item") && drag.part === "move" && drag.moved && drag.dest ? drag : null;
        const away = moving && moving.track.id === t.id ? new Set(moving.orig.keys()) : undefined; // these have left this lane
        if (t.clips?.length) drawAudio(t, y, undefined, moving?.mode === "clip" ? away : undefined);
        drawMidi(t, y, undefined, moving?.mode === "item" ? away : undefined);
        if (moving && moving.dest?.id === t.id) {
          // ...and show up here, at their moved position, as if already dropped
          const ids = new Set(moving.orig.keys());
          const keep = g.globalAlpha;
          g.globalAlpha = keep * 0.92;
          if (moving.mode === "clip") drawAudio(moving.track, y, ids);
          else drawMidi(moving.track, y, ids);
          g.globalAlpha = keep;
        }
        g.globalAlpha = 1;
        g.fillStyle = "#0e1013";
        g.fillRect(GUTTER, y + lane - 1, W - GUTTER, 1);
        if (drag && drag.mode === "draw" && drag.track.id === t.id) {
          const x0 = xOf(Math.min(drag.t0, drag.t1));
          const x1 = xOf(Math.max(drag.t1, drag.t0 + gridT()));
          g.fillStyle = "rgba(245,176,65,0.18)";
          g.fillRect(x0, y + 2, x1 - x0, lane - 5);
          g.strokeStyle = "rgba(245,176,65,0.95)";
          g.setLineDash([5, 3]);
          g.strokeRect(x0 + 0.5, y + 2.5, Math.max(1, x1 - x0 - 1), lane - 6);
          g.setLineDash([]);
        }
      });
      g.restore();

      // loop-less end marker
      const endX = xOf(totalTicks(p));
      if (endX < W) {
        g.fillStyle = "rgba(0,0,0,0.35)";
        g.fillRect(Math.max(GUTTER, endX), RULER, W, H - RULER);
      }

      // headers
      g.save();
      g.beginPath();
      g.rect(0, RULER, GUTTER, H - RULER);
      g.clip();
      g.fillStyle = "#171b21";
      g.fillRect(0, RULER, GUTTER, H - RULER);
      p.tracks.forEach((t, i) => {
        const y = laneTop(i);
        if (y > H || y + lane < RULER) return;
        const active = t.id === store.activeTrack;
        g.fillStyle = active ? "#232a35" : "#171b21";
        g.fillRect(0, y, GUTTER, lane - 1);
        g.fillStyle = t.color;
        g.fillRect(0, y, 4, lane - 1);
        g.font = "11px system-ui, sans-serif";
        g.textBaseline = "alphabetic";
        g.fillStyle = active ? "#f2f4f8" : "#b4bccb";
        let name = t.name;
        while (name.length > 3 && g.measureText(name).width > GUTTER - 14) name = name.slice(0, -2);
        g.fillText(name === t.name ? name : `${name}…`, 9, y + 14);
      });
      g.restore();

      // ruler
      g.fillStyle = "#1a1e25";
      g.fillRect(0, 0, W, RULER);
      g.fillStyle = "#0e1013";
      g.fillRect(0, RULER - 1, W, 1);
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.textBaseline = "alphabetic";
      const barPx = bar * ppt;
      const every = Math.max(1, Math.ceil(46 / barPx));
      g.fillStyle = "#8b93a3";
      for (let b = Math.floor(tickAt(GUTTER) / bar / every) * every; b * bar <= tickAt(W); b += every) {
        const x = xOf(b * bar);
        if (x < GUTTER - 1) continue;
        g.fillRect(Math.round(x), 12, 1, 10);
        g.fillText(String(b + 1), x + 3, 17);
      }
      g.fillStyle = "#1a1e25";
      g.fillRect(0, 0, GUTTER, RULER);
      g.fillStyle = "#8b93a3";
      g.fillText("ARRANGE", 8, 15);

      // time selection: a band on the ruler and a faint tint down the lanes (amber while Loop selection is on)
      const lr = store.loopRange;
      if (lr) {
        const a = Math.max(GUTTER, xOf(lr.from));
        const b = Math.min(W, xOf(lr.to));
        if (b > a) {
          const on = store.loopSel;
          g.fillStyle = on ? "rgba(245,176,65,0.20)" : "rgba(160,168,184,0.14)";
          g.fillRect(a, 0, b - a, RULER);
          g.fillRect(a, RULER, b - a, H - RULER);
          g.fillStyle = on ? "rgba(245,176,65,0.95)" : "rgba(160,168,184,0.6)";
          g.fillRect(a, RULER - 3, b - a, 3);
          if (xOf(lr.from) >= GUTTER) g.fillRect(Math.round(xOf(lr.from)), 0, 1, H);
          if (xOf(lr.to) <= W) g.fillRect(Math.round(xOf(lr.to)) - 1, 0, 1, H);
        }
      }

      // playhead
      const tick = engineRef.current?.tick() ?? 0;
      const px = Math.round(xOf(tick)) + 0.5;
      if (px >= GUTTER && px <= W) {
        g.strokeStyle = "#f5b942";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(px, 0);
        g.lineTo(px, H);
        g.stroke();
        g.lineWidth = 1;
      }
    };

    const drawAudio = (t: Track, y: number, only?: Set<number>, skip?: Set<number>) => {
      const mid = y + lane / 2;
      const amp = (lane / 2) * 0.8;
      for (const c of withCrossfades(audioClips(t), tpsOf)) {
        if ((only && !only.has(c.id)) || skip?.has(c.id)) continue;
        const data = audioData.get(c.src)!;
        const tps = tpsOf(c);
        const pk = data.peaks;
        const cps = data.buffer.sampleRate / PEAK_CHUNK;
        const { x0, x1 } = clipRect(t, c);
        if (x1 < GUTTER || x0 > W) continue;
        const sel = store.clipSel.has(c.id);
        g.fillStyle = t.color;
        g.globalAlpha = (t.mute ? 0.35 : 1) * (sel ? 0.3 : 0.16);
        g.fillRect(x0, y + 2, x1 - x0, lane - 5);
        g.globalAlpha = (t.mute ? 0.35 : 1) * 0.85;
        for (let x = Math.max(GUTTER, Math.floor(x0)); x < Math.min(W, x1); x++) {
          const a = (c.off + (tickAt(x) - c.tick) / tps) * cps;
          const b = (c.off + (tickAt(x + 1) - c.tick) / tps) * cps;
          if (b < 0 || a >= pk.length / 2) continue;
          const i0 = Math.max(0, Math.floor(a));
          const i1 = Math.min(pk.length / 2 - 1, Math.max(i0, Math.ceil(b) - 1));
          const step = Math.max(1, Math.floor((i1 - i0) / 24));
          let lo = 0;
          let hi = 0;
          for (let i = i0; i <= i1; i += step) {
            if (pk[i * 2] < lo) lo = pk[i * 2];
            if (pk[i * 2 + 1] > hi) hi = pk[i * 2 + 1];
          }
          const k = amp * c.gain;
          g.fillRect(x, mid - hi * k, 1, Math.max(1, (hi - lo) * k));
        }
        g.globalAlpha = (t.mute ? 0.35 : 1) * (sel ? 1 : 0.6);
        g.strokeStyle = t.color;
        g.lineWidth = sel ? 2 : 1;
        g.strokeRect(x0 + 0.5, y + 2.5, Math.max(1, x1 - x0 - 1), lane - 6);
        g.lineWidth = 1;
        drawFades(y, x0, x1, c.fadeIn * tps * store.view.ppt, c.fadeOut * tps * store.view.ppt, c.xIn ? (c.shape ?? "eq") : c.shape, c.xOut ? (c.shape ?? "eq") : c.shape, sel, t.color);
      }
    };

    /** Fade curves + their handles on the top corners of a clip / item (drawn after its outline). */
    const drawFades = (y: number, x0: number, x1: number, fiPx: number, foPx: number, inShape: FadeShape | undefined, outShape: FadeShape | undefined, sel: boolean, color: string) => {
      const top = y + 2.5;
      const bot = y + lane - 3.5;
      const curve = (xa: number, xb: number, shape: FadeShape | undefined, falling: boolean) => {
        if (xb - xa < 2 || xb < GUTTER || xa > W) return;
        const n = Math.min(28, Math.max(4, Math.ceil((xb - xa) / 3)));
        g.beginPath();
        for (let k = 0; k <= n; k++) {
          const u = k / n;
          const yy = bot - fadeCurve(shape, falling ? 1 - u : u) * (bot - top);
          if (k) g.lineTo(xa + (xb - xa) * u, yy);
          else g.moveTo(xa, yy);
        }
        g.strokeStyle = "rgba(255,255,255,0.85)";
        g.lineWidth = 1.25;
        g.stroke();
        g.lineTo(xb, top);
        g.lineTo(xa, top);
        g.closePath();
        g.fillStyle = "rgba(10,12,16,0.5)";
        g.fill();
        g.lineWidth = 1;
      };
      curve(x0, x0 + fiPx, inShape, false);
      curve(x1 - foPx, x1, outShape, true);
      if (sel && x1 - x0 > 18) {
        g.fillStyle = "#fff";
        g.strokeStyle = color;
        for (const hx of [x0 + fiPx, x1 - foPx]) {
          g.fillRect(hx - 3, top + 1, 7, 7);
          g.strokeRect(hx - 3 + 0.5, top + 1.5, 6, 6);
        }
      }
    };

    const drawMidi = (t: Track, y: number, only?: Set<number>, skip?: Set<number>) => {
      if (!t.notes.length && !t.items?.length) return;
      let lo = 127;
      let hi = 0;
      for (const n of t.notes) {
        if (n.pitch < lo) lo = n.pitch;
        if (n.pitch > hi) hi = n.pitch;
      }
      if (hi < lo) {
        lo = 48;
        hi = 72;
      }
      const span = Math.max(11, hi - lo);
      const ppt = store.view.ppt;
      const gap = barTicks(store.project);
      const active = t.id === store.activeTrack;
      const top = y + 6;
      const h = lane - 13;
      const mini = (n: Note, tick: number, end: number) => {
        const nx = xOf(tick);
        const w = Math.max(1.5, Math.min(n.dur, end - tick) * ppt);
        if (nx + w < GUTTER || nx > W) return;
        g.fillRect(nx, top + (1 - (n.pitch - lo) / span) * (h - 2), w, 2);
      };
      // real items when the track has them, else the implicit phrases (notes less than a bar apart)
      const boxes: { t0: number; t1: number; notes: Note[]; item?: Item }[] = t.items
        ? t.items.map((it) => ({ t0: it.tick, t1: it.tick + it.len, item: it, notes: store.notesOf(t, it) }))
        : regionsOf(t, gap);
      for (const r of boxes) {
        const it = r.item;
        if (only && !(it && only.has(it.id))) continue;
        if (skip && it && skip.has(it.id)) continue;
        const s = it ? srcLen(it) : 0;
        const x0 = xOf(r.t0);
        const x1 = xOf(r.t1);
        if (x1 < GUTTER || x0 > W) continue;
        const sel = active && (it ? store.itemSel.has(it.id) : r.notes.every((n) => store.selection.has(n.id)));
        g.fillStyle = t.color;
        const prev = g.globalAlpha;
        g.globalAlpha = prev * (sel ? 0.38 : 0.2);
        g.fillRect(x0, y + 2, x1 - x0, lane - 5);
        g.globalAlpha = prev * 0.95;
        for (const n of r.notes) if (n.tick < r.t1) mini(n, n.tick, r.t1);
        // looped: the content repeats from the start, with a dotted divider where each repeat begins
        if (it && it.loop !== false && it.len > s && s > 0) {
          const base = r.notes.filter((n) => n.tick < it.tick + s);
          g.globalAlpha = prev * 0.6;
          for (let k = 1; it.tick + k * s < r.t1 && k < 256; k++) {
            for (const n of base) mini(n, n.tick + k * s, r.t1);
          }
          g.globalAlpha = prev * 0.7;
          g.strokeStyle = "#fff";
          g.setLineDash([2, 3]);
          for (let k = 1; it.tick + k * s < r.t1 && k < 256; k++) {
            const lx = Math.round(xOf(it.tick + k * s)) + 0.5;
            if (lx < GUTTER || lx > W) continue;
            g.beginPath();
            g.moveTo(lx, y + 3);
            g.lineTo(lx, y + lane - 3);
            g.stroke();
          }
          g.setLineDash([]);
        }
        g.globalAlpha = prev * (sel ? 1 : 0.6);
        g.strokeStyle = t.color;
        g.lineWidth = sel ? 2 : 1;
        g.strokeRect(x0 + 0.5, y + 2.5, Math.max(1, x1 - x0 - 1), lane - 6);
        g.lineWidth = 1;
        if (it) drawFades(y, x0, x1, it.fadeIn * ppt, it.fadeOut * ppt, it.shape, it.shape, sel, t.color);
        g.globalAlpha = prev * 0.9;
        g.fillStyle = "#e5e8ee";
        g.font = "10px Inter, sans-serif";
        const label = [it?.name, it && it.loop !== false && it.len > s && s > 0 ? "↻" : ""].filter(Boolean).join(" ");
        if (label && x1 - x0 > 28) g.fillText(label, Math.max(x0, GUTTER) + 6, y + 13);
        if (it?.hid?.length) {
          // "…": notes are parked past the end of this item (stretch it to get them back)
          g.globalAlpha = prev;
          g.fillStyle = "#fff";
          g.font = "bold 22px Inter, sans-serif";
          g.fillText("…", x1 - x0 > 30 ? x1 - 22 : x1 + 4, y + lane / 2 + 5);
        }
        if (t.kind === "none" && x1 - x0 > 90) {
          g.globalAlpha = prev * 0.75;
          g.fillStyle = "#c9ced8";
          g.font = "italic 10px Inter, sans-serif";
          g.fillText("no instrument: silent", Math.max(x0, GUTTER) + 6, y + lane - 8);
        }
        g.globalAlpha = prev;
      }
    };

    // ---- interaction ----
    const local = (e: PointerEvent | MouseEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    };
    const laneAt = (sy: number) => Math.floor((sy - RULER + scrollY) / lane);

    // Free movement: Alt (not when it already meant "whole song" at the start) or Shift pressed *after* the drag began bypasses
    // snapping for as long as it is held. Shift held at the start is the multi-select modifier and doesn't count.
    let shiftDown = false;
    let altDown = false;
    const free = (e: { altKey: boolean; shiftKey: boolean }, altOk = true) => (altOk ? e.altKey : e.altKey && !altDown) || (e.shiftKey && !shiftDown);
    const down = (e: PointerEvent) => {
      if (e.button === 2) return; // right-click opens the context menu (see `ctx`)
      shiftDown = e.shiftKey;
      altDown = e.altKey;
      const { sx, sy } = local(e);
      engineRef.current?.unlock();
      if (sy < RULER) {
        if (sx < GUTTER) return;
        // drag on the ruler = select a time range (grab an edge of the existing one to resize it); a click seeks, Shift+click clears
        const at = Math.max(0, snap(tickAt(sx), e.altKey));
        drag = { mode: "loopr", t0: rangeAnchor(store.loopRange, at, store.view.ppt), moved: false, seekTo: at, shift: e.shiftKey };
        el.setPointerCapture(e.pointerId);
        return;
      }
      const i = laneAt(sy);
      const t = store.project.tracks[i];
      if (!t) return;
      if (sx < GUTTER) {
        // header: just select the track (mute / solo / hide live in the track list)
        store.setActive(t.id);
        return;
      }
      if (t.hidden) return void store.setActive(t.id);
      el.setPointerCapture(e.pointerId);
      const tick = tickAt(sx);

      store.arrFocus = true;
      const itemHere = !!t.items?.some((x) => tick >= x.tick && tick <= x.tick + x.len);
      if (t.clips?.length) {
        const clips = audioClips(t);
        const eff = withCrossfades(clips, tpsOf);
        let hit: { c: Clip; part: Part } | null = null;
        for (let k = clips.length - 1; k >= 0 && !hit; k--) {
          const { x0, x1 } = clipRect(t, clips[k]);
          if (sx < x0 - 2 || sx > x1 + 2) continue;
          const w = Math.min(EDGE, (x1 - x0) / 3);
          const tps = tpsOf(clips[k]);
          const fh = store.clipSel.has(clips[k].id) ? fadeHit(sx, sy - laneTop(i), x0, x1, eff[k].fadeIn * tps * store.view.ppt, eff[k].fadeOut * tps * store.view.ppt) : null;
          hit = { c: clips[k], part: fh ?? (sx <= x0 + w ? "l" : sx >= x1 - w ? "r" : "move") };
        }
        if (t.id !== store.activeTrack) store.setActive(t.id);
        if ((hit && !itemHere) || (e.altKey && !itemHere)) {
          store.begin();
          const list = store.clipsFor(t);
          if (hit && e.shiftKey) {
            if (store.clipSel.has(hit.c.id)) store.clipSel.delete(hit.c.id);
            else store.clipSel.add(hit.c.id);
          } else if (hit && !store.clipSel.has(hit.c.id)) store.clipSel = new Set([hit.c.id]);
          store.emit("project");
          // Alt-drag on a clip slips its content (the clip stays, the audio inside moves); Alt on empty lane space moves every clip of the track
          const slip = e.altKey && !!hit;
          const all = e.altKey && !hit;
          const ids = all ? new Set(list.map((c) => c.id)) : new Set([...store.clipSel].filter((id) => list.some((c) => c.id === id)));
          const orig = new Map<number, Clip>();
          for (const c of list) if (ids.has(c.id)) orig.set(c.id, { ...c });
          drag = { mode: "clip", track: t, part: slip ? "slip" : all ? "move" : (hit?.part ?? "move"), ref: hit?.c.id ?? [...orig.keys()][0], orig, tick0: tick, y0: sy, moved: false };
          return;
        }
      }

      // MIDI item: click selects it (and its notes), drag moves, edges trim, top corners are fade handles, Ctrl-drag copies
      if (t.id !== store.activeTrack) store.setActive(t.id);
      const inItem = (it: Item) => tick >= it.tick && tick <= it.tick + it.len;
      if (!t.items) {
        // implicit phrases: only turn them into real items when one was actually hit
        const gap = barTicks(store.project);
        if (regionsOf(t, gap).some((r) => tick >= r.t0 && tick <= r.t1)) store.itemsFor(t);
      }
      const ppt = store.view.ppt;
      const list = t.items ?? [];
      const it = [...list].reverse().find(inItem);
      if (!it) {
        // Ctrl-drag on empty lane space draws a new item (Ctrl-click: one bar), snapped to the grid
        if (e.ctrlKey || e.metaKey) {
          const t0 = Math.max(0, snap(tick, false));
          drag = { mode: "draw", track: t, t0, t1: t0 };
          sig = "";
          return;
        }
        if (!e.shiftKey) {
          store.itemSel.clear();
          store.selection.clear();
          store.clipSel.clear();
        }
        store.emit("project");
        return;
      }
      const x0 = xOf(it.tick);
      const x1 = xOf(it.tick + it.len);
      const w = Math.min(EDGE, (x1 - x0) / 3);
      const fh = store.itemSel.has(it.id) ? fadeHit(sx, sy - laneTop(i), x0, x1, it.fadeIn * ppt, it.fadeOut * ppt) : null;
      const part: Part = fh ?? (sx <= x0 + w ? "l" : sx >= x1 - w ? "r" : "move");
      // selecting an item never selects its notes (DAW behaviour): notes stay unselected until picked in the roll
      const wasSel = store.itemSel.has(it.id);
      if (e.shiftKey) {
        if (wasSel) store.itemSel.delete(it.id);
        else store.itemSel.add(it.id);
      } else if (!wasSel) store.itemSel = new Set([it.id]);
      const selectNotes = () => {
        store.selection = new Set();
      };
      if (!wasSel || e.shiftKey) selectNotes();
      store.emit("project");
      store.begin();
      let ids = new Set(store.itemSel);
      let refId = it.id;
      if (part === "move" && (e.ctrlKey || e.metaKey)) {
        // copy: the originals stay, the copies are what gets dragged
        const made: Item[] = [];
        for (const x of list.filter((y) => ids.has(y.id))) {
          const c: Item = { ...x, id: newId() };
          if (x.id === it.id) refId = c.id;
          for (const n of store.notesOf(t, x)) t.notes.push({ ...n, id: newId(), item: c.id });
          made.push(c);
        }
        list.push(...made);
        store.itemSel = new Set(made.map((m) => m.id));
        ids = new Set(store.itemSel);
        store.sort();
        selectNotes();
      }
      const orig = new Map<number, Item>();
      const noteOrig = new Map<number, number>();
      for (const x of list) {
        if (!ids.has(x.id)) continue;
        orig.set(x.id, { ...x });
        if (part === "move") for (const n of store.notesOf(t, x)) noteOrig.set(n.id, n.tick);
      }
      drag = { mode: "item", track: t, part, ref: refId, orig, noteOrig, tick0: tick, y0: sy, moved: false };
    };

    /** Right-click: select what is under the pointer, then open the menu (clip / item actions first, track actions after). */
    const ctx = (e: MouseEvent) => {
      e.preventDefault();
      const { sx, sy } = local(e);
      if (sy < RULER) return;
      const t = store.project.tracks[laneAt(sy)];
      if (!t) return;
      const eng = engineRef.current;
      const tick = Math.max(0, snap(tickAt(sx), false));
      const head = () => eng?.tick() ?? 0;
      let pre: MenuItem[] = [];
      store.setActive(t.id);
      if (sx >= GUTTER && !t.hidden) {
        store.arrFocus = true;
        const clips = audioClips(t);
        let hit: Clip | null = null;
        for (let k = clips.length - 1; k >= 0 && !hit; k--) {
          const { x0, x1 } = clipRect(t, clips[k]);
          if (sx >= x0 && sx <= x1) hit = clips[k];
        }
        const it = [...(t.items ?? [])].reverse().find((x) => tick >= x.tick && tick <= x.tick + x.len);
        if (it && !hit) {
          if (!store.itemSel.has(it.id)) {
            store.itemSel = new Set([it.id]);
            store.emit("project");
          }
          pre = midiItemMenu(store, head());
        } else if (hit || clips.length) {
          if (hit && !store.clipSel.has(hit.id)) {
            store.clipSel = new Set([hit.id]);
            store.emit("project");
          }
          pre = audioClipMenu(store, t, hit, tick, head());
        }
      }
      store.contextMenu?.(e.clientX, e.clientY, t.id, pre);
    };

    /** While a clip / item is being moved, the track whose lane the pointer is over (the drop target). */
    const trackUnder = (sy: number) => {
      const tracks = store.project.tracks;
      return tracks[Math.max(0, Math.min(tracks.length - 1, laneAt(sy)))];
    };

    const move = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      if (drag && (drag.mode === "clip" || drag.mode === "item") && drag.part === "move" && drag.moved) {
        const under = trackUnder(sy);
        const dest = under && under.id !== drag.track.id ? under : undefined;
        if (dest?.id !== drag.dest?.id) {
          drag.dest = dest;
          sig = "";
        }
      }
      if (!drag) {
        if (sy < RULER || sx < GUTTER) return void (el.style.cursor = sy < RULER && sx >= GUTTER ? "col-resize" : "default");
        const t = store.project.tracks[laneAt(sy)];
        let cur = "default";
        if (t?.clips?.length) {
          for (const c of audioClips(t)) {
            const { x0, x1 } = clipRect(t, c);
            if (sx < x0 - 2 || sx > x1 + 2) continue;
            const w = Math.min(EDGE, (x1 - x0) / 3);
            cur = sx <= x0 + w || sx >= x1 - w ? "ew-resize" : "grab";
          }
        }
        if (t && cur === "default") {
          const tick = tickAt(sx);
          const box = t.items ? t.items.find((x) => tick >= x.tick && tick <= x.tick + x.len) : regionsOf(t, barTicks(store.project)).find((r) => tick >= r.t0 && tick <= r.t1);
          if (box) {
            const b0 = "tick" in box ? box.tick : box.t0;
            const b1 = "tick" in box ? box.tick + box.len : box.t1;
            const x0 = xOf(b0);
            const x1 = xOf(b1);
            const w = Math.min(EDGE, (x1 - x0) / 3);
            cur = sx <= x0 + w || sx >= x1 - w ? "ew-resize" : "grab";
          }
        }
        el.style.cursor = cur;
        return;
      }
      const d = drag;
      if (d.mode === "loopr") {
        const t1 = Math.max(0, snap(tickAt(sx), free(e)));
        if (!d.moved && Math.abs(t1 - d.t0) * store.view.ppt < 3) return;
        d.moved = true;
        store.setLoopRange({ from: Math.min(d.t0, t1), to: Math.max(d.t0, t1) });
        sig = "";
        return;
      }
      if (d.mode === "scrub") return void engineRef.current?.seek(Math.max(0, snap(tickAt(sx), free(e))));
      if (d.mode === "draw") {
        d.t1 = Math.max(0, snap(tickAt(sx), free(e)));
        sig = "";
        return;
      }
      if (d.mode === "item") {
        const items = d.track.items;
        const o0 = d.orig.get(d.ref);
        if (!items || !o0) return;
        if (!d.moved && Math.abs(tickAt(sx) - d.tick0) * store.view.ppt < 3 && !(d.part === "move" && Math.abs(sy - d.y0) >= 5)) return;
        d.moved = true;
        const it = items.find((x) => x.id === d.ref)!;
        const here = tickAt(sx);
        const minLen = Math.max(1, gridT());
        const mine = store.notesOf(d.track, items.find((x) => x.id === d.ref)!);
        const first = mine.length ? Math.min(...mine.map((n) => n.tick)) : Infinity;
        if (d.part === "move") {
          let dt = snap(o0.tick + (here - d.tick0), free(e)) - o0.tick;
          dt = Math.max(dt, -Math.min(...[...d.orig.values()].map((x) => x.tick)));
          for (const x of items) {
            const o = d.orig.get(x.id);
            if (o) x.tick = o.tick + dt;
          }
          for (const n of d.track.notes) {
            const o = d.noteOrig.get(n.id);
            if (o !== undefined) n.tick = o + dt;
          }
        } else if (d.part === "l") {
          const tk = clamp(snap(here, free(e)), 0, Math.min(first, o0.tick + o0.len - minLen));
          it.src = srcLen(o0) - (tk - o0.tick); // the content keeps its place: it only loses what the left edge passed (nothing: it stops at the first note)
          it.tick = tk;
          it.len = o0.tick + o0.len - tk;
          it.fit = false;
        } else if (d.part === "r") {
          // free resize: shorter keeps the notes (silent until stretched again), longer repeats the content from the start
          const hi = totalTicks(store.project) + barTicks(store.project) * 8;
          const end = clamp(snap(here, free(e)), o0.tick + minLen, Math.max(hi, o0.tick + minLen));
          // hold Ctrl (or Cmd) to really extend the item: its content grows to the new length (empty room, no repeats); without it the content loops
          it.src = e.ctrlKey || e.metaKey ? Math.max(srcLen(o0), end - o0.tick) : srcLen(o0);
          store.resizeItem(d.track, it, end - o0.tick);
          it.fit = false;
        } else if (d.part === "fi") {
          it.fadeIn = clamp(snap(here, free(e)) - o0.tick, 0, it.len - it.fadeOut);
        } else {
          it.fadeOut = clamp(o0.tick + o0.len - snap(here, free(e)), 0, it.len - it.fadeIn);
        }
        store.emit("project");
        return;
      }
      if (d.mode === "clip") {
        const clips = d.track.clips;
        const o0 = d.orig.get(d.ref);
        if (!clips || !o0) return;
        if (!d.moved && Math.abs(tickAt(sx) - d.tick0) * store.view.ppt < 3 && !(d.part === "move" && Math.abs(sy - d.y0) >= 5)) return;
        d.moved = true;
        const tps0 = tpsOf(o0);
        if (d.part === "fi" || d.part === "fo") {
          const c = clips.find((x) => x.id === d.ref);
          if (!c) return;
          const here = snap(tickAt(sx), free(e, false)) - (d.part === "fi" ? o0.tick : o0.tick + o0.len * tps0);
          if (d.part === "fi") c.fadeIn = clamp(here / tps0, 0, o0.len - c.fadeOut);
          else c.fadeOut = clamp(-here / tps0, 0, o0.len - c.fadeIn);
          store.emit("project");
          return;
        }
        if (d.part === "slip") {
          // slip edit: the clip keeps its place and length, the audio inside it slides (dragging right shows earlier audio)
          const shift = snap(tickAt(sx) - d.tick0, free(e, false));
          for (const c of clips) {
            const o = d.orig.get(c.id);
            if (!o) continue;
            const dur = audioData.get(o.src)?.buffer.duration ?? o.off + o.len;
            c.off = clamp(o.off - shift / tpsOf(o), 0, Math.max(0, dur - o.len));
          }
          store.emit("project");
          return;
        }
        const edge0 = d.part === "r" ? o0.tick + o0.len * tps0 : o0.tick;
        const dt = snap(edge0 + (tickAt(sx) - d.tick0), free(e, false)) - edge0;
        for (const c of clips) {
          const o = d.orig.get(c.id);
          if (!o) continue;
          const tps = tpsOf(o);
          if (d.part === "move") c.tick = o.tick + dt;
          else if (d.part === "l") {
            const ds = Math.max(-o.off, Math.min(o.len - 0.02, dt / tps));
            c.tick = o.tick + ds * tps;
            c.off = o.off + ds;
            c.len = o.len - ds;
          } else c.len = Math.max(0.02, Math.min((audioData.get(o.src)?.buffer.duration ?? o.off + o.len) - o.off, o.len + dt / tps));
        }
        if (d.part === "move") {
          const lowest = Math.min(...clips.filter((c) => d.orig.has(c.id)).map((c) => c.tick));
          if (lowest < 0) for (const c of clips) if (d.orig.has(c.id)) c.tick -= lowest;
        }
        store.emit("project");
      }
    };

    const up = () => {
      const d = drag;
      drag = null;
      if (!d || d.mode === "scrub") return;
      if (d.mode === "loopr") {
        if (!d.moved) {
          if (d.shift) store.setLoopRange(null);
          else engineRef.current?.seek(d.seekTo);
        }
        sig = "";
        return;
      }
      if (d.mode === "draw") {
        const start = Math.min(d.t0, d.t1);
        const len = Math.abs(d.t1 - d.t0) < gridT() ? barTicks(store.project) : Math.abs(d.t1 - d.t0);
        const made = store.addItemAt(d.track, start, len);
        if (!made) store.toast("There is already an item there.", 2000);
        sig = "";
        return;
      }
      if (d.mode === "clip") {
        d.track.clips?.sort((x, y) => x.tick - y.tick);
        if (d.dest && d.moved && d.part === "move") store.moveClipsTo(d.track, new Set(d.orig.keys()), d.dest);
      } else {
        const items = d.track.items;
        // items may overlap (as in Reaper); dropped on another lane they change track together with their notes
        if (items && d.part === "move" && d.moved && d.dest) store.moveItemsTo(d.track, new Set(d.orig.keys()), d.dest);
        store.sort();
      }
      store.end();
      store.emit("project");
    };

    const wheel = (e: WheelEvent) => {
      const { sx, sy } = local(e);
      e.preventDefault();
      if (e.ctrlKey) {
        store.view.zoomH?.(Math.exp(-e.deltaY * 0.0015), Math.max(sx, GUTTER));
      } else if (e.altKey) {
        lane = Math.max(LANE_MIN, Math.min(LANE_MAX, lane * Math.exp(-e.deltaY * 0.0015)));
        scrollY = Math.min(scrollY, maxScroll());
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        store.view.scrollTo?.(store.view.x + (e.deltaX || e.deltaY));
      } else if (sy > RULER) {
        scrollY = Math.max(0, Math.min(maxScroll(), scrollY + e.deltaY));
      }
      syncList();
      sig = "";
    };

    const dbl = (e: MouseEvent) => {
      // double-click a lane: make it the active track and (for a MIDI item) frame it in the piano roll
      const { sx, sy } = local(e);
      const t = store.project.tracks[laneAt(sy)];
      if (!t || sx < GUTTER || sy < RULER) return;
      store.setActive(t.id);
      const tick = tickAt(sx);
      let start: number | undefined;
      const overClip = audioClips(t).some((c) => {
        const { x0, x1 } = clipRect(t, c);
        return sx >= x0 && sx <= x1;
      });
      if (!overClip) {
        const hit = t.items ? t.items.find((x) => tick >= x.tick && tick <= x.tick + x.len) : undefined;
        const reg = t.items ? undefined : regionsOf(t, barTicks(store.project)).find((r) => tick >= r.t0 && tick <= r.t1);
        // double-click on empty space in a MIDI lane makes a new (empty) item there
        // Reaper: the new item starts at the grid-snapped click position (not forced to a bar line) and is one bar long
        start = hit?.tick ?? reg?.t0 ?? store.addItemAt(t, Math.max(0, snap(tick, false)), barTicks(store.project))?.tick;
      }
      if (start !== undefined) store.view.scrollTo?.(Math.max(0, start * store.view.ppt - 24));
      onOpen();
    };

    const sigOf = () => {
      const tick = engineRef.current?.tick() ?? 0;
      return `${store.version}|${store.view.x}|${store.view.ppt}|${scrollY}|${lane}|${W}x${H}|${Math.round(tick * store.view.ppt)}|${store.activeTrack}|${store.drawn}|${store.loopRange ? store.loopRange.from + "-" + store.loopRange.to : ""}|${store.loop}|${store.loopSel}`;
    };
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const s = sigOf();
      if (s === sig) return;
      sig = s;
      draw();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("dblclick", dbl);
    el.addEventListener("contextmenu", ctx);
    // an audio file dropped on a lane becomes a clip on that track, at the pointer
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const drop = (e: DragEvent) => {
      const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|flac|opus)$/i.test(x.name));
      if (!f) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const t = store.project.tracks[laneAt(e.clientY - r.top)];
      const tick = Math.max(0, snap(tickAt(e.clientX - r.left), false));
      void addAudioTrack(store, f, t && e.clientX - r.left >= GUTTER ? t : null, t ? tick : 0);
    };
    el.addEventListener("dragover", over);
    el.addEventListener("drop", drop);
    store.setScrollLanes((dy: number) => {
      scrollY = Math.max(0, Math.min(maxScroll(), scrollY + dy));
      syncList();
      sig = "";
    });
    resize();
    syncList();
    raf = requestAnimationFrame(frame);
    return () => {
      store.setScrollLanes(undefined);
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("dblclick", dbl);
      el.removeEventListener("contextmenu", ctx);
      el.removeEventListener("dragover", over);
      el.removeEventListener("drop", drop);
    };
  }, [store, engineRef, onOpen]);

  return (
    <div className="cp-arrange" ref={box} role="application" aria-label="Arrangement: all tracks on one timeline">
      <canvas ref={canvas} className="cp-arrange-cv" />
    </div>
  );
}
