"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent, type RefObject } from "react";
import { PEAK_CHUNK, audioData, type AudioData } from "./audio";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { PPQ, padFor, padsOf, barTicks, beatTicks, clipTps, ticksPerSec, totalTicks, withCrossfades, type Clip, type Note, type Track } from "./model";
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
  /** 0 spark, 1 mote (ambient dust, takes the live grade colour), 2 bokeh (big soft glow), 3 trail (streams off a sounding note) */
  kind: 0 | 1 | 2 | 3;
  r: number;
}

const rgbOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** hsl -> "r,g,b" for rgba() strings */
const hslRgb = (h: number, sPct: number, lPct: number) => {
  const sat = sPct / 100;
  const l = lPct / 100;
  const a = sat * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `${f(0)},${f(8)},${f(4)}`;
};
const moodName = (m: number) => (m < 0.2 ? "Calm" : m < 0.45 ? "Flowing" : m < 0.7 ? "Driving" : "Intense");
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** Which of the three drum lanes a GM drum pitch sits on: kick / snare-ish / cymbals. */
const drumLane = (t: Track, pitch: number) => {
  const sound = padFor(padsOf(t), pitch)?.sound;
  return sound === "kick" ? 0 : sound === "hat" || sound === "ohat" || sound === "crash" ? 2 : 1;
};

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
  const moodEl = useRef<HTMLSpanElement>(null);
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
    // mood: note density around the playhead (0 sparse .. 1 dense) and the register (0 low .. 1 high), both heavily smoothed
    // so grading drifts over seconds and never flickers
    let mood = 0;
    let bright = 0.5;
    let lvlAvg = 0; // slow average of the songs' loudness, to spot transients against
    let lastHit = 0;
    let moodShown = "";
    let hueShown = -99;
    const sparks: Spark[] = [];
    // The backdrop (gradients, glows, wash) and the vignette are painted at 1/5 resolution a few times a second and stretched in
    // one draw: they only drift slowly, and nine full-screen composites per frame starved the main thread (the scheduler and the
    // time-stretched songs live there), so the music stuttered.
    const bdCv = document.createElement("canvas");
    const loG = bdCv.getContext("2d")!;
    let lastBd = -1e9;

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
        if (t.hidden || !t.notes.length) continue;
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

    // cv.width / height clear the canvas and ResizeObserver runs just before paint. The scene is drawn by the simulation
    // step in frame(), so rather than re-running it here, stretch the previous frame into the new size until the next rAF
    // (otherwise entering fullscreen showed a blank frame). Skip entirely when nothing changed.
    const resize = () => {
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      if (w * h * dpr * dpr > 2.4e6) dpr = Math.sqrt(2.4e6 / Math.max(1, w * h)); // keep the pixel count modest: 4K fullscreen is too heavy to repaint at 60 fps next to the audio scheduler
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (w === W && h === H && bw === cv.width && bh === cv.height) return;
      let prev: HTMLCanvasElement | null = null;
      if (cv.width && cv.height && W && H) {
        prev = document.createElement("canvas");
        prev.width = cv.width;
        prev.height = cv.height;
        prev.getContext("2d")!.drawImage(cv, 0, 0);
      }
      W = w;
      H = h;
      bdCv.width = Math.max(2, Math.ceil(w / 5));
      bdCv.height = Math.max(2, Math.ceil(h / 5));
      lastBd = -1e9;
      cv.width = bw;
      cv.height = bh;
      if (prev) g.drawImage(prev, 0, 0, bw, bh);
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

      // songs get their own band under the notes (in arrangement order), so a waveform never sits on top of the music
      const songs = pr.tracks.filter((t) => !t.hidden && t.clips?.some((c) => audioData.has(c.src)));
      const hasSongs = songs.length > 0;
      const melTop = H * (hasSongs ? 0.17 : 0.19);
      const melBot = H * (hasSongs ? 0.5 : 0.67);
      const drTop = H * (hasSongs ? 0.54 : 0.72);
      const drBot = H * (hasSongs ? 0.64 : 0.87);
      const audTop = H * 0.69;
      const audBot = H * 0.88;
      const rowH = (melBot - melTop) / (hi - lo + 1);
      const tracks = pr.tracks.filter((t) => !t.hidden && t.notes.length > 0);

      // ---- imported songs: loudness right now (aLvl) and over about 3 s around the playhead (aAvg), from the waveform peaks of the
      // clip that is actually under the playhead (so chops, moves, trims and gaps in the arrangement are followed)
      let aLvl = 0;
      let aAvg = 0;
      let aRgb = "";
      const tickPerSec = (pr.tempo * PPQ) / 60;
      for (const t of songs) {
        if (!audible(t)) continue;
        const clips = t.clips ?? [];
        const levelAt = (tick: number) => {
          for (const c of clips) {
            const src = pr.sources?.[c.src];
            const data = audioData.get(c.src);
            if (!src || !data) continue;
            const tps = ticksPerSec(src);
            if (tick < c.tick || tick >= c.tick + c.len * tps) continue;
            const k = Math.max(0, Math.min(data.peaks.length / 2 - 1, Math.round((c.off + (tick - c.tick) / tps) * (data.buffer.sampleRate / PEAK_CHUNK))));
            return Math.max(Math.abs(data.peaks[k * 2]), Math.abs(data.peaks[k * 2 + 1])) * c.gain;
          }
          return 0;
        };
        let inst = 0;
        for (let k = -0.06; k <= 0.06; k += 0.02) inst = Math.max(inst, levelAt(cur + k * tickPerSec));
        let sum = 0;
        for (let k = -1.5; k <= 1.5; k += 0.1) sum += levelAt(cur + k * tickPerSec);
        if (inst > aLvl) {
          aLvl = inst;
          aRgb = rgbOf(t.color);
        }
        aAvg += sum / 31;
      }

      // ---- energy of what is sounding right now (drives glow + playhead)
      let heat = aLvl * 3.2;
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

      // ---- mood: how many notes start around the playhead (half a bar back to a bar ahead) and how high they sit
      {
        let cnt = 0;
        let pSum = 0;
        let pN = 0;
        for (const t of tracks) {
          if (!audible(t)) continue;
          const n = t.notes;
          for (let i = lowerBound(n, cur - bar * 0.5); i < n.length && n[i].tick < cur + bar; i++) {
            if (t.kind === "drums") cnt += 0.5;
            else {
              cnt += 1;
              pSum += n[i].pitch;
              pN++;
            }
          }
        }
        const rate = cnt / (bar * 1.5 * (60 / (pr.tempo * PPQ))) + aAvg * 24; // weighted notes per second, plus a song's average loudness as 'busyness'
        const tMood = store.playing || cur > 0 ? clamp01(Math.log2(1 + rate) / Math.log2(1 + 18)) : 0;
        mood += (tMood - mood) * Math.min(1, dt * 0.7);
        const tBright = pN ? clamp01((pSum / pN - 45) / 40) : 0.5;
        bright += (tBright - bright) * Math.min(1, dt * 0.5);
      }
      // colour grade: sparse = deep blue, rising through violet and magenta to a hot orange when it is dense; high registers lean cooler/airier
      const hue = (((225 + mood * 155 - (bright - 0.5) * 36) % 360) + 360) % 360;
      const sat = 42 + mood * 30;
      const gradeRgb = hslRgb(hue, 78, 58);

      // ---- background (low resolution, repainted ~16x a second, then stretched)
      if (nowMs - lastBd > 60) {
        lastBd = nowMs;
        const b = loG;
        b.setTransform(bdCv.width / W, 0, 0, bdCv.height / H, 0, 0);
        const bg = b.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, `hsl(${hue.toFixed(1)},${sat}%,${(4.5 + mood * 3).toFixed(1)}%)`);
        bg.addColorStop(1, `hsl(${((hue + 18) % 360).toFixed(1)},${sat}%,${(9 + mood * 5 + bright * 2).toFixed(1)}%)`);
        b.globalCompositeOperation = "source-over";
        b.fillStyle = bg;
        b.fillRect(0, 0, W, H);
        b.globalCompositeOperation = "lighter";
        const hues = tracks.length ? tracks : pr.tracks;
        for (let i = 0; i < 3; i++) {
          const c = hues.length ? hues[i % hues.length].color : "#6a7cff";
          const cx = W * (0.15 + 0.35 * i) + Math.sin(nowMs / 4200 + i * 2) * W * 0.04;
          const cy = H * (0.45 + 0.1 * Math.cos(nowMs / 5300 + i));
          const rad = Math.max(W, H) * (0.5 + energy * 0.05);
          const gr = b.createRadialGradient(cx, cy, 0, cx, cy, rad);
          gr.addColorStop(0, `rgba(${rgbOf(c)},${0.1 + energy * 0.05})`);
          gr.addColorStop(1, `rgba(${rgbOf(c)},0)`);
          b.fillStyle = gr;
          b.fillRect(0, 0, W, H);
        }
        // a big horizon glow in the grade colour that opens up with density
        const gy = H * (0.62 - bright * 0.12);
        const hr = Math.max(W, H) * (0.45 + mood * 0.25);
        const hg = b.createRadialGradient(W * 0.55, gy, 0, W * 0.55, gy, hr);
        hg.addColorStop(0, `rgba(${gradeRgb},${0.07 + mood * 0.12 + energy * 0.03})`);
        hg.addColorStop(1, `rgba(${gradeRgb},0)`);
        b.fillStyle = hg;
        b.fillRect(0, 0, W, H);
        // grade: a soft-light wash in the mood colour
        b.globalCompositeOperation = "soft-light";
        b.fillStyle = `hsla(${hue.toFixed(1)},80%,52%,${0.16 + mood * 0.1})`;
        b.fillRect(0, 0, W, H);
        b.globalCompositeOperation = "source-over";
        // vignette that opens up as it gets busier (part of the backdrop: one full-screen blit instead of two)
        const vg = b.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.35, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
        vg.addColorStop(0, "rgba(0,0,0,0)");
        vg.addColorStop(1, `rgba(0,0,0,${0.62 - mood * 0.24})`);
        b.fillStyle = vg;
        b.fillRect(0, 0, W, H);
      }
      g.drawImage(bdCv, 0, 0, W, H);

      // mood readout (DOM, only written when the word or the hue visibly changes)
      const mn = moodName(mood);
      if (moodEl.current && (mn !== moodShown || Math.abs(hue - hueShown) > 4)) {
        moodShown = mn;
        hueShown = hue;
        moodEl.current.textContent = mn;
        moodEl.current.style.color = `hsl(${hue.toFixed(0)},80%,72%)`;
      }

      // ---- songs: their own band, one row per song track (arrangement order), each clip drawn where the arrangement puts it,
      // with its trim, gain and fades; the part already played is dimmer
      if (hasSongs) {
        g.fillStyle = "rgba(255,255,255,0.035)";
        g.fillRect(0, audTop, W, audBot - audTop);
        const sRow = (audBot - audTop) / songs.length;
        songs.forEach((t, ti) => {
          const clips: Clip[] = withCrossfades(t.clips ?? [], (c) => clipTps(pr, c));
          const top = audTop + ti * sRow;
          const mid = top + sRow / 2;
          const amp = sRow * 0.44;
          const on = audible(t);
          const rgb = rgbOf(t.color);
          const past = `rgba(${rgb},${on ? 0.42 : 0.1})`;
          const fut = `rgba(${rgb},${on ? 0.88 : 0.16})`;
          for (const c of clips) {
            const data: AudioData | undefined = audioData.get(c.src);
            if (!data) continue;
            const tps = clipTps(pr, c);
            const cps = data.buffer.sampleRate / PEAK_CHUNK;
            const nChunks = data.peaks.length / 2;
            const x0 = xOf(c.tick);
            const x1 = xOf(c.tick + c.len * tps);
            if (x1 < 0 || x0 > W) continue;
            g.fillStyle = `rgba(${rgb},${on ? 0.1 : 0.04})`;
            rr(x0, top + 2, x1 - x0, sRow - 4, 6);
            g.fill();
            if (cur >= c.tick && cur < c.tick + c.len * tps && on) {
              g.fillStyle = `rgba(${rgb},0.7)`;
              g.fillRect(Math.max(0, x0), top + 2, Math.min(W, x1) - Math.max(0, x0), 2);
            }
            for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, x1); x += 2) {
              const rel = (cur + (x - phX) / ppt - c.tick) / tps; // seconds into the clip
              if (rel < 0 || rel > c.len) continue;
              const i0 = Math.max(0, Math.min(nChunks - 1, Math.floor((c.off + rel) * cps)));
              const i1 = Math.max(i0, Math.min(nChunks - 1, Math.ceil((c.off + rel + 2 / ppt / tps) * cps) - 1));
              const step = Math.max(1, Math.floor((i1 - i0) / 16));
              let mn = 0;
              let mx = 0;
              for (let i = i0; i <= i1; i += step) {
                mn = Math.min(mn, data.peaks[i * 2]);
                mx = Math.max(mx, data.peaks[i * 2 + 1]);
              }
              const fi = c.fadeIn > 0 ? Math.min(1, rel / c.fadeIn) : 1;
              const fo = c.fadeOut > 0 ? Math.min(1, (c.len - rel) / c.fadeOut) : 1;
              const k = fi * fo * c.gain;
              g.fillStyle = x < phX ? past : fut;
              g.fillRect(x, mid - mx * amp * k, 2, Math.max(1, (mx - mn) * amp * k));
            }
          }
        });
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
            const y = t.kind === "drums" ? drTop + (drumLane(t, n[i].pitch) + 0.5) * ((drBot - drTop) / 3) : melTop + (hi - n[i].pitch + 0.5) * rowH;
            const count = (t.kind === "drums" ? 2 + Math.round(mood * 3) : 3 + Math.round(mood * 4)) + (n[i].vel > 105 ? 2 : 0);
            for (let k = 0; k < count && sparks.length < 650; k++) {
              const a = (Math.random() - 0.5) * Math.PI * 1.1;
              const sp = 60 + Math.random() * 220 * (0.5 + n[i].vel / 254) * (0.8 + mood * 0.5);
              sparks.push({ x: phX, y, vx: Math.cos(a) * sp * 0.9, vy: Math.sin(a) * sp - 40, life: 0.5 + Math.random() * 0.6, max: 1.1, rgb: rgbOf(t.color), kind: 0, r: 1 });
            }
            spawned++;
          }
        }
        // a song's transients (a drum hit, a pluck: the level jumps well above its recent average) burst from the playhead
        lvlAvg += (aLvl - lvlAvg) * Math.min(1, dt * 5);
        if (aRgb && aLvl > 0.1 && aLvl > lvlAvg * 1.55 && nowMs - lastHit > 140) {
          lastHit = nowMs;
          const y = (melTop + melBot) / 2;
          for (let k = 0; k < 8 + Math.round(aLvl * 10) && sparks.length < 650; k++) {
            const a = (Math.random() - 0.5) * Math.PI * 1.3;
            const sp = 80 + Math.random() * 260 * (0.4 + aLvl);
            sparks.push({ x: phX, y: y + (Math.random() - 0.5) * (melBot - melTop) * 0.5 * aLvl, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30, life: 0.5 + Math.random() * 0.6, max: 1.1, rgb: aRgb, kind: 0, r: 1 });
          }
        }
        // trails: every sounding melodic note streams a few soft particles back from the playhead
        let streams = 0;
        const pTrail = Math.min(1, dt * (14 + mood * 40));
        for (const t of tracks) {
          if (!audible(t) || t.kind === "drums") continue;
          const n = t.notes;
          for (let i = lowerBound(n, cur - (maxDur.get(t.id) ?? 0)); i < n.length && n[i].tick <= cur && streams < 14; i++) {
            if (cur >= n[i].tick + n[i].dur || Math.random() > pTrail) continue;
            const y = melTop + (hi - n[i].pitch + 0.5) * rowH + (Math.random() - 0.5) * rowH * 0.5;
            if (sparks.length < 650) sparks.push({ x: phX, y, vx: -(40 + Math.random() * 110), vy: (Math.random() - 0.5) * 18, life: 0.6 + Math.random() * 0.5, max: 1.1, rgb: rgbOf(t.color), kind: 3, r: 1 + Math.random() * 1.5 });
            streams++;
          }
        }
      }
      lastTick = cur;

      // ambient layer: slow dust motes and big soft bokeh in the grade colour; more and livelier the denser the music
      {
        let motes = 0;
        let bokeh = 0;
        for (const s of sparks) {
          if (s.kind === 1) motes++;
          else if (s.kind === 2) bokeh++;
        }
        const wantMotes = Math.round(40 + mood * 110);
        const wantBokeh = Math.round(3 + mood * 8);
        for (let k = 0; k < 3 && motes < wantMotes; k++, motes++) {
          const life = 7 + Math.random() * 8;
          sparks.push({ x: Math.random() * W, y: H * (0.2 + Math.random() * 0.8), vx: (Math.random() - 0.5) * 14, vy: -(6 + Math.random() * 20), life, max: life, rgb: "", kind: 1, r: 0.7 + Math.random() * 1.7 });
        }
        if (bokeh < wantBokeh && Math.random() < dt * 2) {
          const life = 9 + Math.random() * 8;
          sparks.push({ x: Math.random() * W, y: H * (0.3 + Math.random() * 0.7), vx: (Math.random() - 0.5) * 10, vy: -(3 + Math.random() * 9), life, max: life, rgb: "", kind: 2, r: 22 + Math.random() * 60 });
        }
      }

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
          const lane = drumLane(t, note.pitch);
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

      // ---- particles
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= dt;
        if (s.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const k = s.life / s.max;
        if (s.kind === 0) {
          s.vy += 120 * dt;
          s.vx *= 1 - dt * 1.4;
          g.fillStyle = `rgba(${s.rgb},${Math.min(1, k * 1.4) * 0.65})`;
          g.beginPath();
          g.arc(s.x, s.y, 1 + 2.4 * k, 0, Math.PI * 2);
          g.fill();
        } else if (s.kind === 3) {
          s.vx *= 1 - dt * 1.2;
          g.fillStyle = `rgba(${s.rgb},${k * 0.5})`;
          g.beginPath();
          g.arc(s.x, s.y, s.r * (0.5 + k), 0, Math.PI * 2);
          g.fill();
        } else {
          // motes and bokeh fade in and out smoothly (a sine over their life) so nothing pops
          const env = Math.sin(Math.PI * (1 - k));
          if (s.kind === 1) {
            s.x += Math.sin(nowMs / 1800 + s.y * 0.01) * 5 * dt;
            g.fillStyle = `rgba(${gradeRgb},${env * (0.16 + mood * 0.28)})`;
            g.beginPath();
            g.arc(s.x, s.y, s.r, 0, Math.PI * 2);
            g.fill();
          } else {
            const gr = g.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
            const al = env * (0.035 + mood * 0.05);
            gr.addColorStop(0, `rgba(${gradeRgb},${al})`);
            gr.addColorStop(0.7, `rgba(${gradeRgb},${al * 0.6})`);
            gr.addColorStop(1, `rgba(${gradeRgb},0)`);
            g.fillStyle = gr;
            g.fillRect(s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
          }
        }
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
  const visible = p.tracks.filter((t) => !t.hidden && (t.notes.length > 0 || t.clips?.length));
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
        <span className="sc-mood" ref={moodEl} aria-hidden="true" />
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
