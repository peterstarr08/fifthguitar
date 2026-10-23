"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent, type RefObject } from "react";
import { PEAK_CHUNK, audioData } from "./audio";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { PPQ, barTicks, beatTicks, totalTicks, type Note, type Track } from "./model";
import { KEY_NAMES, hasScale } from "./scales";
import type { Store } from "./store";
import "./showcase.css";

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  rgb: string;
}

const rgbOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** Which of the three drum lanes a GM drum pitch sits on: kick / snare-ish / cymbals. */
const drumLane = (pitch: number) => (pitch === 36 ? 0 : pitch === 42 || pitch === 46 || pitch === 49 ? 2 : 1);

const lowerBound = (n: Note[], tick: number) => {
  let lo = 0;
  let hi = n.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (n[mid].tick < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/**
 * Show-off player: the finished piece as a full-screen, chrome-free visual meant to be filmed. Notes
 * glide toward a fixed playhead and burst into sparks as they sound, an ambient glow breathes with the
 * energy of what is playing, drums get their own lane, and an imported song's waveform ghosts behind.
 * Hidden tracks stay hidden; muted ones dim. Controls fade out while it plays; the exit button
 * (top-right, or Esc) is always one move of the mouse away.
 */
export default function Showcase({ store, engineRef, onExit }: { store: Store; engineRef: RefObject<Engine | null>; onExit: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const barEl = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const [awake, setAwake] = useState(true);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  const p = store.project;

  const wake = () => {
    setAwake(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setAwake(false), 2600);
  };
  useEffect(() => {
    idle.current = setTimeout(() => setAwake(false), 4000);
    return () => clearTimeout(idle.current);
  }, []);

  // leaving real fullscreen (Esc) leaves the view too
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) onExit();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [onExit]);

  useEffect(() => {
    const cv = canvas.current!;
    const g = cv.getContext("2d")!;
    let W = 0;
    let H = 0;
    let raf = 0;
    let last = performance.now();
    let lastTick = 0;
    let energy = 0;
    const sparks: Spark[] = [];

    // pitch range of everything visible, recomputed when the project changes
    let rangeVer = -1;
    let lo = 55;
    let hi = 75;
    let maxDur = new Map<number, number>();
    const audible = (t: Track) => (store.project.tracks.some((x) => x.solo) ? t.solo : !t.mute);

    const measure = () => {
      let mn = 127;
      let mx = 0;
      maxDur = new Map();
      for (const t of store.project.tracks) {
        if (t.hidden || t.kind === "audio") continue;
        let md = 0;
        for (const n of t.notes) {
          md = Math.max(md, n.dur);
          if (t.kind !== "drums") {
            mn = Math.min(mn, n.pitch);
            mx = Math.max(mx, n.pitch);
          }
        }
        maxDur.set(t.id, md);
      }
      if (mn > mx) [mn, mx] = [57, 72];
      const pad = 2;
      lo = mn - pad;
      hi = mx + pad;
      if (hi - lo < 13) {
        const mid = (hi + lo) / 2;
        lo = Math.floor(mid - 6.5);
        hi = lo + 13;
      }
      rangeVer = store.version;
    };

    const resize = () => {
      W = cv.clientWidth;
      H = cv.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const rr = (x: number, y: number, w: number, h: number, r: number) => {
      g.beginPath();
      g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    };

    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
      const eng = engineRef.current;
      if (!eng || !W) return;
      if (rangeVer !== store.version) measure();
      const dt = Math.min(0.05, (nowMs - last) / 1000);
      last = nowMs;

      const pr = store.project;
      const cur = eng.tick();
      const total = totalTicks(pr);
      const bar = barTicks(pr);
      const bt = beatTicks(pr);
      const visTicks = 3 * bar;
      const phX = W * 0.27;
      const ppt = (W - phX - W * 0.04) / visTicks;
      const xOf = (tk: number) => phX + (tk - cur) * ppt;
      const t0 = cur - (phX + 30) / ppt;
      const t1 = cur + (W - phX + 30) / ppt;

      const melTop = H * 0.19;
      const melBot = H * 0.67;
      const rowH = (melBot - melTop) / (hi - lo + 1);
      const drTop = H * 0.72;
      const drBot = H * 0.87;
      const tracks = pr.tracks.filter((t) => !t.hidden && t.kind !== "audio");

      // ---- energy of what is sounding right now (drives glow + playhead)
      let heat = 0;
      for (const t of tracks) {
        if (!audible(t)) continue;
        const n = t.notes;
        for (let i = lowerBound(n, cur - (maxDur.get(t.id) ?? 0)); i < n.length && n[i].tick <= cur; i++) {
          const age = cur - n[i].tick;
          if (age < n[i].dur) heat += (n[i].vel / 127) * (t.kind === "drums" ? Math.exp(-age / 240) : 0.7);
        }
      }
      // slow attack, slower release: the glow follows the music's weight, never individual hits (keeps flicker well under 3/s)
      const target = Math.min(1, heat / 4);
      energy += (target - energy) * Math.min(1, dt * (target > energy ? 2.6 : 1.2));

      // ---- background
      const bg = g.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#0c0f16");
      bg.addColorStop(1, "#171c28");
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = "lighter";
      const hues = tracks.length ? tracks : pr.tracks;
      for (let i = 0; i < 3; i++) {
        const c = hues[i % hues.length].color;
        const cx = W * (0.15 + 0.35 * i) + Math.sin(nowMs / 4200 + i * 2) * W * 0.04;
        const cy = H * (0.45 + 0.1 * Math.cos(nowMs / 5300 + i));
        const rad = Math.max(W, H) * (0.5 + energy * 0.05);
        const gr = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
        gr.addColorStop(0, `rgba(${rgbOf(c)},${0.12 + energy * 0.05})`);
        gr.addColorStop(1, `rgba(${rgbOf(c)},0)`);
        g.fillStyle = gr;
        g.fillRect(0, 0, W, H);
      }
      g.globalCompositeOperation = "source-over";

      // ---- imported song waveform, ghosted behind everything
      for (const t of pr.tracks) {
        if (t.kind !== "audio" || !t.audio || t.hidden) continue;
        const data = audioData.get(t.id);
        if (!data) continue;
        const spt = 60 / (t.audio.bpm * PPQ);
        const cps = data.buffer.sampleRate / PEAK_CHUNK;
        const mid = (melTop + melBot) / 2;
        const amp = (melBot - melTop) * 0.55;
        g.fillStyle = `rgba(${rgbOf(t.color)},${audible(t) ? 0.13 : 0.05})`;
        for (let x = 0; x < W; x += 2) {
          const a = (t.audio.start + ((cur + (x - phX) / ppt) * spt)) * cps;
          const b = (t.audio.start + ((cur + (x + 2 - phX) / ppt) * spt)) * cps;
          if (b < 0 || a >= data.peaks.length / 2) continue;
          const i0 = Math.max(0, Math.floor(a));
          const i1 = Math.min(data.peaks.length / 2 - 1, Math.max(i0, Math.ceil(b) - 1));
          const step = Math.max(1, Math.floor((i1 - i0) / 24));
          let mn = 0;
          let mx = 0;
          for (let i = i0; i <= i1; i += step) {
            mn = Math.min(mn, data.peaks[i * 2]);
            mx = Math.max(mx, data.peaks[i * 2 + 1]);
          }
          g.fillRect(x, mid - mx * amp, 2, Math.max(1, (mx - mn) * amp));
        }
      }

      // ---- beat grid
      g.lineWidth = 1;
      for (let tk = Math.floor(Math.max(0, t0) / bt) * bt; tk <= t1 && tk <= total; tk += bt) {
        const isBar = tk % bar === 0;
        const x = Math.round(xOf(tk)) + 0.5;
        g.strokeStyle = isBar ? "rgba(255,255,255,0.15)" : "rgba(255,255,255,0.07)";
        g.beginPath();
        g.moveTo(x, H * 0.14);
        g.lineTo(x, H * 0.9);
        g.stroke();
      }
      // faint end-of-piece wall
      const endX = xOf(total);
      if (endX < W) {
        g.fillStyle = "rgba(255,255,255,0.05)";
        g.fillRect(endX, H * 0.14, 2, H * 0.76);
      }

      // ---- spark spawning: every note whose onset the playhead crossed this frame
      const jumped = Math.abs(cur - lastTick) > 900 || cur < lastTick;
      if (store.playing && !jumped) {
        let spawned = 0;
        for (const t of tracks) {
          if (!audible(t)) continue;
          const n = t.notes;
          for (let i = lowerBound(n, lastTick + 0.001); i < n.length && n[i].tick <= cur && spawned < 40; i++) {
            const y = t.kind === "drums" ? drTop + (drumLane(n[i].pitch) + 0.5) * ((drBot - drTop) / 3) : melTop + (hi - n[i].pitch + 0.5) * rowH;
            const count = t.kind === "drums" ? 2 : 4;
            for (let k = 0; k < count && sparks.length < 520; k++) {
              const a = (Math.random() - 0.5) * Math.PI * 1.1;
              const sp = 60 + Math.random() * 220 * (0.5 + n[i].vel / 254);
              sparks.push({ x: phX, y, vx: Math.cos(a) * sp * 0.9, vy: Math.sin(a) * sp - 40, life: 0.5 + Math.random() * 0.6, max: 1.1, rgb: rgbOf(t.color) });
            }
            spawned++;
          }
        }
      }
      lastTick = cur;

      // ---- melodic notes
      for (const t of tracks) {
        if (t.kind === "drums") continue;
        const dim = !audible(t);
        const rgb = rgbOf(t.color);
        const n = t.notes;
        // thick enough to read even when a wide pitch range squeezes the rows (neighbours may overlap a little)
        const h = Math.max(10, Math.min(rowH * 0.9, 26));
        for (let i = lowerBound(n, t0 - (maxDur.get(t.id) ?? 0)); i < n.length && n[i].tick < t1; i++) {
          const note = n[i];
          const x = xOf(note.tick);
          const w = Math.max(note.dur * ppt - 2, 5);
          if (x + w < -4) continue;
          const y = melTop + (hi - note.pitch) * rowH + (rowH - h) / 2;
          const active = cur >= note.tick && cur < note.tick + note.dur;
          const past = x + w < phX;
          const fade = past ? Math.max(0.24, 1 - (phX - (x + w)) / (phX * 0.95)) : 1;
          const a = (dim ? 0.3 : 0.96) * fade;
          if (active && !dim) {
            const age = (cur - note.tick) / PPQ;
            g.save();
            g.shadowColor = `rgba(${rgb},0.55)`;
            g.shadowBlur = 12 + 5 * Math.exp(-age * 3);
            g.fillStyle = `rgba(${rgb},0.97)`;
            rr(x, y - 1, w, h + 2, 6);
            g.fill();
            g.restore();
            g.fillStyle = "rgba(255,255,255,0.26)";
            rr(x + 2, y + 1, Math.max(0, w - 4), Math.max(2, h * 0.28), 3);
            g.fill();
          } else {
            const gr = g.createLinearGradient(0, y, 0, y + h);
            gr.addColorStop(0, `rgba(${rgb},${a})`);
            gr.addColorStop(1, `rgba(${rgb},${a * 0.62})`);
            g.fillStyle = gr;
            rr(x, y, w, h, 5);
            g.fill();
            g.fillStyle = `rgba(255,255,255,${0.22 * fade * (dim ? 0.3 : 1)})`;
            rr(x + 2, y + 1, Math.max(0, w - 4), Math.max(1.5, h * 0.24), 3);
            g.fill();
          }
          if (note.glide && w > 14) {
            g.fillStyle = `rgba(255,255,255,${0.8 * fade})`;
            g.beginPath();
            g.moveTo(x + w - 11, y + h / 2 - 4);
            g.lineTo(x + w - 3, y + h / 2);
            g.lineTo(x + w - 11, y + h / 2 + 4);
            g.fill();
          }
        }
      }

      // ---- drums: pulses on three lanes (kick, snare/clap, cymbals)
      const laneH = (drBot - drTop) / 3;
      g.fillStyle = "rgba(255,255,255,0.03)";
      for (let l = 0; l < 3; l++) g.fillRect(0, drTop + l * laneH + laneH / 2 - 0.5, W, 1);
      for (const t of tracks) {
        if (t.kind !== "drums") continue;
        const dim = !audible(t);
        const rgb = rgbOf(t.color);
        const n = t.notes;
        for (let i = lowerBound(n, t0 - 1); i < n.length && n[i].tick < t1; i++) {
          const note = n[i];
          const x = xOf(note.tick);
          const lane = drumLane(note.pitch);
          const y = drTop + (lane + 0.5) * laneH;
          const r = (lane === 0 ? 8 : lane === 1 ? 6.5 : 4.5) + (note.vel / 127) * 4;
          const past = x < phX;
          const fade = past ? Math.max(0.2, 1 - (phX - x) / (phX * 0.9)) : 1;
          const age = (cur - note.tick) / PPQ; // beats since the hit
          g.fillStyle = `rgba(${rgb},${(dim ? 0.28 : 0.95) * fade})`;
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.fill();
          if (age >= 0 && age < 0.6 && !dim) {
            g.strokeStyle = `rgba(${rgb},${0.38 * (1 - age / 0.6)})`;
            g.lineWidth = 1.5;
            g.beginPath();
            g.arc(phX, y, r + age * 90, 0, Math.PI * 2);
            g.stroke();
          }
        }
      }

      // ---- playhead
      const lg = g.createLinearGradient(0, H * 0.1, 0, H * 0.92);
      lg.addColorStop(0, "rgba(255,255,255,0)");
      lg.addColorStop(0.5, `rgba(255,255,255,${0.6 + energy * 0.15})`);
      lg.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = lg;
      g.fillRect(phX - 1, H * 0.1, 2, H * 0.82);
      g.globalCompositeOperation = "lighter";
      const glow = g.createLinearGradient(phX - 46, 0, phX + 46, 0);
      glow.addColorStop(0, "rgba(255,255,255,0)");
      glow.addColorStop(0.5, `rgba(255,255,255,${0.05 + energy * 0.04})`);
      glow.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = glow;
      g.fillRect(phX - 46, H * 0.1, 92, H * 0.82);

      // ---- sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= dt;
        if (s.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vy += 120 * dt;
        s.vx *= 1 - dt * 1.4;
        const k = s.life / s.max;
        g.fillStyle = `rgba(${s.rgb},${Math.min(1, k * 1.4) * 0.65})`;
        g.beginPath();
        g.arc(s.x, s.y, 1 + 2.4 * k, 0, Math.PI * 2);
        g.fill();
      }
      g.globalCompositeOperation = "source-over";

      // ---- progress readout (DOM, written directly so React never re-renders per frame)
      const secPerTick = 60 / (pr.tempo * PPQ);
      if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, cur / total)})`;
      barEl.current?.setAttribute("aria-valuenow", String(Math.round(Math.min(1, cur / total) * 100)));
      if (clock.current) clock.current.textContent = `${mmss(cur * secPerTick)} / ${mmss(total * secPerTick)}`;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    resize();
    measure();
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [store, engineRef]);

  const eng = () => engineRef.current;
  const seekFrac = (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    eng()?.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * totalTicks(store.project));
  };
  const sub = [hasScale(p) ? `${KEY_NAMES[p.key]} ${p.scale}` : "", `${p.tempo} BPM`, `${p.beatsPerBar}/${p.beatUnit}`].filter(Boolean).join("  ·  ");
  const visible = p.tracks.filter((t) => !t.hidden && t.kind !== "audio");
  const anySolo = p.tracks.some((t) => t.solo);

  return (
    <div className={`sc${awake || !store.playing ? " awake" : ""}`} onPointerMove={wake} onPointerDown={wake} role="dialog" aria-label="Show-off player">
      <canvas ref={canvas} className="sc-canvas" />
      <button className="sc-exit" onClick={onExit} aria-label="Exit show-off view" title="Exit (Esc)">
        <Icon name="close" size={20} />
      </button>
      <header className="sc-title">
        <h1>{p.name || "Untitled"}</h1>
        <p>{sub}</p>
      </header>
      {!store.playing && (
        <button className="sc-big" onClick={() => void eng()?.play()} aria-label="Play">
          <Icon name="play" size={46} />
        </button>
      )}
      <footer className="sc-foot">
        <ul className="sc-legend">
          {visible.map((t) => (
            <li key={t.id} style={{ ["--c" as string]: t.color, opacity: (anySolo ? t.solo : !t.mute) ? 1 : 0.35 }}>
              <Icon name={t.kind} size={15} />
              {t.name}
            </li>
          ))}
        </ul>
        <div className="sc-controls">
          <div className="sc-btns">
            <button onClick={() => eng()?.seek(0)} aria-label="Restart" title="Restart"><Icon name="restart" size={18} /></button>
            <button onClick={() => void eng()?.toggle()} aria-label={store.playing ? "Pause" : "Play"} title="Play / pause (Space)"><Icon name={store.playing ? "pause" : "play"} size={20} /></button>
          </div>
          <div className="sc-bar" ref={barEl} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seekFrac(e); }} onPointerMove={(e) => e.buttons && seekFrac(e)} role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}>
            <div className="sc-fill" ref={fill} />
          </div>
          <span className="sc-time mono" ref={clock}>0:00 / 0:00</span>
          <div className="sc-btns">
            <button className={store.loop ? "on" : ""} onClick={() => store.toggle("loop")} aria-label="Loop" aria-pressed={store.loop} title="Loop"><Icon name="loop" size={18} /></button>
          </div>
        </div>
      </footer>
    </div>
  );
}
