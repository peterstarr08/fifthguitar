"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Engine } from "./engine";
import { EQ_MAX, EQ_MIN, EQ_PRESETS, flatEq } from "./eq";
import type { EqBand, EqType } from "./model";
import type { Store } from "./store";

const COLORS = ["#ff7fa8", "#ff9470", "#f2c14e", "#6ee7c2", "#8ab4ff", "#c79bff", "#ff7fa8", "#ff9470"];
const TYPES: [EqType, string][] = [
  ["highpass", "High-pass"],
  ["lowshelf", "Low shelf"],
  ["peaking", "Peak"],
  ["highshelf", "High shelf"],
  ["lowpass", "Low-pass"],
];
const DB = 18; // ±dB shown
const PAD = { l: 38, r: 12, t: 10, b: 20 };
const FREQS = [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const isCut = (t: EqType) => t === "highpass" || t === "lowpass";

const span = Math.log(EQ_MAX / EQ_MIN);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Parametric EQ for an imported song: eight bands drawn over the live spectrum. Drag a handle for
 * frequency/gain, wheel for Q, double-click to switch a band on/off. "Solo" auditions one band as a
 * band-pass so you can hear exactly what that slice of the spectrum contains.
 */
export default function EqPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const selRef = useRef(3);
  const [sel, setSel] = useState(3);
  const t = store.track;
  const eq = t.eq ?? flatEq();
  const band: EqBand = eq[sel];

  const edit = (f: (eq: EqBand[]) => void) => {
    const tr = store.track;
    tr.eq ??= flatEq();
    f(tr.eq);
    store.emit("mixer");
  };
  const choose = (i: number) => {
    selRef.current = i;
    setSel(i);
  };

  useEffect(() => {
    const el = box.current!;
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    let W = 0;
    let H = 0;
    let drag = -1;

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
    };
    const pw = () => W - PAD.l - PAD.r;
    const ph = () => H - PAD.t - PAD.b;
    const xOf = (f: number) => PAD.l + (Math.log(f / EQ_MIN) / span) * pw();
    const fOf = (x: number) => clamp(EQ_MIN * Math.exp(((x - PAD.l) / pw()) * span), EQ_MIN, EQ_MAX);
    const yOf = (db: number) => PAD.t + (1 - (db + DB) / (2 * DB)) * ph();
    const dbOf = (y: number) => clamp((1 - (y - PAD.t) / ph()) * 2 * DB - DB, -DB, DB);
    const bands = () => store.track.eq ?? flatEq();

    const draw = () => {
      const tr = store.track;
      g.fillStyle = "#15171c";
      g.fillRect(0, 0, W, H);

      // grid
      g.strokeStyle = "#232730";
      g.fillStyle = "#6a7285";
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.lineWidth = 1;
      g.beginPath();
      for (const f of FREQS) {
        const x = Math.round(xOf(f)) + 0.5;
        g.moveTo(x, PAD.t);
        g.lineTo(x, H - PAD.b);
      }
      for (const d of [-12, -6, 0, 6, 12]) {
        const y = Math.round(yOf(d)) + 0.5;
        g.moveTo(PAD.l, y);
        g.lineTo(W - PAD.r, y);
      }
      g.stroke();
      g.textBaseline = "alphabetic";
      for (const f of FREQS) g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), xOf(f) - 8, H - 5);
      for (const d of [-12, 0, 12]) g.fillText(`${d > 0 ? "+" : ""}${d}`, 6, yOf(d) + 3);

      // spectrum
      const an = engineRef.current?.analyser(tr.id);
      if (an) {
        const v = an.getValue() as Float32Array;
        const nyq = (an.context.sampleRate ?? 44100) / 2;
        g.beginPath();
        g.moveTo(PAD.l, H - PAD.b);
        for (let x = 0; x <= pw(); x += 2) {
          const f = fOf(PAD.l + x);
          const bin = Math.min(v.length - 1, Math.round((f / nyq) * v.length));
          const db = isFinite(v[bin]) ? v[bin] : -100;
          const y = PAD.t + (1 - clamp((db + 90) / 80, 0, 1)) * ph();
          g.lineTo(PAD.l + x, y);
        }
        g.lineTo(W - PAD.r, H - PAD.b);
        g.closePath();
        g.fillStyle = "rgba(138,180,255,.18)";
        g.fill();
      }

      // response curve
      const n = Math.max(64, Math.floor(pw() / 2));
      const r = engineRef.current?.eqResponse(tr.id, n);
      if (r) {
        g.beginPath();
        for (let i = 0; i < n; i++) {
          const x = PAD.l + (i / (n - 1)) * pw();
          const y = yOf(clamp(20 * Math.log10(Math.max(r[i], 1e-4)), -DB, DB));
          if (i) g.lineTo(x, y);
          else g.moveTo(x, y);
        }
        g.strokeStyle = "#6ee7c2";
        g.lineWidth = 2;
        g.stroke();
        g.lineWidth = 1;
      }

      // handles
      const bs = bands();
      const solo = tr.eqSolo ?? -1;
      bs.forEach((b, i) => {
        const x = xOf(b.freq);
        const y = yOf(isCut(b.type) ? 0 : b.gain);
        g.beginPath();
        g.arc(x, y, i === selRef.current ? 8 : 6, 0, Math.PI * 2);
        g.fillStyle = b.on || solo === i ? COLORS[i] : "#15171c";
        g.fill();
        g.strokeStyle = solo === i ? "#fff" : COLORS[i];
        g.lineWidth = i === selRef.current ? 2.5 : 1.5;
        g.stroke();
        g.fillStyle = b.on || solo === i ? "#15171c" : COLORS[i];
        g.textBaseline = "middle";
        g.fillText(String(i + 1), x - 3, y + 0.5);
      });
      g.lineWidth = 1;
    };

    const local = (e: PointerEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hit = (x: number, y: number) => {
      let best = -1;
      let bd = 12;
      bands().forEach((b, i) => {
        const d = Math.hypot(xOf(b.freq) - x, yOf(isCut(b.type) ? 0 : b.gain) - y);
        if (d <= bd) {
          bd = d;
          best = i;
        }
      });
      return best;
    };
    const down = (e: PointerEvent) => {
      const { x, y } = local(e);
      const i = hit(x, y);
      if (i < 0) return;
      el.setPointerCapture(e.pointerId);
      drag = i;
      choose(i);
      if (e.detail === 2) {
        edit((b) => (b[i].on = !b[i].on));
        drag = -1;
      }
    };
    const move = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (drag < 0) {
        el.style.cursor = hit(x, y) >= 0 ? "grab" : "default";
        return;
      }
      edit((b) => {
        const c = b[drag];
        c.freq = Math.round(fOf(x));
        if (!isCut(c.type)) c.gain = Math.round(dbOf(y) * 2) / 2;
        c.on = true;
      });
    };
    const up = () => (drag = -1);
    const wheel = (e: WheelEvent) => {
      const { x, y } = local(e);
      const i = hit(x, y);
      if (i < 0) return;
      e.preventDefault();
      edit((b) => (b[i].q = clamp(b[i].q * Math.exp(-e.deltaY * 0.002), 0.1, 12)));
    };

    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    resize();
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, engineRef]);

  const num = (v: string, lo: number, hi: number, fb: number) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : fb;
  };
  const soloOn = t.eqSolo === sel;

  return (
    <div className="cp-eq">
      <div className="cp-eq-bar">
        <label>
          Isolate
          <select
            value=""
            onChange={(e) => {
              const mk = EQ_PRESETS[e.target.value];
              if (mk) edit((b) => b.splice(0, 8, ...mk()));
              e.target.blur();
            }}
          >
            <option value="" disabled>Preset…</option>
            {Object.keys(EQ_PRESETS).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <span className="sep" />
        <span className="cp-band-chip" style={{ background: COLORS[sel] }}>{sel + 1}</span>
        <select value={band.type} onChange={(e) => edit((b) => { b[sel].type = e.target.value as EqType; b[sel].on = true; })} aria-label="Band type">
          {TYPES.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <label>Hz
          <input type="number" min={EQ_MIN} max={EQ_MAX} value={Math.round(band.freq)} onChange={(e) => edit((b) => (b[sel].freq = num(e.target.value, EQ_MIN, EQ_MAX, b[sel].freq)))} />
        </label>
        {!isCut(band.type) && (
          <label>dB
            <input type="number" step={0.5} min={-DB} max={DB} value={band.gain} onChange={(e) => edit((b) => (b[sel].gain = num(e.target.value, -DB, DB, b[sel].gain)))} />
          </label>
        )}
        <label>Q
          <input type="number" step={0.1} min={0.1} max={12} value={Math.round(band.q * 100) / 100} onChange={(e) => edit((b) => (b[sel].q = num(e.target.value, 0.1, 12, b[sel].q)))} />
        </label>
        {isCut(band.type) && (
          <label>Slope
            <select value={band.slope} onChange={(e) => edit((b) => (b[sel].slope = Number(e.target.value) as 12 | 24 | 48))}>
              <option value={12}>12 dB/oct</option>
              <option value={24}>24 dB/oct</option>
              <option value={48}>48 dB/oct</option>
            </select>
          </label>
        )}
        <button className={band.on ? "on" : ""} onClick={() => edit((b) => (b[sel].on = !b[sel].on))}>{band.on ? "On" : "Off"}</button>
        <button className={soloOn ? "on" : ""} onClick={() => store.setEqSolo(soloOn ? undefined : sel)} title="Hear only this band's slice of the spectrum">
          Solo band
        </button>
        <button onClick={() => edit((b) => b.splice(0, 8, ...flatEq()))}>Reset</button>
      </div>
      <div className="cp-eq-plot" ref={box}>
        <canvas ref={canvas} />
      </div>
    </div>
  );
}
