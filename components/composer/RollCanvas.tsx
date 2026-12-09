"use client";

import { P } from "./theme";
import { subscribeLook } from "@/lib/look";
import { DRUM_KEY_LABEL, pitchKeyLabel } from "./keys";
import { useEffect, useRef, type RefObject } from "react";
import { pitchOfRow, rowCount, rowOfPitch } from "./actions";
import type { Engine } from "./engine";
import { PEAK_CHUNK, audioData } from "./audio";
import { SOUND_ICON, drawIcon } from "./icons";
import { GUTTER, drumRows, srcLen, barTicks, beatTicks, gridTicks, isBlack, type Clip, lengthLabel, newId, noteName, ticksLabel, ticksPerSec, totalTicks, type Note } from "./model";
import { rangeAnchor } from "./rangesel";
import { hasScale, inScale, snapToScale } from "./scales";
import type { Store } from "./store";

const RULER = 26;
const EDGE = 9; // px of a note's right side that grabs for resizing
const EDGE_OUT = 6; // px past a note's end that still grab its right edge (resize)
const PAD = 3; // px of slack around a note's left / right end when grabbing it (touchpads and thin notes are hard to hit exactly)
const DRAG_PX = 2; // movement before a click on a note turns into a drag
const DRUM_ROW_H = 30;

type Drag =
  | { mode: "move" | "resize"; startTick: number; startRow: number; orig: Map<number, Note>; ref: Note; moved: boolean }
  | { mode: "create"; note: Note; x0: number; moved: boolean }
  | { mode: "marquee"; t0: number; r0: number; t1: number; r1: number; additive: boolean }
  | { mode: "erase" }
  | { mode: "scrub" }
  | { mode: "range"; t0: number; moved: boolean; seekTo: number; shift: boolean }
  | { mode: "clip"; part: "move" | "l" | "r"; ref: number; orig: Map<number, Clip>; tick0: number; moved: boolean }
  | { mode: "pan"; x0: number; y0: number; sl: number; st: number };

/**
 * The piano roll. Same architecture as the Looper: all interactive state lives in the effect's
 * closure and a single rAF loop repaints a viewport-sized canvas only when something is dirty, so
 * React never re-renders during drags or playback. Scrolling is a native overflow:auto scroller
 * (an empty spacer gives it extent); the canvas and playhead overlay it with pointer-events:none.
 */
