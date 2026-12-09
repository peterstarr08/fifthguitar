"use client";

import { useRef } from "react";

/** Shared rotary dial used by the rig (sources and effect devices) and the synth editor. CSS: `.cp-dial*` in composer.css. */
export interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  def: number;
  log?: boolean;
  step?: number;
  fmt?: (v: number) => string;
  onChange: (v: number) => void;
  /** Bigger dial (the rig's main controls). */
  big?: boolean;
}

const ARC0 = -135;
const ARC1 = 135;
const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
};
const arc = (cx: number, cy: number, r: number, d0: number, d1: number) => {
  const [x0, y0] = polar(cx, cy, r, d0);
  const [x1, y1] = polar(cx, cy, r, d1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

/** Rotary knob: drag up / down (Shift = fine), wheel, arrow keys, double-click resets to the default value. */
export default function Knob({ label, value, min, max, def, log, step, fmt, onChange, big }: KnobProps) {
  const toPos = (v: number) => Math.max(0, Math.min(1, log ? Math.log(Math.max(v, min) / min) / Math.log(max / min) : (v - min) / (max - min)));
  const fromPos = (p: number) => {
    const v = log ? min * Math.pow(max / min, p) : min + p * (max - min);
    const r = step ? Math.round(v / step) * step : v;
    return Math.max(min, Math.min(max, step ? Number(r.toFixed(6)) : r));
  };
  const drag = useRef<{ y: number; pos: number } | null>(null);
  const pos = toPos(value);
  const ang = ARC0 + pos * (ARC1 - ARC0);
  const [ix, iy] = polar(20, 20, 11, ang);
  const [ox, oy] = polar(20, 20, 15, ang);
  const text = fmt ? fmt(value) : Math.abs(value) >= 100 ? String(Math.round(value)) : String(Math.round(value * 100) / 100);
  const size = big ? 52 : 40;
  return (
    <div
      className={big ? "cp-dial big" : "cp-dial"}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      title={`${label}: drag, wheel or arrow keys · double-click resets`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, pos };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dy = d.y - e.clientY;
        onChange(fromPos(Math.max(0, Math.min(1, d.pos + dy / (e.shiftKey ? 600 : 150)))));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => onChange(def)}
      onWheel={(e) => {
        e.preventDefault();
        onChange(fromPos(Math.max(0, Math.min(1, pos - Math.sign(e.deltaY) * (e.shiftKey ? 0.01 : 0.04)))));
      }}
      onKeyDown={(e) => {
        const k = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
        if (!k) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(fromPos(Math.max(0, Math.min(1, pos + k * (e.shiftKey ? 0.1 : 0.02)))));
      }}
    >
      <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
        <path d={arc(20, 20, 15, ARC0, ARC1)} className="cp-dial-track" />
        {pos > 0.004 && <path d={arc(20, 20, 15, ARC0, ang)} className="cp-dial-val" />}
        <line x1={ix} y1={iy} x2={ox} y2={oy} className="cp-dial-tick" />
      </svg>
      <span className="cp-dial-v">{text}</span>
      <span className="cp-dial-l">{label}</span>
    </div>
  );
}
