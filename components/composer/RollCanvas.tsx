"use client";

import { useEffect, useRef, type RefObject } from "react";
import { pitchOfRow, rowCount, rowOfPitch } from "./actions";
import type { Engine } from "./engine";
import { PEAK_CHUNK, audioData } from "./audio";
import { DRUM_ICON, drawIcon } from "./icons";
import { DRUM_ROWS, GUTTER, PPQ, barTicks, beatTicks, gridTicks, isBlack, newId, noteName, totalTicks, type Note } from "./model";
import { hasScale, inScale, snapToScale } from "./scales";
import type { Store } from "./store";

const RULER = 26;
const EDGE = 7; // px of a note's right side that grabs for resizing
const DRUM_ROW_H = 30;

type Drag =
  | { mode: "move" | "resize"; startTick: number; startRow: number; orig: Map<number, Note>; ref: Note; moved: boolean }
  | { mode: "create"; note: Note; x0: number; moved: boolean }
  | { mode: "marquee"; t0: number; r0: number; t1: number; r1: number; additive: boolean }
  | { mode: "erase" }
  | { mode: "scrub" }
  | { mode: "align"; x0: number; start0: number }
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
    let drag: Drag | null = null;
    let trackKey = "";
    let shownX = NaN;
    let cursor = "";
    // touch: two fingers pinch-zoom and pan; one finger edits like the mouse
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; ppt: number; tick: number; my: number; st: number } | null = null;
    const pinchGeom = () => {
      const [a, b] = [...touches.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    };

    const kind = () => store.track.kind;
    // audio tracks have a single full-height "row" that holds the waveform
    const rH = () => (kind() === "drums" ? DRUM_ROW_H : kind() === "audio" ? Math.max(80, H - RULER) : rowH);
    const gridT = () => gridTicks(store.project, store.gridDiv);
    /** With scale lock on, pull a pitch to the nearest note of the project scale. */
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

    const resize = () => {
      W = sc.clientWidth;
      H = sc.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      layout(); // audio rows are as tall as the viewport
    };

    const centerOn = (pitch: number) => {
      sc.scrollTop = Math.max(0, RULER + rowOfPitch(kind(), pitch) * rH() - H / 2);
    };

    // ---- hit testing ----
    const noteAt = (sx: number, sy: number): { note: Note; edge: boolean } | null => {
      const ns = store.track.hidden ? [] : store.track.notes;
      const k = kind();
      for (let i = ns.length - 1; i >= 0; i--) {
        const n = ns[i];
        const row = rowOfPitch(k, n.pitch);
        if (row < 0) continue;
        const x = xOf(n.tick);
        const w = Math.max(n.dur * ppt, 4);
        const y = yOf(row);
        if (sx >= x && sx <= x + w && sy >= y && sy < y + rH()) return { note: n, edge: w > EDGE * 2 && sx > x + w - EDGE };
      }
      return null;
    };

    const setCursor = (c: string) => {
      if (c !== cursor) sc.style.cursor = cursor = c;
    };

    // ---- drawing ----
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
      const r1 = k === "audio" ? -1 : Math.min(rowCount(k) - 1, Math.ceil((sc.scrollTop + H - RULER) / rh));

      g.fillStyle = "#15171c";
      g.fillRect(0, 0, W, H);

      // rows
      for (let r = r0; r <= r1; r++) {
        const y = yOf(r);
        const pitch = pitchOfRow(k, r);
        if (k !== "drums" && hasScale(p)) {
          // key highlighting: root rows tinted, out-of-scale rows dimmed, in-scale rows left bright
          const root = pitch % 12 === p.key;
          if (root || !inScale(p, pitch)) {
            g.fillStyle = root ? "#1b2c2d" : "#0f1115";
            g.fillRect(GUTTER, y, W - GUTTER, rh);
          }
        } else if (k === "drums" ? r % 2 === 1 : isBlack(pitch)) {
          g.fillStyle = "#1a1d23";
          g.fillRect(GUTTER, y, W - GUTTER, rh);
        }
      }
      g.lineWidth = 1;
      g.beginPath();
      g.strokeStyle = "#232730";
      for (let r = r0; r <= r1 + 1; r++) {
        const y = Math.round(yOf(r)) + 0.5;
        g.moveTo(GUTTER, y);
        g.lineTo(W, y);
      }
      g.stroke();
      if (k !== "drums") {
        g.beginPath();
        g.strokeStyle = "#343a46";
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
      if (gt < bt) level(gt, "#1f232b", 7);
      level(bt, "#2a2f39", 6);
      level(bar, "#454c5a", 3);

      // imported songs: waveform of the selected audio track, faint ghosts of the others
      g.save();
      g.beginPath();
      g.rect(GUTTER, RULER, W - GUTTER, H - RULER);
      g.clip();
      for (const t of p.tracks) {
        if (t.kind !== "audio" || !t.audio || t.hidden) continue;
        const data = audioData.get(t.id);
        if (!data) continue;
        const isActive = t.id === store.activeTrack;
        const mid = RULER + (H - RULER) / 2;
        const amp = ((H - RULER) / 2) * 0.92;
        const secPerTick = 60 / (t.audio.bpm * PPQ);
        const chunksPerSec = data.buffer.sampleRate / PEAK_CHUNK;
        const pk = data.peaks;
        g.fillStyle = isActive ? t.color : "#8b93a3";
        g.globalAlpha = isActive ? 0.75 : t.mute ? 0.05 : 0.16;
        for (let x = GUTTER; x < W; x++) {
          const ta = tickAt(x);
          const tb = tickAt(x + 1);
          const ca = (t.audio.start + ta * secPerTick) * chunksPerSec;
          const cb = (t.audio.start + tb * secPerTick) * chunksPerSec;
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
          g.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
        }
        g.globalAlpha = 1;
      }
      g.restore();

      // notes
      g.save();
      g.beginPath();
      g.rect(GUTTER, RULER, W - GUTTER, H - RULER);
      g.clip();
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
      if (!active.hidden) for (const n of active.notes) draws(n, k, active.color, 0.5 + (0.5 * n.vel) / 127, store.selection.has(n.id));
      g.globalAlpha = 1;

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
        g.fillStyle = "#6a7285";
        g.font = "13px Inter, system-ui, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("This track is hidden on the roll (it still plays). Click its eye icon, or press H, to show it.", GUTTER + (W - GUTTER) / 2, RULER + (H - RULER) / 2);
        g.textAlign = "left";
      }

      // gutter (keys / drum names)
      g.fillStyle = "#1b1e25";
      g.fillRect(0, RULER, GUTTER, H);
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.textBaseline = "middle";
      for (let r = r0; r <= r1; r++) {
        const y = yOf(r);
        const pitch = pitchOfRow(k, r);
        if (k === "drums") {
          g.fillStyle = "#8b93a3";
          drawIcon(g, DRUM_ICON[DRUM_ROWS[r].pitch], 7, y + rh / 2 - 9, 18, "#aab1be");
          g.fillStyle = "#8b93a3";
          g.fillText(DRUM_ROWS[r].name, 31, y + rh / 2);
        } else {
          const blk = isBlack(pitch);
          g.fillStyle = blk ? "#12141a" : "#2b303b";
          g.fillRect(0, y, blk ? GUTTER - 18 : GUTTER, rh - 0.5);
          if (pitch % 12 === 0) {
            g.fillStyle = "#c9ced8";
            g.fillText(noteName(pitch), 8, y + rh / 2);
          }
        }
      }

      if (k === "audio") {
        g.fillStyle = "#8b93a3";
        g.textBaseline = "alphabetic";
        g.fillText("AUDIO", 8, RULER + 16);
        g.fillText("drag to", 8, RULER + 32);
        g.fillText("align", 8, RULER + 44);
      }

      // ruler
      g.fillStyle = "#1b1e25";
      g.fillRect(0, 0, W, RULER);
      g.strokeStyle = "#2c313c";
      g.beginPath();
      g.moveTo(0, RULER - 0.5);
      g.lineTo(W, RULER - 0.5);
      g.stroke();
      g.fillStyle = "#8b93a3";
      g.textBaseline = "alphabetic";
      for (let t = Math.floor(t0 / bt) * bt; t <= t1; t += bt) {
        if (t < 0) continue;
        const x = Math.round(xOf(t)) + 0.5;
        if (x < GUTTER) continue;
        const isBar = t % bar === 0;
        g.beginPath();
        g.moveTo(x, isBar ? 4 : RULER - 7);
        g.lineTo(x, RULER);
        g.strokeStyle = isBar ? "#6a7285" : "#3a404c";
        g.stroke();
        if (isBar && bt * ppt * p.beatsPerBar > 34) g.fillText(String(t / bar + 1), x + 4, 14);
      }
      g.fillStyle = "#1b1e25";
      g.fillRect(0, 0, GUTTER, RULER);
      g.fillStyle = "#8b93a3";
      g.fillText(`${p.beatsPerBar}/${p.beatUnit}`, 8, 17);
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
          if (kind() !== "drums" && kind() !== "audio") centerOn(60);
        }
      }
      store.view.x = sc.scrollLeft;
      store.view.ppt = ppt;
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
      const { sx, sy } = local(e);
      if (sx > W) return; // vertical scrollbar
      engineRef.current?.unlock();

      if (sy < RULER && sx >= GUTTER) {
        drag = { mode: "scrub" };
        sc.setPointerCapture(e.pointerId);
        engineRef.current?.seek(Math.max(0, snapT(tickAt(sx), e.altKey)));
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

      if (kind() === "audio") {
        const a = store.track.audio;
        if (a) drag = { mode: "align", x0: sx, start0: a.start };
        return;
      }

      const hit = noteAt(sx, sy);
      const erase = e.button === 2 || store.tool === "erase";
      if (erase) {
        store.begin();
        drag = { mode: "erase" };
        if (hit) removeNote(hit.note);
        return;
      }
      if (hit) {
        const n = hit.note;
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
        store.emit("project");
        store.begin();
        const orig = new Map<number, Note>();
        for (const m of store.track.notes) if (store.selection.has(m.id)) orig.set(m.id, { ...m });
        drag = { mode: hit.edge ? "resize" : "move", startTick: tickAt(sx), startRow: rowAt(sy), orig, ref: n, moved: false };
        engineRef.current?.preview(store.track.id, n.pitch, n.vel);
        return;
      }
      const row = Math.floor(rowAt(sy));
      if (row < 0 || row >= rowCount(kind())) return;
      if (store.tool === "draw") {
        store.begin();
        const tick = Math.max(0, store.snap && !e.altKey ? Math.floor(tickAt(sx) / gridT()) * gridT() : Math.round(tickAt(sx)));
        const note: Note = { id: newId(), tick, dur: store.lastLen, pitch: lockPitch(pitchOfRow(kind(), row)), vel: 100 };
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
        if (store.tool === "hand") return setCursor("grab");
        if (sx < GUTTER || sy < RULER) return setCursor(sy < RULER && sx >= GUTTER ? "col-resize" : "default");
        const h = noteAt(sx, sy);
        setCursor(h ? (h.edge ? "ew-resize" : "grab") : store.tool === "draw" ? "crosshair" : store.tool === "erase" ? "not-allowed" : "default");
        return;
      }
      const k = kind();
      switch (drag.mode) {
        case "scrub":
          engineRef.current?.seek(Math.max(0, snapT(tickAt(sx), e.altKey)));
          break;
        case "pan":
          sc.scrollLeft = drag.sl - (e.clientX - drag.x0);
          sc.scrollTop = drag.st - (e.clientY - drag.y0);
          break;
        case "align": {
          const a = store.track.audio;
          if (!a) break;
          // dragging the waveform right makes the song start later, so the song position at tick 0 decreases
          a.start = drag.start0 - ((sx - drag.x0) / ppt) * (60 / (a.bpm * PPQ));
          dirty = true;
          break;
        }
        case "erase": {
          const h = noteAt(sx, sy);
          if (h) removeNote(h.note);
          break;
        }
        case "create": {
          if (!drag.moved && Math.abs(sx - drag.x0) < 3) break;
          drag.moved = true;
          const end = snapT(tickAt(sx), e.altKey);
          drag.note.dur = Math.max(store.snap && !e.altKey ? gridT() : 15, end - drag.note.tick);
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
          if (!d.moved && Math.abs(dt * ppt) < 3 && Math.abs(rowAt(sy) - d.startRow) < 0.5) break;
          d.moved = true;
          dt = store.snap && !e.altKey ? Math.round(dt / gridT()) * gridT() : Math.round(dt);
          if (d.mode === "resize") {
            for (const n of store.track.notes) {
              const o = d.orig.get(n.id);
              if (o) n.dur = Math.max(15, o.dur + dt);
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
        for (const n of store.track.notes) {
          const r = rowOfPitch(k, n.pitch);
          if (n.tick < tb && n.tick + n.dur > ta && r + 1 > ra && r < rb) sel.add(n.id);
        }
        store.selection = sel;
        store.emit("project");
      } else if (d.mode === "scrub" || d.mode === "pan") {
        // nothing to commit
      } else if (d.mode === "align") {
        engineRef.current?.refresh();
        store.emit("project");
      } else {
        if (d.mode === "create") store.lastLen = d.note.dur;
        else if (d.mode === "resize") store.lastLen = d.ref.dur;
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
        rowH = Math.max(9, Math.min(34, rowH * f));
        layout();
        sc.scrollTop = RULER + row * rowH - sy;
      }
      dirty = true;
    };

    const noMenu = (e: Event) => e.preventDefault();
    const mark = () => (dirty = true);

    const ro = new ResizeObserver(resize);
    ro.observe(sc);
    const unsub = store.subscribe(() => {
      layout();
    });
    sc.addEventListener("scroll", mark, { passive: true });
    sc.addEventListener("pointerdown", down);
    sc.addEventListener("pointermove", move);
    sc.addEventListener("pointerup", pointerEnd);
    sc.addEventListener("pointercancel", pointerEnd);
    sc.addEventListener("wheel", wheel, { passive: false });
    sc.addEventListener("contextmenu", noMenu);
    resize();
    layout();
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsub();
      sc.removeEventListener("scroll", mark);
      sc.removeEventListener("pointerdown", down);
      sc.removeEventListener("pointermove", move);
      sc.removeEventListener("pointerup", pointerEnd);
      sc.removeEventListener("pointercancel", pointerEnd);
      sc.removeEventListener("wheel", wheel);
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
