"use client";

import { P } from "./theme";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { Engine } from "./engine";
import { EQ_MAX, EQ_MAX_BANDS, EQ_MIN, EQ_PRESETS, eqBand, hasGain, isCut, typeAt } from "./eq";
import Icon from "./Icon";
import Knob from "./Knob";
import type { EqBand, EqType } from "./model";
import type { Store } from "./store";
import "./eq.css";

/*
 * Parametric EQ editor (FabFilter Pro-Q style). Any number of bands: double-click the curve to add one where you clicked, drag a
 * point to move it (Shift = fine), wheel over it for Q, double-click it to bypass, Alt-click / right-click / Delete to remove.
 * The selected band also has dials. Every band's own curve is drawn in its colour under the total; behind it the live spectrum
 * after the EQ (filled) and before it (thin line), as smoothed curves. Curves come from real BiquadFilterNodes (getFrequencyResponse
 * on a scratch offline context), so what is drawn is exactly what the engine plays.
 */

const COLORS = ["#ff7fa8", "#ff9470", "#f2c14e", "#b7e36b", "#6ee7c2", "#5fd0f0", "#8ab4ff", "#c79bff", "#f78fe0", "#ffb38a", "#e8d36a", "#8ee3a6", "#7fdcd2", "#86b9ff", "#a89bff", "#e59bff"];
const TYPES: { t: EqType; label: string; icon: string }[] = [
  { t: "highpass", label: "Low cut", icon: "M2 14 C6 14 7 4 12 4 L22 4" },
  { t: "lowshelf", label: "Low shelf", icon: "M2 4 C8 4 10 10 14 10 L22 10" },
  { t: "peaking", label: "Bell", icon: "M2 12 C8 12 9 3 12 3 S16 12 22 12" },
  { t: "notch", label: "Notch", icon: "M2 5 C9 5 10 15 12 15 S15 5 22 5" },
  { t: "bandpass", label: "Band pass", icon: "M2 15 C8 15 9 4 12 4 S16 15 22 15" },
  { t: "highshelf", label: "High shelf", icon: "M2 10 L10 10 C14 10 16 4 22 4" },
  { t: "lowpass", label: "High cut", icon: "M2 4 L12 4 C17 4 18 14 22 14" },
];
const SLOPES: EqBand["slope"][] = [12, 24, 36, 48];
const RANGES = [6, 12, 24, 30];
const FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const PAD = { l: 34, r: 34, t: 10, b: 18 };
const N = 320; // points across the plot for curves and spectrum
const SPEC_TOP = -10; // dB at the top of the spectrum scale (right axis)
const SPEC_RANGE = 80; // dB shown by the spectrum scale
const TILT = 3; // dB / octave around 1 kHz, so music doesn't read as all bass (the way Pro-Q shows it)

