"use client";

import { P } from "./theme";
import { subscribeLook } from "@/lib/look";
import { useEffect, useRef } from "react";
import { GUTTER, type Note } from "./model";
import type { Store } from "./store";

const HIT = 7; // px either side of a stem that grabs it

/**
 * Velocity strip under the roll. Same rendering approach as the roll: its own rAF loop repaints
 * only when the store changed, the roll repainted, or the shared horizontal view moved.
 * Drag a stem to set that note's velocity; keep dragging sideways to paint across notes. Dragging
 * a stem that is part of a multi-selection moves the whole selection by the same amount.
 */
export default function VelocityLane({ store }: { store: Store }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!;
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    let W = 0;
    let H = 0;
    let dirty = true;
    let seen = { x: -1, ppt: -1, drawn: -1 };
    let dragging = false;
    let last: Note | null = null;
    let start: Map<number, number> | null = null; // selection's velocities when the drag began
    let startVel = 0; // velocity of the grabbed note when the drag began

    // cv.width / height clear the canvas and ResizeObserver runs just before paint: repaint now, not next rAF (blank frame)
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
      draw();
      dirty = false;
    };

    const TOP = 10;
    const BOT = 6;
    const yOfVel = (v: number) => TOP + (1 - v / 127) * (H - TOP - BOT);
    const velOfY = (y: number) => Math.round(Math.max(1, Math.min(127, (1 - (y - TOP) / (H - TOP - BOT)) * 127)));
    const xOf = (n: Note) => GUTTER + n.tick * store.view.ppt - store.view.x;

    const draw = () => {
      const t = store.track;
      g.fillStyle = P.bg;
      g.fillRect(0, 0, W, H);
      g.strokeStyle = P.raised;
      g.lineWidth = 1;
      g.beginPath();
      for (const v of [32, 64, 96, 127]) {
        const y = Math.round(yOfVel(v)) + 0.5;
        g.moveTo(GUTTER, y);
        g.lineTo(W, y);
      }
      g.stroke();
      if (!t.hidden) {
        for (const n of store.scopeNotes(t)) {
          const x = Math.round(xOf(n)) + 0.5;
          if (x < GUTTER - 4 || x > W + 4) continue;
          const sel = store.selection.has(n.id);
          const y = yOfVel(n.vel);
          g.strokeStyle = sel ? "#fff" : t.color;
          g.lineWidth = sel ? 2 : 1.5;
          g.beginPath();
          g.moveTo(x, H - BOT);
          g.lineTo(x, y);
          g.stroke();
          g.fillStyle = sel ? "#fff" : t.color;
          g.beginPath();
          g.arc(x, y, sel ? 3.5 : 3, 0, Math.PI * 2);
          g.fill();
        }
      } else {
        g.fillStyle = P.dim;
        g.font = "11px Inter, sans-serif";
        g.fillText(t.hidden ? "This track is hidden. Show it (eye icon, H) to edit velocities." : "Imported audio has no notes. Pick an instrument track to edit velocity.", GUTTER + 12, H / 2);
      }
      g.lineWidth = 1;
      g.fillStyle = P.panel;
      g.fillRect(0, 0, GUTTER, H);
      g.fillStyle = P.dim;
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.textBaseline = "middle";
      for (const v of [127, 64, 1]) g.fillText(String(v), 8, Math.min(H - 8, yOfVel(v) + (v === 127 ? 8 : 0)));
      g.textBaseline = "alphabetic";
    };

    const pick = (sx: number): Note | null => {
      let best: Note | null = null;
      let bd = HIT + 1;
      for (const n of store.scopeNotes()) {
        const d = Math.abs(xOf(n) - sx);
        if (d <= bd) {
          bd = d;
          best = n;
        }
      }
      return best;
    };

    const apply = (n: Note, y: number) => {
      const v = velOfY(y);
      if (start && start.size > 1 && start.has(n.id)) {
        // relative move of the whole selection
        const d = v - startVel;
        for (const m of store.scopeNotes()) {
          const o = start.get(m.id);
          if (o !== undefined) m.vel = Math.max(1, Math.min(127, o + d));
        }
      } else {
        n.vel = v;
      }
      dirty = true;
    };

    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    };
    const down = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      if (sx < GUTTER || store.track.hidden) return;
      const n = pick(sx);
      if (!n) return;
      el.setPointerCapture(e.pointerId);
      store.begin();
      dragging = true;
      last = n;
      if (!store.selection.has(n.id)) {
        store.selection = new Set([n.id]);
        store.emit("project");
      }
      start = new Map(store.track.notes.filter((m) => store.selection.has(m.id)).map((m) => [m.id, m.vel]));
      startVel = n.vel;
      apply(n, sy);
    };
    const move = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      if (!dragging) {
        el.style.cursor = sx >= GUTTER && pick(sx) ? "ns-resize" : "default";
        return;
      }
      const n = pick(sx) ?? last;
      if (n && n !== last) {
        // painting across notes: single-note mode from here on
        last = n;
        start = null;
      }
      if (n) apply(n, sy);
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      last = null;
      start = null;
      store.end();
    };

    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const v = store.view;
      if (v.x !== seen.x || v.ppt !== seen.ppt || store.drawn !== seen.drawn) {
        seen = { x: v.x, ppt: v.ppt, drawn: store.drawn };
        dirty = true;
      }
      if (dirty) {
        dirty = false;
        draw();
      }
    };
    const unsub0 = store.subscribe(() => (dirty = true));
    const unsubLook = subscribeLook(() => (dirty = true)); // theme change: repaint
    const unsub = () => {
      unsub0();
      unsubLook();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    resize();
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsub();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, [store]);

  return (
    <div className="cp-vel" ref={box}>
      <canvas ref={canvas} />
    </div>
  );
}