export default function RollCanvas({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const scroller = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sc = scroller.current!;
    const sp = spacer.current!;
    const cv = canvas.current!;
    const ph = head.current!;
    const g = cv.getContext("2d")!;

    let ppt = 0.12; // px per tick
    let rowH = 16;
    let W = 0;
    let H = 0;
    let dirty = true;
    // Free movement: Alt (not when it already meant "whole song" at the start) or Shift pressed *after* the drag began bypasses
    // snapping for as long as it is held. Shift held at the start is the multi-select modifier and doesn't count.
    let shiftDown = false;
    let altDown = false;
    const free = (e: { altKey: boolean; shiftKey: boolean }, altOk = true) => (altOk ? e.altKey : e.altKey && !altDown) || (e.shiftKey && !shiftDown);
    let seenHeld = -1; // store.heldRev as last painted: keyboard-player keys light up the rows
    let drag: Drag | null = null;
    let trackKey = "";
    let shownX = NaN;
    let cursor = "";
    // where the mouse hovers, for the ghost note that previews the length you are about to add
    let hover: { sx: number; sy: number; alt: boolean } | null = null;
    let ghostKey = "";
    // touch: two fingers pinch-zoom and pan; one finger edits like the mouse
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; ppt: number; tick: number; my: number; st: number } | null = null;
    const pinchGeom = () => {
      const [a, b] = [...touches.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    };

    const kind = () => store.track.kind;
    const rH = () => (kind() === "drums" ? DRUM_ROW_H : rowH);
    const gridT = () => gridTicks(store.project, store.gridDiv);
    /** With scale lock on, pull a pitch to the nearest note of the project scale. */
    /** Where a new note would start for a click at x: on the grid when snapping (Alt bypasses). */
    const placeTick = (sx: number, alt: boolean) => Math.max(0, store.snap && !alt ? Math.floor(tickAt(sx) / gridT()) * gridT() : Math.round(tickAt(sx)));
    /** The ghost note under the cursor (start tick + row), or null when a click there would not add one. */
    const ghostAt = (): { tick: number; row: number } | null => {
      if (!hover || drag || store.tool !== "draw" || store.track.hidden) return null;
      const { sx, sy, alt } = hover;
      if (sx < GUTTER || sx > W || sy < RULER) return null;
      const row = Math.floor(rowAt(sy));
      if (row < 0 || row >= rowCount(kind()) || noteAt(sx, sy)) return null;
      return { tick: placeTick(sx, alt), row };
    };
    const lockPitch = (pt: number) => (store.lock && kind() !== "drums" && hasScale(store.project) ? snapToScale(store.project, pt) : pt);
    const snapT = (t: number, off: boolean) => (store.snap && !off ? Math.round(t / gridT()) * gridT() : Math.round(t));
    const xOf = (t: number) => GUTTER + t * ppt - sc.scrollLeft;
    const yOf = (row: number) => RULER + row * rH() - sc.scrollTop;
    const tickAt = (sx: number) => (sx - GUTTER + sc.scrollLeft) / ppt;
    const rowAt = (sy: number) => (sy - RULER + sc.scrollTop) / rH();

    let size = "";
    const layout = () => {
      const w = `${GUTTER + totalTicks(store.project) * ppt + 240}px`;
      const h = `${RULER + rowCount(kind()) * rH()}px`;
      if (w + h !== size) {
        size = w + h;
        sp.style.width = w;
        sp.style.height = h;
      }
      dirty = true;
    };

    // Setting cv.width / height clears the canvas, and ResizeObserver runs after this frame's rAF but before paint, so a
    // resize that only marked the canvas dirty showed one blank frame (the "flicker" when panels open / the splitter
    // drags). Skip it when nothing changed, otherwise repaint right here, before the browser paints.
    const resize = () => {
      const w = sc.clientWidth;
      const h = sc.clientHeight;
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
      layout(); // audio rows are as tall as the viewport
      draw();
      dirty = false;
    };

    const centerOn = (pitch: number) => {
      sc.scrollTop = Math.max(0, RULER + rowOfPitch(kind(), pitch) * rH() - H / 2);
    };

    // ---- hit testing ----
    const noteAt = (sx: number, sy: number): { note: Note; edge: boolean } | null => {
      const ns = store.track.hidden ? [] : store.scopeNotes();
      const k = kind();
      // thin rows (zoomed out / Fit) are hard to hit with a touchpad: a second pass accepts a few px above / below the row
      for (const slack of rH() < 12 ? [0, 3] : [0]) {
        for (let i = ns.length - 1; i >= 0; i--) {
          const n = ns[i];
          const row = rowOfPitch(k, n.pitch);
          if (row < 0) continue;
          const x = xOf(n.tick);
          const w = Math.max(n.dur * ppt, 4);
          const y = yOf(row);
          if (sx < x - PAD || sx > x + w + EDGE_OUT || sy < y - slack || sy >= y + rH() + slack) continue;
          // the right edge resizes: the last ~40% of a short note (max EDGE px) plus a few px just past its end, so even a 1/32 note at the
          // default zoom can be grabbed for resizing without pixel hunting; the left part always moves it
          const zone = Math.min(EDGE, Math.max(3, w * 0.4));
          return { note: n, edge: sx > x + w - zone };
        }
      }
      return null;
    };

    const setCursor = (c: string) => {
      if (c !== cursor) sc.style.cursor = cursor = c;
    };

    // ---- drawing ----
    /** a small key-cap with the computer key's letter (keyboard player), drawn at the right end of a gutter row */
    const keyChip = (label: string | undefined, cx: number, cy: number, lit: boolean, dark = false) => {
      if (!label) return;
      g.save();
      g.textAlign = "center";
      g.fillStyle = lit ? "rgba(27,19,0,0.18)" : dark ? P.line : P.line2;
      g.fillRect(cx - 7, cy - 7, 14, 14);
      g.fillStyle = lit ? P.ink : P.text;
      g.fillText(label, cx, cy + 0.5);
      g.restore();
    };
    const draw = () => {
      const p = store.project;
      const k = kind();
      const rh = rH();
      const total = totalTicks(p);
      const bt = beatTicks(p);
      const bar = barTicks(p);
      const gt = gridT();
      const sl = sc.scrollLeft;
      const t0 = sl / ppt;
      const t1 = t0 + (W - GUTTER) / ppt;
      const r0 = Math.max(0, Math.floor((sc.scrollTop - 0) / rh));
      const r1 = Math.min(rowCount(k) - 1, Math.ceil((sc.scrollTop + H - RULER) / rh));

      g.fillStyle = P.bg;
      g.fillRect(0, 0, W, H);

      // rows
      const reachLo = 12 * (store.keys.oct + 1);
      const reachHi = reachLo + 28;
      for (let r = r0; r <= r1; r++) {
        const y = yOf(r);
        const pitch = pitchOfRow(k, r);
        if (k !== "drums" && hasScale(p)) {
          // key highlighting: root rows tinted, out-of-scale rows dimmed, in-scale rows left bright
          const root = pitch % 12 === p.key;
          if (root || !inScale(p, pitch)) {
            g.fillStyle = root ? "#1b2c2d" : P.deep;
            g.fillRect(GUTTER, y, W - GUTTER, rh);
          }
        } else if (k === "drums" ? r % 2 === 1 : isBlack(pitch)) {
          g.fillStyle = P.panel;
          g.fillRect(GUTTER, y, W - GUTTER, rh);
        }
        // keyboard player: the pitches the computer keys reach right now (lower row up to the upper row's last key) get a faint amber band
        if (k !== "drums" && store.keys.on && pitch >= reachLo && pitch <= reachHi) {
          g.fillStyle = `rgba(${P.acc},0.05)`;
          g.fillRect(GUTTER, y, W - GUTTER, rh);
        }
        if (store.held.has(pitch)) {
          g.fillStyle = `rgba(${P.acc},0.18)`;
          g.fillRect(GUTTER, y, W - GUTTER, rh);
        }
      }
      g.lineWidth = 1;
      g.beginPath();
      g.strokeStyle = P.raised;
      for (let r = r0; r <= r1 + 1; r++) {
        const y = Math.round(yOf(r)) + 0.5;
        g.moveTo(GUTTER, y);
        g.lineTo(W, y);
      }
      g.stroke();
      if (k !== "drums") {
        // octave boundaries: a slightly stronger line under every C (the next octave starts there), with a soft band behind its name
        g.strokeStyle = `rgba(${P.mut},0.28)`;
        g.beginPath();
        for (let r = r0; r <= r1; r++) {
          if (pitchOfRow(k, r) % 12 !== 0) continue;
          const y = Math.round(yOf(r) + rh) + 0.5;
          g.moveTo(0, y);
          g.lineTo(W, y);
        }
        g.stroke();
      }
      if (k !== "drums") {
        g.beginPath();
        g.strokeStyle = P.line;
        for (let r = r0; r <= r1; r++) {
          if (pitchOfRow(k, r) % 12 === 0) {
            const y = Math.round(yOf(r + 1)) + 0.5;
            g.moveTo(GUTTER, y);
            g.lineTo(W, y);
          }
        }
        g.stroke();
      }

      // beyond the project end
      const endX = xOf(total);
      if (endX < W) {
        g.fillStyle = "rgba(0,0,0,.35)";
        g.fillRect(Math.max(GUTTER, endX), RULER, W, H);
      }

      // vertical grid: grid subdivisions < beats < bars (thin out when too dense)
      const level = (step: number, color: string, minPx: number) => {
        if (step * ppt < minPx) return;
        g.beginPath();
        g.strokeStyle = color;
        for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
          if (t < 0) continue;
          const x = Math.round(xOf(t)) + 0.5;
          if (x < GUTTER) continue;
          g.moveTo(x, RULER);
          g.lineTo(x, H);
        }
        g.stroke();
      };
      if (gt < bt) level(gt, P.panel, 7);
      level(bt, P.line, 6);
      level(bar, P.line2, 3);

      // audio clips: faint waveform ghosts behind the notes (editing them happens in the arrangement); the selected track's are stronger
      g.save();
      g.beginPath();
      g.rect(GUTTER, RULER, W - GUTTER, H - RULER);
      g.clip();
      for (const t of p.tracks) {
        if (!t.clips?.length || t.hidden) continue;
        const isActive = t.id === store.activeTrack;
        const mid = RULER + (H - RULER) / 2;
        const amp = ((H - RULER) / 2) * 0.92;
        for (const c of t.clips) {
          const src = p.sources?.[c.src];
          const data = audioData.get(c.src);
          if (!src || !data) continue;
          const tps = ticksPerSec(src);
          const chunksPerSec = data.buffer.sampleRate / PEAK_CHUNK;
          const pk = data.peaks;
          const x0 = xOf(c.tick);
          const x1 = xOf(c.tick + c.len * tps);
          if (x1 < GUTTER || x0 > W) continue;
          g.globalAlpha = isActive ? 0.1 : 0.04;
          g.fillStyle = isActive ? t.color : P.dim;
          g.fillRect(x0, RULER, x1 - x0, H - RULER);
          g.globalAlpha = isActive ? 0.4 : t.mute ? 0.04 : 0.12;
          for (let x = Math.max(GUTTER, Math.floor(x0)); x < Math.min(W, x1); x++) {
            const ca = (c.off + (tickAt(x) - c.tick) / tps) * chunksPerSec;
            const cb = (c.off + (tickAt(x + 1) - c.tick) / tps) * chunksPerSec;
            if (cb < 0 || ca >= pk.length / 2) continue;
            const i0 = Math.max(0, Math.floor(ca));
            const i1 = Math.min(pk.length / 2 - 1, Math.max(i0, Math.ceil(cb) - 1));
            const step = Math.max(1, Math.floor((i1 - i0) / 48)); // cap work per column when zoomed far out
            let lo = 0;
            let hi = 0;
            for (let i = i0; i <= i1; i += step) {
              if (pk[i * 2] < lo) lo = pk[i * 2];
              if (pk[i * 2 + 1] > hi) hi = pk[i * 2 + 1];
            }
            const rel = (tickAt(x) - c.tick) / tps;
            const fadeMul = Math.min(1, c.fadeIn > 0 ? rel / c.fadeIn : 1, c.fadeOut > 0 ? (c.len - rel) / c.fadeOut : 1) * c.gain;
            const k = amp * Math.max(0, fadeMul);
            g.fillRect(x, mid - hi * k, 1, Math.max(1, (hi - lo) * k));
          }
        }
        g.globalAlpha = 1;
      }
      g.restore();

      // notes
      g.save();
      g.beginPath();
      g.rect(GUTTER, RULER, W - GUTTER, H - RULER);
      g.clip();
      // the item(s) being edited: everything outside them is dimmed, and the part of the content that is not played is hatched
      const focus0 = store.focusItems();
      if (focus0.length) {
        const spans = focus0.map((i) => [xOf(i.tick), xOf(i.tick + i.len)] as const).sort((a, b) => a[0] - b[0]);
        g.fillStyle = "rgba(6,7,10,0)"; // no shading outside the item any more (the roll shows the whole track)
        let cursor = GUTTER;
        for (const [a0, a1] of spans) {
          if (a0 > cursor) g.fillRect(cursor, RULER, a0 - cursor, H - RULER);
          cursor = Math.max(cursor, a1);
        }
        if (cursor < W) g.fillRect(cursor, RULER, W - cursor, H - RULER);
      }
      const active = store.track;
      const draws = (n: Note, rowK: string, color: string, alpha: number, sel: boolean) => {
        const row = rowOfPitch(rowK, n.pitch);
        if (row < 0) return;
        const x = xOf(n.tick);
        const w = Math.max(n.dur * ppt, 3);
        if (x + w < GUTTER || x > W) return;
        const y = yOf(row);
        if (y + rh < RULER || y > H) return;
        g.globalAlpha = alpha;
        g.fillStyle = color;
        g.beginPath();
        g.roundRect(x, y + 1, w - 1, rh - 2, 3);
        g.fill();
        if (n.glide && w > 14) {
          // small arrow at the end: this note slides into the next one
          g.globalAlpha = 1;
          g.fillStyle = "#fff";
          g.beginPath();
          g.moveTo(x + w - 10, y + rh / 2 - 4);
          g.lineTo(x + w - 3, y + rh / 2);
          g.lineTo(x + w - 10, y + rh / 2 + 4);
          g.fill();
          g.globalAlpha = alpha;
        }
        if (n.pm && w > 8) {
          // palm mute: "P.M." dot on the note
          g.globalAlpha = 1;
          g.fillStyle = "#fff";
          g.beginPath();
          g.arc(x + 5, y + 4, 1.8, 0, Math.PI * 2);
          g.fill();
          g.globalAlpha = alpha;
        }
        if ((n.bend || n.vib) && w > 14) {
          // bend: its curve across the note (one row tall = 2 semitones); vibrato: a small wave along the bottom
          g.globalAlpha = 1;
          g.strokeStyle = "#fff";
          g.lineWidth = 1.5;
          g.beginPath();
          if (n.bend) {
            const base = y + rh - 3;
            const pts = n.bend[0].t > 0 ? [{ t: 0, semis: 0 }, ...n.bend] : n.bend;
            let py = base;
            pts.forEach((b, i) => {
              const px = x + 2 + b.t * (w - 6);
              py = base - Math.max(0, Math.min(1, b.semis / 2)) * (rh - 6);
              if (i) g.lineTo(px, py);
              else g.moveTo(px, py);
            });
            g.lineTo(x + w - 4, py); // the last value holds to the end of the note
          }
          g.stroke();
          if (n.vib) {
            g.beginPath();
            for (let px = x + 3; px < x + w - 3; px += 2) {
              const py = y + rh - 4 + Math.sin((px - x) * 0.9) * 1.5;
              if (px === x + 3) g.moveTo(px, py);
              else g.lineTo(px, py);
            }
            g.stroke();
          }
          g.lineWidth = 1;
          g.globalAlpha = alpha;
        }
        if (sel) {
          g.globalAlpha = 1;
          g.strokeStyle = "#fff";
          g.lineWidth = 1.5;
          g.stroke();
          g.lineWidth = 1;
        }
      };
      for (const t of p.tracks) {
        if (t.id === active.id || t.kind === "drums" || k === "drums" || t.hidden) continue;
        for (const n of t.notes) draws(n, "melodic", t.color, 0.2, false);
      }
      const focus = store.focusItems();
      if (!active.hidden) {
        for (const n of store.scopeNotes()) {
          draws(n, k, active.color, 0.5 + (0.5 * n.vel) / 127, store.selection.has(n.id));
        }
        // looped items: the repeats of the content, faint and not editable (edit the first pass, or bake them into notes)
        for (const it of focus) {
          const s = srcLen(it);
          if (it.loop === false || it.len <= s || s <= 0) continue;
          const base = active.notes.filter((n) => n.tick >= it.tick && n.tick < it.tick + s);
          for (let kk = 1; it.tick + kk * s < it.tick + it.len && kk < 256; kk++) {
            if (it.tick + kk * s > t1 || it.tick + (kk + 1) * s < t0) continue;
            for (const n of base) if (n.tick + kk * s < it.tick + it.len) draws({ ...n, tick: n.tick + kk * s }, k, active.color, 0.3, false);
          }
        }
      }
      g.globalAlpha = 1;

      // ghost note: exactly what a click here would add (position, row, and the chosen length)
      const gh = ghostAt();
      if (gh) {
        const gx = xOf(gh.tick);
        const gw = Math.max(store.noteLen * ppt - 1, 3);
        const gy = yOf(gh.row) + 1;
        g.save();
        g.globalAlpha = 0.28;
        g.fillStyle = active.color;
        g.beginPath();
        g.roundRect(gx, gy, gw, rh - 2, 3);
        g.fill();
        g.globalAlpha = 0.95;
        g.strokeStyle = active.color;
        g.lineWidth = 1.5;
        g.setLineDash([4, 3]);
        g.stroke();
        g.setLineDash([]);
        g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
        g.textBaseline = "middle";
        g.fillStyle = "rgba(255,255,255,0.9)";
        const label = store.dawMode && store.lastLen ? ticksLabel(store.lastLen) : lengthLabel(store.noteDiv, store.triplet);
        g.fillText(label, gw > 62 ? gx + 6 : gx + gw + 6, gy + (rh - 2) / 2);
        g.restore();
      }

      if (drag?.mode === "marquee") {
        const x = xOf(Math.min(drag.t0, drag.t1));
        const y = yOf(Math.min(drag.r0, drag.r1));
        const w = Math.abs(drag.t1 - drag.t0) * ppt;
        const h = Math.abs(drag.r1 - drag.r0) * rh;
        g.fillStyle = "rgba(110,231,194,.12)";
        g.strokeStyle = "rgba(110,231,194,.8)";
        g.fillRect(x, y, w, h);
        g.strokeRect(x + 0.5, y + 0.5, w, h);
      }
      g.restore();

      if (active.hidden) {
        g.fillStyle = P.dim;
        g.font = "13px Inter, system-ui, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(store.project.tracks.length ? "This track is hidden on the roll (it still plays). Click its eye icon, or press H, to show it." : "Add a track to start writing notes.", GUTTER + (W - GUTTER) / 2, RULER + (H - RULER) / 2);
        g.textAlign = "left";
      }

      // gutter (keys / drum names)
      g.fillStyle = P.panel;
      g.fillRect(0, RULER, GUTTER, H);
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.textBaseline = "middle";
      for (let r = r0; r <= r1; r++) {
        const y = yOf(r);
        const pitch = pitchOfRow(k, r);
        const lit = store.held.has(pitch);
        if (k === "drums") {
          if (lit) {
            g.fillStyle = P.accent;
            g.fillRect(0, y, GUTTER, rh - 0.5);
          }
          g.fillStyle = lit ? P.ink : P.dim;
          const row = drumRows.list[r];
          const sound = row?.sound;
          if (sound) drawIcon(g, SOUND_ICON[sound], 7, y + rh / 2 - 9, 18, lit ? P.ink : P.text);
          g.fillStyle = lit ? P.ink : P.dim;
          g.fillText(row?.name ?? "", sound ? 31 : 8, y + rh / 2);
          if (store.keys.on) keyChip(DRUM_KEY_LABEL[pitch], GUTTER - 16, y + rh / 2, lit);
        } else {
          const blk = isBlack(pitch);
          g.fillStyle = lit ? P.accent : blk ? P.deep : P.line;
          g.fillRect(0, y, blk ? GUTTER - 18 : GUTTER, rh - 0.5);
          // every key is named (C's brighter) when the rows are tall enough to read; in keyboard-player mode a pressed key only lights up
          if (lit) {
            g.fillStyle = P.ink;
            g.fillText(noteName(pitch), 8, y + rh / 2);
          } else if (pitch % 12 === 0) {
            g.fillStyle = P.text;
            g.fillText(noteName(pitch), 8, y + rh / 2);
          } else if (rh >= 11) {
            g.fillStyle = blk ? P.dim : P.text;
            g.fillText(noteName(pitch), 8, y + rh / 2);
          }
          if (pitch % 12 === 0) {
            g.fillStyle = `rgba(${P.mut},0.45)`;
            g.fillRect(0, y + rh - 1, GUTTER, 1);
          }
          if (store.keys.on && rh >= 11) {
            const lab = pitchKeyLabel(pitch, reachLo);
            if (lab) keyChip(lab, blk ? GUTTER - 30 : GUTTER - 13, y + rh / 2, lit, blk);
          }
          if (store.keys.on) {
            if (pitch >= reachLo && pitch <= reachHi) {
              // reachable from the computer keyboard: amber bar on the gutter's edge
              g.fillStyle = P.accent;
              g.fillRect(GUTTER - 4, y, 4, rh - 0.5);
            } else {
              g.fillStyle = "rgba(12,14,18,0.5)";
              g.fillRect(0, y, GUTTER, rh - 0.5);
            }
          }
        }
      }


      // time selection: tint down the roll (amber while Loop selection is on)
      const sel = store.loopRange;
      let selA = 0;
      let selB = 0;
      if (sel) {
        selA = Math.max(GUTTER, xOf(sel.from));
        selB = Math.min(W, xOf(sel.to));
        if (selB > selA) {
          g.fillStyle = store.loopSel ? `rgba(${P.acc},0.10)` : `rgba(${P.mut},0.07)`;
          g.fillRect(selA, RULER, selB - selA, H - RULER);
        }
      }

      // ruler
      g.fillStyle = P.panel;
      g.fillRect(0, 0, W, RULER);
      if (sel && selB > selA) {
        const on = store.loopSel;
        g.fillStyle = on ? `rgba(${P.acc},0.22)` : `rgba(${P.mut},0.16)`;
        g.fillRect(selA, 0, selB - selA, RULER);
        g.fillStyle = on ? `rgba(${P.acc},0.95)` : `rgba(${P.mut},0.6)`;
        g.fillRect(selA, RULER - 3, selB - selA, 3);
      }
      g.strokeStyle = P.line;
      g.beginPath();
      g.moveTo(0, RULER - 0.5);
      g.lineTo(W, RULER - 0.5);
      g.stroke();
      g.fillStyle = P.dim;
      g.textBaseline = "alphabetic";
      for (let t = Math.floor(t0 / bt) * bt; t <= t1; t += bt) {
        if (t < 0) continue;
        const x = Math.round(xOf(t)) + 0.5;
        if (x < GUTTER) continue;
        const isBar = t % bar === 0;
        g.beginPath();
        g.moveTo(x, isBar ? 4 : RULER - 7);
        g.lineTo(x, RULER);
        g.strokeStyle = isBar ? P.dim : P.line2;
        g.stroke();
        if (isBar && bt * ppt * p.beatsPerBar > 34) g.fillText(String(t / bar + 1), x + 4, 14);
      }
      g.fillStyle = P.panel;
      g.fillRect(0, 0, GUTTER, RULER);
      g.fillStyle = P.dim;
      g.fillText(`${p.beatsPerBar}/${p.beatUnit}`, 8, 17);
      // item start / end markers, drawn over the ruler so they are always readable
      const barLen = barTicks(p);
      for (const it of store.focusItems()) {
        const bars = Math.round((it.len / barLen) * 100) / 100;
        const marks: [number, string, boolean][] = [
          [it.tick, `▶ ${it.name || "item"}`, false],
          [it.tick + it.len, `end ◀ ${bars} bar${bars === 1 ? "" : "s"}${it.hid?.length ? ` · ${it.hid.length} hidden` : it.loop !== false && it.len > srcLen(it) ? " · loops" : ""}`, true],
        ];
        for (const [tk] of marks) {
          // a thin, quiet boundary line (no label, no colour): the item is not "highlighted" when the roll opens
          const x = Math.round(xOf(tk)) + 0.5;
          if (x < GUTTER - 1 || x > W + 1) continue;
          g.strokeStyle = `rgba(${P.mut},0.35)`;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(x, RULER);
          g.lineTo(x, H);
          g.stroke();
        }
      }
      store.drawn++;
    };

    const placeHead = () => {
      const eng = engineRef.current;
      const tick = eng ? eng.tick() : 0;
      if (store.playing && store.follow) {
        const x = xOf(tick);
        if (x > W - 50 || x < GUTTER) sc.scrollLeft = Math.max(0, tick * ppt - 24);
      }
      const x = Math.round(xOf(tick) * 2) / 2;
      if (x === shownX) return;
      shownX = x;
      ph.style.transform = `translateX(${x}px)`;
      ph.style.visibility = x >= GUTTER && x <= W ? "visible" : "hidden";
    };

    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const key = `${store.track.id}/${store.track.kind}`;
      if (key !== trackKey) {
        const was = trackKey.split("/")[1];
        trackKey = key;
        layout();
        if (kind() !== was) {
          sc.scrollTop = 0;
          if (kind() !== "drums") centerOn(60);
        }
      }
      store.view.x = sc.scrollLeft;
      store.view.ppt = ppt;
      if (store.heldRev !== seenHeld) {
        seenHeld = store.heldRev;
        dirty = true;
        // a pressed key whose row is off screen (other octave) scrolls into view, so there is always something lit to see
        if (store.held.size && sc.clientHeight > 0) {
          const rows = [...store.held.keys()].map((pt) => rowOfPitch(kind(), pt)).filter((r) => r >= 0);
          const top = sc.scrollTop;
          const bottom = top + H - RULER;
          if (rows.length && !rows.some((r) => RULER + r * rH() + rH() > top + RULER && RULER + r * rH() < bottom + RULER)) {
            sc.scrollTop = Math.max(0, RULER + Math.min(...rows) * rH() - H / 2);
          }
        }
      }
      if (dirty) {
        dirty = false;
        draw();
      }
      placeHead();
    };

    // ---- pointer interaction ----
    const local = (e: PointerEvent | MouseEvent) => {
      const r = sc.getBoundingClientRect();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    };

    const runDown = (e: PointerEvent) => {
      // a slider / select / button focused earlier would otherwise eat the arrow keys (or Space) meant for the notes
      const fe = document.activeElement;
      if (fe instanceof HTMLElement && fe !== document.body && !sc.contains(fe)) fe.blur();
      shiftDown = e.shiftKey;
      altDown = e.altKey;
      hover = null; // the ghost gives way to the real note
      ghostKey = "";
      dirty = true;
      const { sx, sy } = local(e);
      if (sx > W) return; // vertical scrollbar
      engineRef.current?.unlock();

      if (sy < RULER && sx >= GUTTER) {
        // drag on the ruler = select a time range (grab an edge of the existing one to resize it); a click seeks, Shift+click clears
        const at = Math.max(0, snapT(tickAt(sx), e.altKey));
        drag = { mode: "range", t0: rangeAnchor(store.loopRange, at, ppt), moved: false, seekTo: at, shift: e.shiftKey };
        sc.setPointerCapture(e.pointerId);
        return;
      }
      if (sx < GUTTER) {
        if (sy >= RULER) {
          const row = Math.floor(rowAt(sy));
          if (row >= 0 && row < rowCount(kind())) engineRef.current?.preview(store.track.id, pitchOfRow(kind(), row));
        }
        return;
      }
      if (sy < RULER) return;
      if (store.tool === "hand" || e.button === 1) {
        sc.setPointerCapture(e.pointerId);
        drag = { mode: "pan", x0: e.clientX, y0: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop };
        setCursor("grabbing");
        return;
      }
      if (store.track.hidden) return void store.toast("This track is hidden: show it (eye icon, H) to edit it.");
      sc.setPointerCapture(e.pointerId);


      const hit = noteAt(sx, sy);
      const erase = e.button === 2 || store.tool === "erase";
      if (erase) {
        store.begin();
        drag = { mode: "erase" };
        if (hit) removeNote(hit.note);
        return;
      }
      if (hit) {
        let n = hit.note;
        const copying = (e.ctrlKey || e.metaKey) && !hit.edge && !e.shiftKey;
        if (e.shiftKey) {
          if (store.selection.has(n.id)) {
            store.selection.delete(n.id);
            store.emit("project");
            return;
          }
          store.selection.add(n.id);
        } else if (!store.selection.has(n.id)) {
          store.selection = new Set([n.id]);
        }
        store.begin();
        if (copying) {
          // Ctrl-drag copies (like FL Studio): the copies are what you move, the originals stay put
          const pairs = store.track.notes.filter((m) => store.selection.has(m.id)).map((m) => [m, { ...m, id: newId(), item: undefined }] as const);
          n = pairs.find(([m]) => m === hit.note)![1];
          store.track.notes.push(...pairs.map(([, c]) => c));
          store.selection = new Set(pairs.map(([, c]) => c.id));
        }
        store.emit("project");
        const orig = new Map<number, Note>();
        for (const m of store.track.notes) if (store.selection.has(m.id)) orig.set(m.id, { ...m });
        drag = { mode: hit.edge ? "resize" : "move", startTick: tickAt(sx), startRow: rowAt(sy), orig, ref: n, moved: false };
        engineRef.current?.preview(store.track.id, n.pitch, n.vel);
        return;
      }
      const row = Math.floor(rowAt(sy));
      if (row < 0 || row >= rowCount(kind())) return;
      if (store.tool === "draw" && !(e.ctrlKey || e.metaKey)) {
        store.begin();
        const tick = placeTick(sx, e.altKey);
        const note: Note = { id: newId(), tick, dur: store.noteLen, pitch: lockPitch(pitchOfRow(kind(), row)), vel: 100 };
        store.track.notes.push(note);
        store.selection = new Set([note.id]);
        store.emit("project");
        engineRef.current?.preview(store.track.id, note.pitch);
        drag = { mode: "create", note, x0: sx, moved: false };
        dirty = true;
      } else {
        if (!e.shiftKey && store.selection.size) {
          store.selection.clear();
          store.emit("project");
        }
        const t = tickAt(sx);
        const r = rowAt(sy);
        drag = { mode: "marquee", t0: t, r0: r, t1: t, r1: r, additive: e.shiftKey };
      }
    };

    const removeNote = (n: Note) => {
      const ns = store.track.notes;
      const i = ns.indexOf(n);
      if (i >= 0) ns.splice(i, 1);
      store.selection.delete(n.id);
      dirty = true;
    };

    /**
     * pointerdown. A mouse / pen starts its edit at once. A first finger waits a beat (90 ms) so a second
     * finger can turn it into a pinch instead of leaving a stray note; a tap or a drag starts it sooner.
     */
    let pending: { e: PointerEvent; timer: ReturnType<typeof setTimeout> } | null = null;
    const flushPending = () => {
      if (!pending) return;
      clearTimeout(pending.timer);
      const e = pending.e;
      pending = null;
      runDown(e);
    };
    const down = (e: PointerEvent) => {
      engineRef.current?.unlock();
      if (e.pointerType !== "touch") return runDown(e);
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        if (pending) {
          clearTimeout(pending.timer);
          pending = null;
        }
        up(); // finish anything already underway
        const gm = pinchGeom();
        pinch = { dist: gm.dist, ppt, tick: tickAt(gm.mx - sc.getBoundingClientRect().left), my: gm.my, st: sc.scrollTop };
        return;
      }
      if (touches.size > 2) return;
      pending = { e, timer: setTimeout(flushPending, 90) };
    };

    const move = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      if (touches.has(e.pointerId)) {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch && touches.size >= 2) {
          const gm = pinchGeom();
          ppt = Math.max(0.02, Math.min(0.8, (pinch.ppt * gm.dist) / pinch.dist));
          layout();
          sc.scrollLeft = pinch.tick * ppt - (gm.mx - sc.getBoundingClientRect().left - GUTTER);
          sc.scrollTop = pinch.st - (gm.my - pinch.my);
          dirty = true;
          return;
        }
        flushPending(); // a lone finger that moves is a drag: start the edit now
      }
      if (!drag) {
        if (e.pointerType !== "touch") {
          hover = { sx, sy, alt: e.altKey };
          const gh = ghostAt();
          const key = gh ? `${gh.tick}/${gh.row}` : "";
          if (key !== ghostKey) {
            ghostKey = key;
            dirty = true;
          }
        }
        if (store.tool === "hand") return setCursor("grab");
        if (sx < GUTTER || sy < RULER) return setCursor(sy < RULER && sx >= GUTTER ? "col-resize" : "default");
        const h = noteAt(sx, sy);
        setCursor(h ? (h.edge ? "ew-resize" : "grab") : store.tool === "draw" ? "crosshair" : store.tool === "erase" ? "not-allowed" : "default");
        return;
      }
      const k = kind();
      switch (drag.mode) {
        case "scrub":
          engineRef.current?.seek(Math.max(0, snapT(tickAt(sx), free(e))));
          break;
        case "range": {
          const t1 = Math.max(0, snapT(tickAt(sx), free(e)));
          if (!drag.moved && Math.abs(t1 - drag.t0) * ppt < 3) break;
          drag.moved = true;
          store.setLoopRange({ from: Math.min(drag.t0, t1), to: Math.max(drag.t0, t1) });
          break;
        }
        case "pan":
          sc.scrollLeft = drag.sl - (e.clientX - drag.x0);
          sc.scrollTop = drag.st - (e.clientY - drag.y0);
          break;
        case "erase": {
          const h = noteAt(sx, sy);
          if (h) removeNote(h.note);
          break;
        }
        case "create": {
          if (!drag.moved && Math.abs(sx - drag.x0) < DRAG_PX) break;
          drag.moved = true;
          const end = snapT(tickAt(sx), free(e));
          drag.note.dur = Math.max(store.snap && !free(e) ? gridT() : 15, end - drag.note.tick);
          dirty = true;
          break;
        }
        case "marquee":
          drag.t1 = tickAt(sx);
          drag.r1 = rowAt(sy);
          dirty = true;
          break;
        case "move":
        case "resize": {
          const d = drag;
          let dt = tickAt(sx) - d.startTick;
          if (!d.moved && Math.abs(dt * ppt) < DRAG_PX && Math.abs(rowAt(sy) - d.startRow) < 0.5) break;
          d.moved = true;
          dt = store.snap && !free(e) ? Math.round(dt / gridT()) * gridT() : Math.round(dt);
          if (d.mode === "resize") {
            // snap the END of the dragged note to the grid (not the drag distance, which made small drags do nothing), the rest follow by the same amount
            const r0 = d.orig.get(d.ref.id);
            const minD = store.snap && !free(e) ? gridT() : 15;
            let delta = dt;
            if (r0) {
              const end = snapT(r0.tick + r0.dur + (tickAt(sx) - d.startTick), free(e));
              delta = Math.max(minD, end - r0.tick) - r0.dur;
            }
            for (const n of store.track.notes) {
              const o = d.orig.get(n.id);
              if (o) n.dur = Math.max(15, o.dur + delta);
            }
          } else {
            let dr = Math.round(rowAt(sy) - d.startRow);
            const rows = [...d.orig.values()].map((o) => rowOfPitch(k, o.pitch));
            dr = Math.max(-Math.min(...rows), Math.min(dr, rowCount(k) - 1 - Math.max(...rows)));
            dt = Math.max(dt, -Math.min(...[...d.orig.values()].map((o) => o.tick)));
            const before = d.ref.pitch;
            for (const n of store.track.notes) {
              const o = d.orig.get(n.id);
              if (!o) continue;
              n.tick = o.tick + dt;
              n.pitch = lockPitch(pitchOfRow(k, rowOfPitch(k, o.pitch) + dr));
            }
            if (d.ref.pitch !== before) engineRef.current?.preview(store.track.id, d.ref.pitch, d.ref.vel);
          }
          dirty = true;
        }
      }
    };

    const up = () => {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.mode === "marquee") {
        const [ta, tb] = [Math.min(d.t0, d.t1), Math.max(d.t0, d.t1)];
        const [ra, rb] = [Math.min(d.r0, d.r1), Math.max(d.r0, d.r1)];
        const k = kind();
        const sel = d.additive ? new Set(store.selection) : new Set<number>();
        for (const n of store.scopeNotes()) {
          const r = rowOfPitch(k, n.pitch);
          if (n.tick < tb && n.tick + n.dur > ta && r + 1 > ra && r < rb) sel.add(n.id);
        }
        store.selection = sel;
        store.emit("project");
      } else if (d.mode === "range") {
        if (!d.moved) {
          if (d.shift) store.setLoopRange(null);
          else engineRef.current?.seek(d.seekTo);
        }
      } else if (d.mode === "scrub" || d.mode === "pan") {
        // nothing to commit
      } else {
        if (d.mode === "create" && d.moved) store.remember(d.note.dur);
        else if (d.mode === "resize" && d.moved) store.remember(d.ref.dur);
        store.sort();
        store.end();
      }
      dirty = true;
    };

    const pointerEnd = (e: PointerEvent) => {
      flushPending(); // a quick tap: start the edit, then end it just below
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
      up();
    };

    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.altKey) return;
      e.preventDefault();
      const { sx, sy } = local(e);
      const f = Math.exp(-e.deltaY * 0.0015);
      if (e.ctrlKey) {
        const t = tickAt(Math.max(sx, GUTTER));
        ppt = Math.max(0.02, Math.min(0.8, ppt * f));
        layout();
        sc.scrollLeft = t * ppt - (Math.max(sx, GUTTER) - GUTTER);
      } else if (kind() !== "drums") {
        const row = rowAt(sy);
        rowH = Math.max(ROW_MIN, Math.min(ROW_MAX, rowH * f));
        layout();
        sc.scrollTop = RULER + row * rowH - sy;
      }
      dirty = true;
    };

    // vertical zoom, also driven from the toolbar / keyboard through `store.view.rows`
    const ROW_MIN = 5;
    const ROW_MAX = 48;
    const zoomRows = (f: number) => {
      if (kind() === "drums") return;
      const mid = rowAt(RULER + (H - RULER) / 2); // keep the middle row where it is
      rowH = Math.max(ROW_MIN, Math.min(ROW_MAX, rowH * f));
      layout();
      sc.scrollTop = Math.max(0, RULER + mid * rowH - (RULER + (H - RULER) / 2));
      dirty = true;
    };
    /** Row height and scroll so the pitch range of the selected notes (else all notes) fills the view. */
    const fitRows = () => {
      const k = kind();
      if (k === "drums") return;
      const t = store.track;
      const picked = t.notes.filter((n) => store.selection.has(n.id));
      const src = picked.length ? picked : t.notes;
      const rows = src.length ? src.map((n) => rowOfPitch(k, n.pitch)) : [rowOfPitch(k, 72), rowOfPitch(k, 48)]; // an empty track: C3-C5
      const top = Math.max(0, Math.min(...rows) - 1);
      const bottom = Math.min(rowCount(k), Math.max(...rows) + 2);
      rowH = Math.max(ROW_MIN, Math.min(ROW_MAX, (H - RULER) / Math.max(1, bottom - top)));
      layout();
      // centre the range when it is shorter than the view (row height capped), else its top row sits under the ruler
      const spare = Math.max(0, H - RULER - (bottom - top) * rowH);
      sc.scrollTop = Math.max(0, top * rowH - spare / 2);
      dirty = true;
    };
    store.setScrollTo((x) => void (sc.scrollLeft = Math.max(0, x)));
    // horizontal zoom for other views (the arrangement), keeping the tick under pixel x where it is
    store.setZoomH((f, ax) => {
      const t = tickAt(ax);
      ppt = Math.max(0.02, Math.min(0.8, ppt * f));
      layout();
      sc.scrollLeft = Math.max(0, t * ppt - (ax - GUTTER));
      dirty = true;
    });
    store.setRowControls({ zoom: zoomRows, fit: fitRows });
    // keyboard selection / nudging: scroll just enough that the note is on screen
    store.setReveal((n: Note) => {
      const margin = 24;
      const x0 = xOf(n.tick);
      const x1 = xOf(n.tick + n.dur);
      if (x0 < GUTTER + margin) sc.scrollLeft = Math.max(0, sc.scrollLeft - (GUTTER + margin - x0));
      else if (x1 > W - margin) sc.scrollLeft += Math.min(x0 - GUTTER - margin, x1 - (W - margin));
      const row = rowOfPitch(kind(), n.pitch);
      if (row >= 0) {
        const y0 = yOf(row);
        if (y0 < RULER + margin) sc.scrollTop = Math.max(0, sc.scrollTop - (RULER + margin - y0));
        else if (y0 + rH() > H - margin) sc.scrollTop += y0 + rH() - (H - margin);
      }
      dirty = true;
    });

    const noMenu = (e: Event) => e.preventDefault();
    const mark = () => (dirty = true);

    const ro = new ResizeObserver(resize);
    ro.observe(sc);
    const unsubLook = subscribeLook(() => (dirty = true)); // theme change: repaint
    const unsub0 = store.subscribe(() => {
      layout();
    });
    sc.addEventListener("scroll", mark, { passive: true });
    sc.addEventListener("pointerdown", down);
    sc.addEventListener("pointermove", move);
    sc.addEventListener("pointerup", pointerEnd);
    sc.addEventListener("pointercancel", pointerEnd);
    sc.addEventListener("wheel", wheel, { passive: false });
    const leave = () => {
      // always repaint: the ghost can be on screen without ghostKey knowing (e.g. the tool or length changed under a
      // resting mouse), and it must not be left stranded when the pointer goes
      const had = hover !== null;
      hover = null;
      ghostKey = "";
      if (had) dirty = true;
    };
    sc.addEventListener("pointerleave", leave);
    sc.addEventListener("contextmenu", noMenu);
    resize();
    layout();
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsub0();
      unsubLook();
      sc.removeEventListener("scroll", mark);
      sc.removeEventListener("pointerdown", down);
      sc.removeEventListener("pointermove", move);
      sc.removeEventListener("pointerup", pointerEnd);
      sc.removeEventListener("pointercancel", pointerEnd);
      sc.removeEventListener("wheel", wheel);
      sc.removeEventListener("pointerleave", leave);
      sc.removeEventListener("contextmenu", noMenu);
    };
  }, [store, engineRef]);

  return (
    <div className="cp-roll">
      <div className="cp-scroll" ref={scroller}>
        <div ref={spacer} />
      </div>
      <canvas className="cp-canvas" ref={canvas} />
      <div className="cp-playhead" ref={head} />
    </div>
  );
}