type Analyze = "both" | "post" | "off";
const span = Math.log(EQ_MAX / EQ_MIN);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmtHz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${Math.round(v)} Hz`);
const fmtDb = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;
const typeLabel = (t: EqType) => TYPES.find((x) => x.t === t)?.label ?? t;
/** Q of cut bands is the Web Audio resonance in dB (Tone only takes Q >= 0, so 0 dB is the flattest); of the others the usual bandwidth Q. */
const qRange = (t: EqType) => (isCut(t) ? { min: 0, max: 18, def: 0, log: false } : { min: 0.1, max: 18, def: t === "notch" ? 4 : 1, log: true });
const stages = (b: EqBand) => (isCut(b.type) ? b.slope / 12 : 1);

export default function EqPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const t = store.track;
  const bands = t.eq ?? [];
  const [selRaw, setSel] = useState(0);
  const sel = bands.length ? Math.min(selRaw, bands.length - 1) : -1;
  const [range, setRange] = useState(12);
  const [analyze, setAnalyze] = useState<Analyze>("both");
  // what the drawing loop reads (it lives in one effect, so it sees these through refs)
  const view = useRef({ sel, range, analyze });
  useEffect(() => {
    view.current = { sel, range, analyze };
  }, [sel, range, analyze]);

  const setBands = (next: EqBand[], solo = t.eqSolo) => store.setEq(t.id, next, solo !== undefined && solo < next.length ? solo : undefined);
  const patch = (i: number, p: Partial<EqBand>) => setBands(bands.map((b, k) => (k === i ? { ...b, ...p } : b)));
  const remove = (i: number) => {
    const solo = t.eqSolo === i ? undefined : t.eqSolo !== undefined && t.eqSolo > i ? t.eqSolo - 1 : t.eqSolo;
    store.setEq(t.id, bands.filter((_, k) => k !== i), solo);
    setSel(Math.max(0, i - 1));
  };
  const add = (b: EqBand) => {
    if (bands.length >= EQ_MAX_BANDS) return store.toast(`An EQ has at most ${EQ_MAX_BANDS} bands.`, 2500);
    setBands([...bands, b]);
    setSel(bands.length);
  };

  useEffect(() => {
    const el = box.current!;
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    let W = 0;
    let H = 0;
    const freqs = new Float32Array(N);
    const xs = new Float32Array(N);
    const mag = new Float32Array(N);
    const phase = new Float32Array(N);
    const specPost = new Float32Array(N).fill(-140);
    const specPre = new Float32Array(N).fill(-140);
    let hover = -1;
    let drag: { i: number; x: number; y: number; f: number; gain: number; fine: boolean } | null = null;

    // a scratch filter on an offline context: getFrequencyResponse gives exactly what the engine's BiquadFilterNodes do
    const rate = (() => {
      try {
        return engineRef.current?.analyser(store.track.id)?.context.sampleRate ?? 48000;
      } catch {
        return 48000;
      }
    })();
    const octx = new OfflineAudioContext(1, 128, rate);
    const biq = octx.createBiquadFilter();
    const respCache = new Map<string, Float32Array>(); // band params -> dB curve

    const pw = () => W - PAD.l - PAD.r;
    const ph = () => H - PAD.t - PAD.b;
    const xOf = (f: number) => PAD.l + (Math.log(f / EQ_MIN) / span) * pw();
    const fOf = (x: number) => clamp(EQ_MIN * Math.exp(((x - PAD.l) / pw()) * span), EQ_MIN, EQ_MAX);
    const R = () => view.current.range;
    const yOf = (db: number) => PAD.t + (1 - (clamp(db, -R() * 1.1, R() * 1.1) + R()) / (2 * R())) * ph();
    const dbOf = (y: number) => clamp((1 - (y - PAD.t) / ph()) * 2 * R() - R(), -R(), R());
    const ySpec = (db: number) => PAD.t + clamp((SPEC_TOP - db) / SPEC_RANGE, 0, 1) * ph();
    const bandsNow = () => store.track.eq ?? [];
    const handleY = (b: EqBand) => yOf(hasGain(b.type) ? b.gain : 0);

    const layout = () => {
      for (let i = 0; i < N; i++) {
        xs[i] = PAD.l + (i / (N - 1)) * pw();
        freqs[i] = EQ_MIN * Math.exp((i / (N - 1)) * span);
      }
      respCache.clear();
    };
    /** One band's response in dB at the N plot frequencies. */
    const response = (b: EqBand) => {
      const key = `${b.type}|${b.freq}|${b.gain}|${b.q}|${b.slope}`;
      const hit = respCache.get(key);
      if (hit) return hit;
      biq.type = b.type;
      biq.frequency.value = b.freq;
      biq.Q.value = b.q;
      biq.gain.value = b.gain;
      biq.getFrequencyResponse(freqs, mag, phase);
      const n = stages(b);
      const out = new Float32Array(N);
      for (let i = 0; i < N; i++) out[i] = 20 * Math.log10(Math.max(mag[i], 1e-6)) * n;
      if (respCache.size > 200) respCache.clear();
      respCache.set(key, out);
      return out;
    };

    /** Average the analyser's bins into the plot's log-spaced columns, with tilt, then smooth in time (fast up, slow down) and across. */
    const spectrum = (which: "pre" | "post", into: Float32Array) => {
      const an = engineRef.current?.analyser(store.track.id, which);
      if (!an) return false;
      const v = an.getValue() as Float32Array;
      const bins = v.length;
      const hzPerBin = an.context.sampleRate / 2 / bins;
      const raw = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const f0 = i ? Math.sqrt(freqs[i - 1] * freqs[i]) : freqs[0];
        const f1 = i < N - 1 ? Math.sqrt(freqs[i] * freqs[i + 1]) : freqs[i];
        const b0 = f0 / hzPerBin;
        const b1 = f1 / hzPerBin;
        let db: number;
        if (Math.floor(b1) - Math.ceil(b0) >= 1) {
          let p = 0;
          let k = 0;
          for (let b = Math.ceil(b0); b <= Math.floor(b1) && b < bins; b++) {
            p += Math.pow(10, (isFinite(v[b]) ? v[b] : -160) / 10);
            k++;
          }
          db = 10 * Math.log10(p / Math.max(1, k) + 1e-20);
        } else {
          // low end: fewer bins than columns, interpolate
          const c = (freqs[i] / hzPerBin) | 0;
          const fr = freqs[i] / hzPerBin - c;
          const a = isFinite(v[c]) ? v[c] : -160;
          const bb = isFinite(v[Math.min(bins - 1, c + 1)]) ? v[Math.min(bins - 1, c + 1)] : -160;
          db = a + (bb - a) * fr;
        }
        raw[i] = db + TILT * Math.log2(freqs[i] / 1000);
      }
      for (let i = 0; i < N; i++) {
        const s = (raw[Math.max(0, i - 2)] + raw[Math.max(0, i - 1)] * 2 + raw[i] * 3 + raw[Math.min(N - 1, i + 1)] * 2 + raw[Math.min(N - 1, i + 2)]) / 9;
        into[i] = s > into[i] ? into[i] + (s - into[i]) * 0.6 : into[i] + (s - into[i]) * 0.12;
      }
      return true;
    };

    /** A smooth path through the points (midpoint quadratic curves). */
    const smoothPath = (ys: (i: number) => number) => {
      g.moveTo(xs[0], ys(0));
      for (let i = 1; i < N - 1; i++) {
        const mx = (xs[i] + xs[i + 1]) / 2;
        const my = (ys(i) + ys(i + 1)) / 2;
        g.quadraticCurveTo(xs[i], ys(i), mx, my);
      }
      g.lineTo(xs[N - 1], ys(N - 1));
    };

    const draw = () => {
      if (!W || !H) return;
      const tr = store.track;
      const bs = bandsNow();
      const { sel: selected, analyze: an } = view.current;
      const solo = tr.eqSolo ?? -1;
      g.clearRect(0, 0, W, H);
      g.fillStyle = P.deep;
      g.fillRect(0, 0, W, H);

      // grid + labels: frequencies along the bottom, EQ dB on the left, spectrum dB on the right
      g.lineWidth = 1;
      g.strokeStyle = P.panel;
      g.beginPath();
      for (const f of FREQS) {
        const x = Math.round(xOf(f)) + 0.5;
        g.moveTo(x, PAD.t);
        g.lineTo(x, H - PAD.b);
      }
      const step = R() <= 6 ? 2 : R() <= 12 ? 3 : 6;
      for (let d = -R(); d <= R(); d += step) {
        const y = Math.round(yOf(d)) + 0.5;
        g.moveTo(PAD.l, y);
        g.lineTo(W - PAD.r, y);
      }
      g.stroke();
      g.strokeStyle = P.line;
      g.beginPath();
      g.moveTo(PAD.l, Math.round(yOf(0)) + 0.5);
      g.lineTo(W - PAD.r, Math.round(yOf(0)) + 0.5);
      g.stroke();
      g.font = "10px 'JetBrains Mono', ui-monospace, monospace";
      g.fillStyle = P.dim;
      g.textBaseline = "alphabetic";
      g.textAlign = "center";
      for (const f of FREQS.slice(0, -1)) g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), clamp(xOf(f), PAD.l + 8, W - PAD.r - 8), H - 5);
      g.textAlign = "right";
      for (let d = -R(); d <= R(); d += step * 2) g.fillText(`${d > 0 ? "+" : ""}${d}`, PAD.l - 6, yOf(d) + 3);
      g.textAlign = "left";
      for (let d = SPEC_TOP - 20; d >= SPEC_TOP - SPEC_RANGE + 10; d -= 20) g.fillText(String(d), W - PAD.r + 5, ySpec(d) + 3);

      // live spectrum: after the EQ filled, before it as a thin line
      if (an !== "off") {
        if (an === "both" && spectrum("pre", specPre)) {
          g.beginPath();
          smoothPath((i) => ySpec(specPre[i]));
          g.strokeStyle = "rgba(170,180,200,.35)";
          g.lineWidth = 1;
          g.stroke();
        }
        if (spectrum("post", specPost)) {
          g.beginPath();
          smoothPath((i) => ySpec(specPost[i]));
          g.lineTo(xs[N - 1], H - PAD.b);
          g.lineTo(xs[0], H - PAD.b);
          g.closePath();
          const grad = g.createLinearGradient(0, PAD.t, 0, H - PAD.b);
          grad.addColorStop(0, "rgba(120,160,255,.42)");
          grad.addColorStop(1, "rgba(120,160,255,.04)");
          g.fillStyle = grad;
          g.fill();
          g.beginPath();
          smoothPath((i) => ySpec(specPost[i]));
          g.strokeStyle = "rgba(150,185,255,.7)";
          g.lineWidth = 1.2;
          g.stroke();
        }
      }

      // each band's own curve, filled from 0 dB in its colour (the selected one stronger)
      const total = new Float32Array(N);
      const y0 = yOf(0);
      bs.forEach((b, i) => {
        const r = response(b);
        const active = solo >= 0 ? i === solo : b.on;
        if (active && solo < 0) for (let k = 0; k < N; k++) total[k] += r[k];
        if (!b.on && solo !== i) return;
        g.beginPath();
        g.moveTo(xs[0], y0);
        for (let k = 0; k < N; k++) g.lineTo(xs[k], yOf(r[k]));
        g.lineTo(xs[N - 1], y0);
        g.closePath();
        g.globalAlpha = i === selected ? 0.3 : i === hover ? 0.2 : 0.1;
        g.fillStyle = COLORS[i % COLORS.length];
        g.fill();
        g.globalAlpha = i === selected ? 0.9 : 0.35;
        g.strokeStyle = COLORS[i % COLORS.length];
        g.lineWidth = 1;
        g.beginPath();
        for (let k = 0; k < N; k++) (k ? g.lineTo : g.moveTo).call(g, xs[k], yOf(r[k]));
        g.stroke();
        g.globalAlpha = 1;
      });

      // the total response
      g.beginPath();
      for (let k = 0; k < N; k++) (k ? g.lineTo : g.moveTo).call(g, xs[k], yOf(total[k]));
      g.strokeStyle = solo >= 0 ? "rgba(255,255,255,.35)" : P.text;
      g.lineWidth = 2;
      g.stroke();
      g.lineWidth = 1;

      // band points
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = "bold 10px system-ui, sans-serif";
      bs.forEach((b, i) => {
        const x = xOf(b.freq);
        const y = handleY(b);
        const c = COLORS[i % COLORS.length];
        const big = i === selected || i === hover;
        g.beginPath();
        g.arc(x, y, big ? 9 : 7.5, 0, Math.PI * 2);
        g.fillStyle = b.on ? c : P.deep;
        g.fill();
        g.strokeStyle = solo === i ? "#fff" : c;
        g.lineWidth = i === selected ? 2.5 : 1.5;
        g.stroke();
        if (i === selected) {
          g.beginPath();
          g.arc(x, y, 13, 0, Math.PI * 2);
          g.strokeStyle = c;
          g.globalAlpha = 0.4;
          g.lineWidth = 1;
          g.stroke();
          g.globalAlpha = 1;
        }
        g.fillStyle = b.on ? P.deep : c;
        g.fillText(String(i + 1), x, y + 0.5);
      });
      g.lineWidth = 1;

      // readout next to the band under the pointer / being dragged
      const ri = drag ? drag.i : hover;
      const rb = bs[ri];
      if (rb) {
        const lines = [`${typeLabel(rb.type)}${rb.on ? "" : " (off)"}`, fmtHz(rb.freq), hasGain(rb.type) ? fmtDb(rb.gain) : isCut(rb.type) ? `${rb.slope} dB/oct` : `Q ${rb.q.toFixed(2)}`];
        g.font = "11px system-ui, sans-serif";
        const w = Math.max(...lines.map((l) => g.measureText(l).width)) + 14;
        const hh = lines.length * 14 + 8;
        let bx = xOf(rb.freq) + 16;
        if (bx + w > W - PAD.r) bx = xOf(rb.freq) - 16 - w;
        const by = clamp(handleY(rb) - hh / 2, PAD.t, H - PAD.b - hh);
        g.fillStyle = "rgba(20,23,29,.92)";
        g.strokeStyle = COLORS[ri % COLORS.length];
        g.beginPath();
        g.roundRect(bx, by, w, hh, 5);
        g.fill();
        g.stroke();
        g.fillStyle = P.text;
        g.textAlign = "left";
        g.textBaseline = "top";
        lines.forEach((l, k) => g.fillText(l, bx + 7, by + 5 + k * 14));
      }
      if (!bs.length) {
        g.fillStyle = P.dim;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.font = "12px system-ui, sans-serif";
        g.fillText("Double-click anywhere on the curve to add a band", PAD.l + pw() / 2, PAD.t + ph() / 2);
      }
    };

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
      layout();
      draw();
    };

    const local = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const hit = (x: number, y: number) => {
      let best = -1;
      let bd = 14;
      bandsNow().forEach((b, i) => {
        const d = Math.hypot(xOf(b.freq) - x, handleY(b) - y);
        if (d <= bd) {
          bd = d;
          best = i;
        }
      });
      return best;
    };
    const write = (i: number, p: Partial<EqBand>) => {
      const bs = bandsNow();
      if (!bs[i]) return;
      store.setEq(store.track.id, bs.map((b, k) => (k === i ? { ...b, ...p } : b)), store.track.eqSolo);
    };
    const del = (i: number) => {
      const tr = store.track;
      const bs = bandsNow();
      const solo = tr.eqSolo === i ? undefined : tr.eqSolo !== undefined && tr.eqSolo > i ? tr.eqSolo - 1 : tr.eqSolo;
      store.setEq(tr.id, bs.filter((_, k) => k !== i), solo);
      setSel(Math.max(0, i - 1));
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      el.focus({ preventScroll: true });
      const { x, y } = local(e);
      const i = hit(x, y);
      if (i < 0) return;
      if (e.altKey) return del(i);
      setSel(i);
      const b = bandsNow()[i];
      el.setPointerCapture(e.pointerId);
      drag = { i, x, y, f: b.freq, gain: b.gain, fine: e.shiftKey };
    };
    const move = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (!drag) {
        const h = hit(x, y);
        if (h !== hover) hover = h;
        el.style.cursor = h >= 0 ? "grab" : "crosshair";
        return;
      }
      const b = bandsNow()[drag.i];
      if (!b) return;
      const k = e.shiftKey ? 0.2 : 1; // Shift = fine
      const f = clamp(drag.f * Math.exp(((x - drag.x) / pw()) * span * k), EQ_MIN, EQ_MAX);
      const p: Partial<EqBand> = { freq: Math.round(f * 10) / 10 };
      if (hasGain(b.type)) p.gain = Math.round(clamp(drag.gain + (dbOf(y) - dbOf(drag.y)) * k, -30, 30) * 10) / 10;
      write(drag.i, p);
    };
    const up = () => (drag = null);
    const leave = () => {
      if (!drag) hover = -1;
    };
    const dbl = (e: MouseEvent) => {
      const { x, y } = local(e);
      const i = hit(x, y);
      if (i >= 0) return write(i, { on: !bandsNow()[i].on });
      if (x < PAD.l || x > W - PAD.r || y < PAD.t || y > H - PAD.b) return;
      const bs = bandsNow();
      if (bs.length >= EQ_MAX_BANDS) return store.toast(`An EQ has at most ${EQ_MAX_BANDS} bands.`, 2500);
      const f = Math.round(fOf(x));
      const type = typeAt(f);
      store.setEq(store.track.id, [...bs, eqBand(type, f, hasGain(type) ? Math.round(dbOf(y) * 2) / 2 : 0, isCut(type) ? 0 : 1)], store.track.eqSolo);
      setSel(bs.length);
    };
    const ctx = (e: MouseEvent) => {
      const { x, y } = local(e);
      const i = hit(x, y);
      if (i < 0) return;
      e.preventDefault();
      del(i);
    };
    const wheel = (e: WheelEvent) => {
      const { x, y } = local(e);
      let i = hit(x, y);
      if (i < 0) i = view.current.sel;
      const b = bandsNow()[i];
      if (!b) return;
      e.preventDefault();
      const r = qRange(b.type);
      const q = r.log ? b.q * Math.exp(-Math.sign(e.deltaY) * (e.shiftKey ? 0.03 : 0.12)) : b.q - Math.sign(e.deltaY) * (e.shiftKey ? 0.2 : 1);
      write(i, { q: Math.round(clamp(q, r.min, r.max) * 100) / 100 });
    };
    const key = (e: KeyboardEvent) => {
      const i = view.current.sel;
      const b = bandsNow()[i];
      if (!b) return;
      const fine = e.shiftKey ? 0.25 : 1;
      if (e.key === "Delete" || e.key === "Backspace") del(i);
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") write(i, { freq: Math.round(clamp(b.freq * Math.pow(2, (e.key === "ArrowRight" ? 1 : -1) * fine / 12), EQ_MIN, EQ_MAX) * 10) / 10 });
      else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && hasGain(b.type)) write(i, { gain: Math.round(clamp(b.gain + (e.key === "ArrowUp" ? 0.5 : -0.5) * fine, -30, 30) * 10) / 10 });
      else return;
      e.preventDefault();
      e.stopPropagation(); // keep the Composer's note shortcuts out of it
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
    el.addEventListener("pointerleave", leave);
    el.addEventListener("dblclick", dbl);
    el.addEventListener("contextmenu", ctx);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("keydown", key);
    resize();
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("dblclick", dbl);
      el.removeEventListener("contextmenu", ctx);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("keydown", key);
    };
  }, [store, engineRef]);

  const b = sel >= 0 ? bands[sel] : undefined;
  const soloOn = b !== undefined && t.eqSolo === sel;
  const qr = b ? qRange(b.type) : null;
  const color = (i: number) => COLORS[i % COLORS.length];

  return (
    <div className="cp-peq">
      <div className="cp-peq-bar">
        <select
          value=""
          aria-label="EQ preset"
          onChange={(e) => {
            const mk = EQ_PRESETS[e.target.value];
            if (mk) {
              store.setEq(t.id, mk(), undefined);
              setSel(0);
            }
            e.target.blur();
          }}
        >
          <option value="" disabled>Presets…</option>
          {Object.keys(EQ_PRESETS).map((n) => <option key={n}>{n}</option>)}
        </select>
        <span className="cp-dim">{bands.length} / {EQ_MAX_BANDS} bands</span>
        <span className="cp-spacer" />
        <div className="cp-peq-seg" role="radiogroup" aria-label="Analyzer">
          <span>Analyzer</span>
          {(["both", "post", "off"] as Analyze[]).map((a) => (
            <button key={a} role="radio" aria-checked={analyze === a} className={analyze === a ? "on" : ""} onClick={() => setAnalyze(a)} title={a === "both" ? "Spectrum after the EQ (filled) and before it (line)" : a === "post" ? "Spectrum after the EQ only" : "No spectrum"}>
              {a === "both" ? "Pre + post" : a === "post" ? "Post" : "Off"}
            </button>
          ))}
        </div>
        <div className="cp-peq-seg" role="radiogroup" aria-label="Display range">
          <span>Range</span>
          {RANGES.map((r) => (
            <button key={r} role="radio" aria-checked={range === r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>±{r}</button>
          ))}
        </div>
        <button disabled={!bands.length} onClick={() => store.setEq(t.id, [], undefined)} title="Remove every band (flat)">Clear</button>
      </div>

      <div className="cp-peq-plot" ref={box} tabIndex={0} aria-label="EQ curve: double-click to add a band, drag a point to move it, wheel for Q, Alt-click or Delete removes it">
        <canvas ref={canvas} />
      </div>

      <div className="cp-peq-bands">
        <div className="cp-peq-chips" role="listbox" aria-label="Bands">
          {bands.map((x, i) => (
            <button
              key={i}
              role="option"
              aria-selected={i === sel}
              className={`cp-peq-chip${i === sel ? " sel" : ""}${x.on ? "" : " off"}`}
              style={{ ["--bc" as string]: color(i) }}
              onClick={() => setSel(i)}
              title={`${typeLabel(x.type)} ${fmtHz(x.freq)}${hasGain(x.type) ? ` ${fmtDb(x.gain)}` : ""}`}
            >
              <b>{i + 1}</b>
              <svg viewBox="0 0 24 18" width="20" height="15" aria-hidden="true"><path d={TYPES.find((y) => y.t === x.type)?.icon} /></svg>
            </button>
          ))}
          <button
            className="cp-peq-chip add"
            disabled={bands.length >= EQ_MAX_BANDS}
            onClick={() => add(eqBand("peaking", 1000))}
            title="Add a bell band at 1 kHz (or double-click the curve where you want it)"
            aria-label="Add a band"
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        {b && qr ? (
          <div className="cp-peq-edit" style={{ ["--cat" as string]: color(sel) }}>
            <div className="cp-peq-types" role="radiogroup" aria-label="Band type">
              {TYPES.map((y) => (
                <button
                  key={y.t}
                  role="radio"
                  aria-checked={b.type === y.t}
                  aria-label={y.label}
                  title={y.label}
                  className={b.type === y.t ? "on" : ""}
                  onClick={() => {
                    if (y.t === b.type) return;
                    const qr2 = qRange(y.t);
                    patch(sel, { type: y.t, on: true, q: isCut(y.t) !== isCut(b.type) ? qr2.def : clamp(b.q, qr2.min, qr2.max) });
                  }}
                >
                  <svg viewBox="0 0 24 18" width="24" height="18" aria-hidden="true"><path d={y.icon} /></svg>
                </button>
              ))}
            </div>
            <div className="cp-rig-dials">
              <Knob big label="Freq" value={b.freq} min={EQ_MIN} max={EQ_MAX} log def={1000} fmt={fmtHz} onChange={(v) => patch(sel, { freq: Math.round(v * 10) / 10 })} />
              {hasGain(b.type) && <Knob big label="Gain" value={b.gain} min={-30} max={30} step={0.1} def={0} fmt={fmtDb} onChange={(v) => patch(sel, { gain: v })} />}
              <Knob
                big
                label={isCut(b.type) ? "Reso" : "Q"}
                value={clamp(b.q, qr.min, qr.max)}
                min={qr.min}
                max={qr.max}
                log={qr.log}
                step={0.01}
                def={qr.def}
                fmt={(v) => (isCut(b.type) ? `${v > 0 ? "+" : ""}${v.toFixed(1)} dB` : v.toFixed(2))}
                onChange={(v) => patch(sel, { q: v })}
              />
            </div>
            {isCut(b.type) && (
              <div className="cp-rig-choice" role="radiogroup" aria-label="Slope">
                <span>Slope</span>
                <div>
                  {SLOPES.map((s) => (
                    <button key={s} role="radio" aria-checked={b.slope === s} className={b.slope === s ? "on" : ""} onClick={() => patch(sel, { slope: s })}>{s}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="cp-peq-acts">
              <button className={`cp-rig-power${b.on ? " on" : ""}`} aria-pressed={b.on} onClick={() => patch(sel, { on: !b.on })} title="Bypass this band (or double-click its point)">{b.on ? "On" : "Off"}</button>
              <button className={soloOn ? "on" : ""} aria-pressed={soloOn} onClick={() => store.setEqSolo(soloOn ? undefined : sel)} title="Listen: hear only this band's slice of the spectrum">Listen</button>
              <button className="cp-mini cp-del" onClick={() => remove(sel)} aria-label={`Remove band ${sel + 1}`} title="Remove this band (or Alt-click / right-click its point)"><Icon name="close" size={12} /></button>
            </div>
          </div>
        ) : (
          <span className="cp-hint">Double-click the curve to add a band where you want it, or use +.</span>
        )}
      </div>
    </div>
  );
}
