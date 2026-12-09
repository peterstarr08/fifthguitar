"use client";

import { P } from "./theme";
import { subscribeLook } from "@/lib/look";
import { useEffect, useRef } from "react";
import { BEND_PRESETS, GUTTER, type BendPoint, type Note } from "./model";
import type { Store } from "./store";

const HIT = 9; // px around a handle that grabs it
const MAX_SEMIS = 3;
const STEP = 0.25; // pitch snaps to quarter tones

/**
 * Bend editor under the roll (guitar / bass tracks). Shares the roll's horizontal view like the velocity
 * strip: every bent note shows its curve across its own length, and the first selected note gets handles.
 * Drag a handle to move it (the first one stays at the note's start); click in the note to add a point;
 * Alt-click or double-click a handle to delete it. The curve's last value holds to the end of the note.
 * A note's `bend` array is always replaced, never edited in place, because undo snapshots share it.
 */
export default function BendLane({ store }: { store: Store }) {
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
    let drag: { note: Note; i: number } | null = null;

    const TOP = 12;
    const BOT = 14;
    const yOf = (s: number) => TOP + (1 - s / MAX_SEMIS) * (H - TOP - BOT);
    const semisOf = (y: number) => Math.round(Math.max(0, Math.min(MAX_SEMIS, (1 - (y - TOP) / (H - TOP - BOT)) * MAX_SEMIS)) / STEP) * STEP;
    const xOf = (n: Note) => GUTTER + n.tick * store.view.ppt - store.view.x;
    const wOf = (n: Note) => Math.max(n.dur * store.view.ppt, 4);
    const target = (): Note | null => {
      if (store.track.hidden) return null;
      return store.track.notes.filter((n) => store.selection.has(n.id)).sort((a, b) => a.tick - b.tick)[0] ?? null;
    };
    /** The curve as drawn: a curve that doesn't start at t=0 begins flat at 0. */
    const pointsOf = (n: Note): BendPoint[] => (n.bend ? (n.bend[0].t > 0 ? [{ t: 0, semis: 0 }, ...n.bend] : n.bend) : []);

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

    const curve = (n: Note, color: string, width: number) => {
      const pts = pointsOf(n);
      if (!pts.length) return;
      const x = xOf(n);
      const w = wOf(n);
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(x + p.t * w, yOf(p.semis)) : g.moveTo(x + p.t * w, yOf(p.semis))));
      g.lineTo(x + w, yOf(pts[pts.length - 1].semis));
      g.stroke();
    };

    const draw = () => {
      const t = store.track;
      g.fillStyle = P.bg;
      g.fillRect(0, 0, W, H);
      g.strokeStyle = P.raised;
      g.lineWidth = 1;
      g.beginPath();
      for (let s = 0; s <= MAX_SEMIS; s++) {
        const y = Math.round(yOf(s)) + 0.5;
        g.moveTo(GUTTER, y);
        g.lineTo(W, y);
      }
      g.stroke();
      const sel = target();
      if (t.kind === "none" || t.kind === "drums" || t.kind === "synth" || t.hidden) {
        g.fillStyle = P.dim;
        g.font = "11px Inter, sans-serif";
        g.fillText(t.hidden ? "This track is hidden. Show it (eye icon, H) to edit bends." : "Only guitar and bass tracks play bends.", GUTTER + 12, H / 2);
      } else {
        for (const n of t.notes) {
          const x = xOf(n);
          if (x + wOf(n) < GUTTER || x > W) continue;
          if (n === sel) {
            g.fillStyle = "rgba(255,255,255,0.07)";
            g.fillRect(x, TOP - 4, wOf(n), H - TOP - BOT + 8);
          }
          if (n.bend) curve(n, n === sel ? "#fff" : t.color, n === sel ? 2 : 1.5);
          else {
            g.fillStyle = n === sel ? "#fff" : t.color;
            g.fillRect(x, yOf(0) - 1, Math.min(wOf(n), 12), 2);
          }
        }
        if (sel) {
          const x = xOf(sel);
          const w = wOf(sel);
          pointsOf(sel).forEach((p, i) => {
            g.fillStyle = "#fff";
            g.beginPath();
            g.arc(x + p.t * w, yOf(p.semis), i === 0 ? 3.5 : 4.5, 0, Math.PI * 2);
            g.fill();
          });
        } else if (!t.notes.length || !store.selection.size) {
          g.fillStyle = P.dim;
          g.font = "11px Inter, sans-serif";
          g.fillText("Select a note to shape its bend.", GUTTER + 12, 16);
        }
      }
      g.fillStyle = P.panel;
      g.fillRect(0, 0, GUTTER, H);
      g.fillStyle = P.dim;
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.textBaseline = "middle";
      for (let s = 0; s <= MAX_SEMIS; s++) g.fillText(s === 0 ? "0" : `+${s}`, 8, Math.min(H - 8, Math.max(8, yOf(s))));
      g.textBaseline = "alphabetic";
    };

    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    };
    const hit = (n: Note, sx: number, sy: number): number => {
      const x = xOf(n);
      const w = wOf(n);
      const pts = pointsOf(n);
      for (let i = pts.length - 1; i >= 0; i--) {
        if (Math.hypot(x + pts[i].t * w - sx, yOf(pts[i].semis) - sy) <= HIT) return i;
      }
      return -1;
    };
    /** Store a new curve (always a fresh array), sorted by time, with the first point pinned to the note's start. */
    const set = (n: Note, pts: BendPoint[]) => {
      const sorted = pts.slice().sort((a, b) => a.t - b.t);
      if (sorted.length) sorted[0] = { ...sorted[0], t: 0 };
      n.bend = sorted.length > 1 || sorted[0]?.semis ? sorted : undefined;
      dirty = true;
    };
    const round = (v: number) => Math.round(v * 100) / 100;

    const down = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      const n = target();
      const kind = store.track.kind;
      if (!n || sx < GUTTER || kind === "none" || kind === "drums" || kind === "synth") return;
      const x = xOf(n);
      const w = wOf(n);
      const i = hit(n, sx, sy);
      if (i >= 0 && e.altKey) {
        store.begin();
        set(n, pointsOf(n).filter((_, k) => k !== i));
        store.end();
        return;
      }
      if (i < 0 && (sx < x || sx > x + w)) return;
      el.setPointerCapture(e.pointerId);
      store.begin();
      let idx = i;
      if (i < 0) {
        // a new point (a note with no bend starts from a flat curve)
        const base = pointsOf(n).length ? pointsOf(n) : [{ t: 0, semis: 0 }];
        const pt = { t: round(Math.max(0.02, Math.min(1, (sx - x) / w))), semis: semisOf(sy) };
        const next = [...base, pt].sort((a, b) => a.t - b.t);
        idx = next.indexOf(pt);
        set(n, next);
      }
      drag = { note: n, i: idx };
    };
    const move = (e: PointerEvent) => {
      const { sx, sy } = local(e);
      if (!drag) {
        const n = target();
        el.style.cursor = n && sx >= GUTTER && hit(n, sx, sy) >= 0 ? "grab" : "default";
        return;
      }
      const { note, i } = drag;
      const pts = pointsOf(note).map((p) => ({ ...p }));
      if (!pts[i]) return;
      pts[i].semis = semisOf(sy);
      if (i > 0) {
        // keep the point between its neighbours so dragging never reorders the curve
        const lo = pts[i - 1].t + 0.01;
        const hi = i < pts.length - 1 ? pts[i + 1].t - 0.01 : 1;
        pts[i].t = round(Math.max(lo, Math.min(hi, (sx - xOf(note)) / wOf(note))));
      }
      set(note, pts);
    };
    const up = () => {
      if (!drag) return;
      drag = null;
      store.end();
    };
    const dbl = (e: MouseEvent) => {
      const n = target();
      if (!n) return;
      const r = el.getBoundingClientRect();
      const i = hit(n, e.clientX - r.left, e.clientY - r.top);
      if (i < 0) return;
      store.begin();
      set(n, pointsOf(n).filter((_, k) => k !== i));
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
    el.addEventListener("dblclick", dbl);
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
      el.removeEventListener("dblclick", dbl);
    };
  }, [store]);

  const apply = (curve: BendPoint[] | undefined) => {
    const sel = store.track.notes.filter((n) => store.selection.has(n.id));
    if (!sel.length || store.track.hidden) return;
    store.edit(() => sel.forEach((n) => (n.bend = curve ? curve.map((p) => ({ ...p })) : undefined)));
  };

  return (
    <div className="cp-bend">
      <div className="cp-bend-presets" role="group" aria-label="Bend presets">
        {BEND_PRESETS.map((b) => (
          <button key={b.label} onClick={() => apply(b.curve)} title={b.label}>
            {b.label}
          </button>
        ))}
      </div>
      <div className="cp-bend-lane" ref={box}>
        <canvas ref={canvas} />
      </div>
    </div>
  );
}
