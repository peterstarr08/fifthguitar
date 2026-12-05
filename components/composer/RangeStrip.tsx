"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { audioData } from "./audio";
import { PPQ, barTicks, clipTps, totalTicks } from "./model";
import type { Store } from "./store";

const HIT = 22; // px each side of a handle that grabs it

/**
 * The whole piece as a small timeline: drag across it to choose what to export, or drag an end of the selection.
 * Snaps to whole bars unless `free`. `from` / `to` are ticks (negative = nothing valid selected).
 */
export default function RangeStrip({ store, from, to, free, disabled, onPick }: { store: Store; from: number; to: number; free: boolean; disabled: boolean; onPick: (from: number, to: number) => void }) {
  const p = store.project;
  const total = totalTicks(p);
  const bar = barTicks(p);
  /** the tick that stays put while the other end is dragged; `create` = a new selection is being drawn */
  const drag = useRef<{ anchor: number; create: boolean } | null>(null);
  const step = free ? Math.max(1, (p.tempo * PPQ) / 600) : bar; // a tenth of a second, or a bar

  const tickAt = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * total;
  };
  /** a selection between two points: whole bars covering both, or the points themselves */
  const span = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (free) return onPick(lo, Math.max(hi, lo + step));
    const start = Math.min(p.bars - 1, Math.floor(lo / bar)) * bar;
    onPick(start, Math.min(total, Math.max(start + bar, Math.ceil(hi / bar) * bar)));
  };
  /** move one end, keeping the other */
  const end = (anchor: number, tick: number) => {
    const t = free ? tick : Math.round(tick / bar) * bar;
    const other = t === anchor ? anchor + (anchor >= total ? -step : step) : t;
    onPick(Math.max(0, Math.min(anchor, other)), Math.min(total, Math.max(anchor, other)));
  };

  const down = (e: PointerEvent) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const tick = tickAt(e);
    const perPx = total / e.currentTarget.getBoundingClientRect().width;
    const dFrom = from < 0 ? Infinity : Math.abs(tick - from) / perPx;
    const dTo = from < 0 ? Infinity : Math.abs(tick - to) / perPx;
    if (Math.min(dFrom, dTo) <= HIT) drag.current = { anchor: dFrom < dTo ? to : from, create: false };
    else {
      drag.current = { anchor: tick, create: true };
      span(tick, tick);
    }
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.create) span(d.anchor, tickAt(e));
    else end(d.anchor, tickAt(e));
  };
  const up = () => {
    drag.current = null;
  };
  const key = (which: "from" | "to") => (e: KeyboardEvent) => {
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!dir || disabled || from < 0) return;
    e.preventDefault();
    if (which === "from") onPick(Math.max(0, Math.min(to - step, from + dir * step)), to);
    else onPick(from, Math.min(total, Math.max(from + step, to + dir * step)));
  };

  // what is where: one row per track, notes as dashes and audio clips as blocks
  const tracks = p.tracks.filter((t) => !t.hidden && (t.notes.length || t.clips?.length));
  const rowH = 100 / Math.max(1, tracks.length);
  const pct = (tick: number) => `${(Math.max(0, Math.min(total, tick)) / total) * 100}%`;
  const labelEvery = Math.max(1, Math.ceil(p.bars / 8));

  return (
    <div className="vx-range">
      <div className="vx-strip" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <svg viewBox={`0 0 ${total} 100`} preserveAspectRatio="none" aria-hidden="true">
          {tracks.map((t, i) => (
            <g key={t.id} fill={t.color}>
              {(t.clips ?? []).map((c) => (audioData.has(c.src) ? <rect key={c.id} x={c.tick} y={i * rowH + rowH * 0.2} width={c.len * clipTps(p, c)} height={rowH * 0.6} opacity={0.45} /> : null))}
              <path d={t.notes.map((n) => `M${n.tick} ${i * rowH + rowH * 0.35}h${n.dur}v${rowH * 0.3}h${-n.dur}z`).join("")} />
            </g>
          ))}
        </svg>
        {Array.from({ length: Math.ceil(p.bars / labelEvery) }, (_, i) => (
          <span key={i} className="vx-barno" style={{ left: pct(i * labelEvery * bar) }}>
            {i * labelEvery + 1}
          </span>
        ))}
        {from >= 0 && (
          <>
            <div className="vx-sel" style={{ left: pct(from), width: `calc(${pct(to)} - ${pct(from)})` }} />
            {(["from", "to"] as const).map((which) => (
              <div
                key={which}
                className={`vx-handle ${which}`}
                style={{ left: pct(which === "from" ? from : to) }}
                role="slider"
                tabIndex={disabled ? -1 : 0}
                aria-label={which === "from" ? "Export start" : "Export stop"}
                aria-valuemin={0}
                aria-valuemax={total}
                aria-valuenow={Math.round(which === "from" ? from : to)}
                onKeyDown={key(which)}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
