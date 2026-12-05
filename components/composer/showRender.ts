/**
 * The Show-off picture, drawn onto any canvas: the live player (Showcase.tsx) calls it once per animation frame, the video
 * export (videoExport.ts) once per video frame with its own clock, size and framing.
 */
import { PEAK_CHUNK, audioData, type AudioData } from "./audio";
import { PPQ, padFor, padsOf, barTicks, beatTicks, clipTps, ticksPerSec, totalTicks, withCrossfades, type Clip, type Note, type Track } from "./model";
import type { Store } from "./store";

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  rgb: string;
  /** 0 burst (note onset / song transient), 1 trail (off a sounding note), 2 glint (rides on something still coming), 3 dust (off a waveform's edge) */
  kind: 0 | 1 | 2 | 3;
  r: number;
  /** glints only: the tick they are pinned to, so they scroll with what they sit on (x is then an offset) */
  tick?: number;
}

/**
 * Backdrop colour grades. Every one follows the music (mood = how busy, bright = how high, both 0..1);
 * they differ in which hues that travels through and how strong the light is.
 */
export const THEMES: { id: string; name: string; hue: (mood: number, bright: number) => number; sat: number; light: number; glow: number }[] = [
  // blue when sparse, through violet and magenta to orange when dense
  { id: "music", name: "Music", hue: (m, b) => 225 + m * 155 - (b - 0.5) * 36, sat: 1, light: 1, glow: 1 },
  { id: "dark", name: "Dark", hue: () => 225, sat: 0.12, light: 0.4, glow: 0.2 },
  { id: "neon", name: "Neon", hue: (m, b) => 265 + m * 60 - (b - 0.5) * 30, sat: 1.35, light: 0.9, glow: 1.35 },
  { id: "sunset", name: "Sunset", hue: (m, b) => 335 + m * 55 + (b - 0.5) * 20, sat: 1.15, light: 1.15, glow: 1.1 },
  { id: "ocean", name: "Ocean", hue: (m, b) => 215 - m * 35 - (b - 0.5) * 20, sat: 1.1, light: 1, glow: 1 },
  { id: "aurora", name: "Aurora", hue: (m, b) => 135 + m * 80 + (b - 0.5) * 40, sat: 1, light: 0.95, glow: 1.15 },
];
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

/** Stretch factors for the timeline: bigger notes that travel faster. */
export const ZOOMS = [1, 1.5, 2, 3, 4];
export type ParticleStyle = "glow" | "spheres" | "sparks" | "off";
export const PARTICLES: { id: ParticleStyle; name: string }[] = [
  { id: "glow", name: "Glow" },
  { id: "spheres", name: "Spheres" },
  { id: "sparks", name: "Sparks" },
  { id: "off", name: "No particles" },
];

export interface ShowView {
  /** size in drawing units (the caller sets the transform from units to pixels) */
  W: number;
  H: number;
  /** playhead in ticks; may be negative during an export's lead-in */
  cur: number;
  /** the picture's clock in ms, and seconds since the previous frame */
  nowMs: number;
  dt: number;
  playing: boolean;
  theme: (typeof THEMES)[number];
  /** bars visible across the screen at zoom 1 (default 3) */
  bars?: number;
  /** stretches the timeline and thickens the notes (default 1) */
  zoom?: number;
  particles?: ParticleStyle;
  /** size multipliers (default 1) for particles and for the glow around the playhead */
  dot?: number;
  glow?: number;
  /** the backdrop is painted at 1/bdDiv of the size (default 5; an offline export can afford finer) */
  bdDiv?: number;
  /** multiplier for note shadows, which are in device pixels and ignore the transform */
  px?: number;
  /** squeeze the stage into [off, off + span] of the height (default the whole height) */
  off?: number;
  span?: number;
}

/**
 * One renderer holds the picture's memory (smoothed mood, particles), so feed it frames in time order.
 * `only` restricts it to the notes that start inside a tick range (an excerpt: nothing else will be heard).
 */
export function createShowRenderer(store: Store, only?: { from: number; to: number }) {
  let lastTick = 0;
  let energy = 0;
  // mood: note density around the playhead (0 sparse .. 1 dense) and the register (0 low .. 1 high), both heavily smoothed
  // so grading drifts over seconds and never flickers
  let mood = 0;
  let bright = 0.5;
  // per song track: slow average of its loudness (to spot transients against) and when it last burst
  const songHits = new Map<number, { avg: number; last: number }>();
  const sparks: Spark[] = [];
  // The backdrop (gradients, glows, wash) and the vignette are painted at 1/5 resolution a few times a second and stretched in
  // one draw: they only drift slowly, and nine full-screen composites per frame starved the main thread (the scheduler and the
  // time-stretched songs live there), so the music stuttered.
  const bdCv = document.createElement("canvas");
  const loG = bdCv.getContext("2d")!;
  let lastBd = -1e9;

  let seenVer = -1;
  let seen: Track[] = [];
  const visibleTracks = () => {
    if (!only) return store.project.tracks;
    if (seenVer !== store.version) {
      seenVer = store.version;
      // like the audio: nothing that started earlier, and nothing rings past the end
      seen = store.project.tracks.map((t) => ({ ...t, notes: t.notes.filter((n) => n.tick >= only.from && n.tick < only.to).map((n) => ({ ...n, dur: Math.min(n.dur, only.to - n.tick) })) }));
    }
    return seen;
  };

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
    for (const t of visibleTracks()) {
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

  let g: CanvasRenderingContext2D;
  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    g.beginPath();
    g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  };

  let sizeW = 0;
  let sizeH = 0;
  return function draw(ctx: CanvasRenderingContext2D, view: ShowView) {
    g = ctx;
    const { W, H, cur, nowMs, dt } = view;
    const off = view.off ?? 0;
    const span = view.span ?? 1;
    const bdDiv = view.bdDiv ?? 5;
    if (W !== sizeW || H !== sizeH) {
      sizeW = W;
      sizeH = H;
      bdCv.width = Math.max(2, Math.ceil(W / bdDiv));
      bdCv.height = Math.max(2, Math.ceil(H / bdDiv));
      lastBd = -1e9;
    }
    const zoom = view.zoom ?? 1;
    const grow = 1 + (zoom - 1) * 0.65; // how much thicker notes (up to their row) and drum hits (up to their lane) may get
    const rush = 1 + (zoom - 1) * 0.4; // and how much faster their particles fly
    const style = view.particles ?? "glow";
    const dot = view.dot ?? 1;
    if (rangeVer !== store.version) measure();

    const pr = store.project;
    const total = totalTicks(pr);
    const bar = barTicks(pr);
    const bt = beatTicks(pr);
    const visTicks = ((view.bars ?? 3) * bar) / zoom;
    const phX = W * 0.27;
    const ppt = (W - phX - W * 0.04) / visTicks;
    const xOf = (tk: number) => phX + (tk - cur) * ppt;
    const t0 = cur - (phX + 30) / ppt;
    const t1 = cur + (W - phX + 30) / ppt;

    // songs get their own band under the notes (in arrangement order), so a waveform never sits on top of the music
    const songs = pr.tracks.filter((t) => !t.hidden && t.clips?.some((c) => audioData.has(c.src)));
    const hasSongs = songs.length > 0;
    const Y = (f: number) => H * (off + f * span); // a fraction of the stage, which an export may inset
    const melTop = Y(hasSongs ? 0.17 : 0.19);
    // without a drum track the melody takes the drum lanes' room too: taller rows, thicker notes
    const hasDrums = pr.tracks.some((t) => !t.hidden && t.kind === "drums" && t.notes.length > 0);
    const melBot = Y(hasSongs ? (hasDrums ? 0.5 : 0.64) : hasDrums ? 0.67 : 0.87);
    const drTop = Y(hasSongs ? 0.54 : 0.72);
    const drBot = Y(hasSongs ? 0.64 : 0.87);
    const audTop = Y(0.69);
    const audBot = Y(0.88);
    const rowH = (melBot - melTop) / (hi - lo + 1);
    const tracks = visibleTracks().filter((t) => !t.hidden && t.notes.length > 0);

    // ---- imported songs: loudness right now (aLvl) and over about 3 s around the playhead (aAvg), from the waveform peaks of the
    // clip that is actually under the playhead (so chops, moves, trims and gaps in the arrangement are followed)
    let aLvl = 0;
    let aAvg = 0;
    const songLvl = new Map<number, number>(); // each song's own level at the playhead
    const tickPerSec = (pr.tempo * PPQ) / 60;
    const levelOf = (t: Track, tick: number) => {
      if (only && (tick < only.from || tick >= only.to)) return 0;
      for (const c of t.clips ?? []) {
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
    for (const t of songs) {
      if (!audible(t)) continue;
      const levelAt = (tick: number) => levelOf(t, tick);
      let inst = 0;
      for (let k = -0.06; k <= 0.06; k += 0.02) inst = Math.max(inst, levelAt(cur + k * tickPerSec));
      let sum = 0;
      for (let k = -1.5; k <= 1.5; k += 0.1) sum += levelAt(cur + k * tickPerSec);
      songLvl.set(t.id, inst);
      aLvl = Math.max(aLvl, inst);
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
      const tMood = view.playing || cur > 0 ? clamp01(Math.log2(1 + rate) / Math.log2(1 + 18)) : 0;
      mood += (tMood - mood) * Math.min(1, dt * 0.7);
      const tBright = pN ? clamp01((pSum / pN - 45) / 40) : 0.5;
      bright += (tBright - bright) * Math.min(1, dt * 0.5);
    }
    // colour grade: sparse = deep blue, rising through violet and magenta to a hot orange when it is dense; high registers lean cooler/airier
    const th = view.theme;
    const hue = ((th.hue(mood, bright) % 360) + 360) % 360;
    const sat = Math.min(100, (42 + mood * 30) * th.sat);
    const gradeRgb = hslRgb(hue, Math.min(100, 78 * th.sat), 58);

    // ---- background (low resolution, repainted ~16x a second, then stretched)
    if (nowMs - lastBd > 60) {
      lastBd = nowMs;
      const b = loG;
      b.setTransform(bdCv.width / W, 0, 0, bdCv.height / H, 0, 0);
      const bg = b.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, `hsl(${hue.toFixed(1)},${sat}%,${((4.5 + mood * 3) * th.light).toFixed(1)}%)`);
      bg.addColorStop(1, `hsl(${((hue + 18) % 360).toFixed(1)},${sat}%,${((9 + mood * 5 + bright * 2) * th.light).toFixed(1)}%)`);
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
        gr.addColorStop(0, `rgba(${rgbOf(c)},${(0.1 + energy * 0.05) * th.glow})`);
        gr.addColorStop(1, `rgba(${rgbOf(c)},0)`);
        b.fillStyle = gr;
        b.fillRect(0, 0, W, H);
      }
      // a big horizon glow in the grade colour that opens up with density
      const gy = H * (0.62 - bright * 0.12);
      const hr = Math.max(W, H) * (0.45 + mood * 0.25);
      const hg = b.createRadialGradient(W * 0.55, gy, 0, W * 0.55, gy, hr);
      hg.addColorStop(0, `rgba(${gradeRgb},${(0.07 + mood * 0.12 + energy * 0.03) * th.glow})`);
      hg.addColorStop(1, `rgba(${gradeRgb},0)`);
      b.fillStyle = hg;
      b.fillRect(0, 0, W, H);
      // grade: a soft-light wash in the mood colour
      b.globalCompositeOperation = "soft-light";
      b.fillStyle = `hsla(${hue.toFixed(1)},${Math.min(100, 80 * th.sat).toFixed(0)}%,52%,${(0.16 + mood * 0.1) * th.glow})`;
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
          // the clip's top edge: there as soon as the clip is in view, not only once the playhead reaches it
          g.fillStyle = `rgba(${rgb},${on ? 0.7 : 0.12})`;
          g.fillRect(Math.max(0, x0), top + 2, Math.min(W, x1) - Math.max(0, x0), 2);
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
      g.moveTo(x, Y(0.14));
      g.lineTo(x, Y(0.9));
      g.stroke();
    }
    // faint end-of-piece wall
    const endX = xOf(total);
    if (endX < W) {
      g.fillStyle = "rgba(255,255,255,0.05)";
      g.fillRect(endX, Y(0.14), 2, Y(0.9) - Y(0.14));
    }

    // ---- particles: all of them come from the music (note onsets, sounding notes, waveforms, and what is about to arrive)
    const jumped = Math.abs(cur - lastTick) > 900 || cur < lastTick;
    const emit = (s: Spark) => {
      if (style !== "off" && sparks.length < 650) sparks.push(s);
    };
    const noteY = (t: Track, pitch: number) => (t.kind === "drums" ? drTop + (drumLane(t, pitch) + 0.5) * ((drBot - drTop) / 3) : melTop + (hi - pitch + 0.5) * rowH);
    if (view.playing && !jumped) {
      let spawned = 0;
      for (const t of tracks) {
        if (!audible(t)) continue;
        const n = t.notes;
        for (let i = lowerBound(n, lastTick + 0.001); i < n.length && n[i].tick <= cur && spawned < 40; i++) {
          const y = noteY(t, n[i].pitch);
          const count = (t.kind === "drums" ? 3 + Math.round(mood * 3) : 4 + Math.round(mood * 4)) + (n[i].vel > 105 ? 2 : 0);
          for (let k = 0; k < count; k++) {
            const a = (Math.random() - 0.5) * Math.PI * 1.1;
            const sp = 60 + Math.random() * 220 * (0.5 + n[i].vel / 254) * (0.8 + mood * 0.5);
            emit({ x: phX, y, vx: Math.cos(a) * sp * 0.9 * rush, vy: Math.sin(a) * sp - 40, life: 0.5 + Math.random() * 0.6, max: 1.1, rgb: rgbOf(t.color), kind: 0, r: 1 });
          }
          spawned++;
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
          const y = noteY(t, n[i].pitch) + (Math.random() - 0.5) * rowH * 0.5;
          emit({ x: phX, y, vx: -(40 + Math.random() * 110) * rush, vy: (Math.random() - 0.5) * 18, life: 0.6 + Math.random() * 0.5, max: 1.1, rgb: rgbOf(t.color), kind: 1, r: 1 + Math.random() * 1.5 });
          streams++;
        }
      }
      // glints on the notes still coming: pinned to a tick, so they travel in with their note
      let glints = 0;
      for (const t of tracks) {
        if (!audible(t)) continue;
        const n = t.notes;
        for (let i = lowerBound(n, cur); i < n.length && n[i].tick < t1 && glints < 8; i++) {
          if (Math.random() > dt * 2.4 * (n[i].vel / 127)) continue;
          const along = t.kind === "drums" ? 0 : Math.random() * n[i].dur;
          const life = 0.6 + Math.random() * 0.7;
          emit({ x: (Math.random() - 0.5) * 8, y: noteY(t, n[i].pitch) + (Math.random() - 0.5) * 22, vx: 0, vy: (Math.random() - 0.5) * 14, life, max: life, rgb: rgbOf(t.color), kind: 2, r: 0.8 + Math.random() * 1.4, tick: n[i].tick + along });
          glints++;
        }
      }
      // waveforms: dust lifts off each song's outline at the playhead (more and further the louder it is), a transient
      // (the level jumping well above its recent average) bursts from that row, and glints ride the outline still coming
      const sRow = (audBot - audTop) / Math.max(1, songs.length);
      songs.forEach((t, ti) => {
        if (!audible(t)) return;
        const mid = audTop + (ti + 0.5) * sRow;
        const amp = sRow * 0.44;
        const rgb = rgbOf(t.color);
        const lvl = Math.min(1, songLvl.get(t.id) ?? 0);
        const hit = songHits.get(t.id) ?? { avg: 0, last: 0 };
        songHits.set(t.id, hit);
        hit.avg += (lvl - hit.avg) * Math.min(1, dt * 5);
        const burst = lvl > 0.1 && lvl > hit.avg * 1.55 && nowMs - hit.last > 140;
        if (burst) hit.last = nowMs;
        const flow = lvl * dt * 70; // expected particles this frame
        const count = Math.floor(flow + Math.random()) + (burst ? 6 + Math.round(lvl * 10) : 0);
        for (let k = 0; k < count; k++) {
          const dir = Math.random() < 0.5 ? -1 : 1;
          const life = 0.4 + Math.random() * 0.6;
          emit({ x: phX + (Math.random() - 0.5) * 6, y: mid + dir * lvl * amp, vx: -20 - Math.random() * 90, vy: dir * (10 + Math.random() * 130 * lvl), life, max: life, rgb, kind: 3, r: 0.8 + lvl * 2 });
        }
        if (Math.random() < dt * 14) {
          const tick = cur + Math.random() * (t1 - cur);
          const ahead = Math.min(1, levelOf(t, tick));
          if (ahead > 0.04) {
            const dir = Math.random() < 0.5 ? -1 : 1;
            const life = 0.6 + Math.random() * 0.7;
            emit({ x: 0, y: mid + dir * ahead * amp, vx: 0, vy: dir * (4 + ahead * 16), life, max: life, rgb, kind: 2, r: 0.7 + ahead * 1.8, tick });
          }
        }
      });
    }
    lastTick = cur;

    // ---- melodic notes
    for (const t of tracks) {
      if (t.kind === "drums") continue;
      const dim = !audible(t);
      const rgb = rgbOf(t.color);
      const n = t.notes;
      // never taller than its semitone row, so pitches keep their true spacing (an octave is always 12 rows) and
      // neighbours never overlap; a wide range just makes thin notes
      const h = Math.max(1.5, Math.min(rowH * 0.85, 26 * grow));
      const lift = Math.min(1, (rowH - h) / 2); // a sounding note swells only into the gap it has
      for (let i = lowerBound(n, t0 - (maxDur.get(t.id) ?? 0)); i < n.length && n[i].tick < t1; i++) {
        const note = n[i];
        const x = xOf(note.tick);
        const w = Math.max(note.dur * ppt - 2, 5);
        if (x + w < -4) continue;
        const y = melTop + (hi - note.pitch) * rowH + (rowH - h) / 2;
        const shine = Math.min(h * 0.4, Math.max(1.5, h * 0.26)); // the highlight along the top
        const active = cur >= note.tick && cur < note.tick + note.dur;
        const past = x + w < phX;
        const fade = past ? Math.max(0.24, 1 - (phX - (x + w)) / (phX * 0.95)) : 1;
        const a = (dim ? 0.3 : 0.96) * fade;
        if (active && !dim) {
          const age = (cur - note.tick) / PPQ;
          g.save();
          g.shadowColor = `rgba(${rgb},0.55)`;
          g.shadowBlur = (12 + 5 * Math.exp(-age * 3)) * (view.px ?? 1); // shadows ignore the transform
          g.fillStyle = `rgba(${rgb},0.97)`;
          rr(x, y - lift, w, h + lift * 2, 6);
          g.fill();
          g.restore();
          g.fillStyle = "rgba(255,255,255,0.26)";
          rr(x + 2, y + Math.min(1, h * 0.1), Math.max(0, w - 4), shine, 3);
          g.fill();
        } else {
          const gr = g.createLinearGradient(0, y, 0, y + h);
          gr.addColorStop(0, `rgba(${rgb},${a})`);
          gr.addColorStop(1, `rgba(${rgb},${a * 0.62})`);
          g.fillStyle = gr;
          rr(x, y, w, h, 5);
          g.fill();
          g.fillStyle = `rgba(255,255,255,${0.22 * fade * (dim ? 0.3 : 1)})`;
          rr(x + 2, y + Math.min(1, h * 0.1), Math.max(0, w - 4), shine, 3);
          g.fill();
        }
        if (note.glide && w > 14 && h >= 8) {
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
    for (let l = 0; hasDrums && l < 3; l++) g.fillRect(0, drTop + l * laneH + laneH / 2 - 0.5, W, 1);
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
        const r = Math.min(laneH * 0.48, ((lane === 0 ? 8 : lane === 1 ? 6.5 : 4.5) + (note.vel / 127) * 4) * grow); // stays in its lane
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
    const lg = g.createLinearGradient(0, Y(0.1), 0, Y(0.92));
    lg.addColorStop(0, "rgba(255,255,255,0)");
    lg.addColorStop(0.5, `rgba(255,255,255,${0.6 + energy * 0.15})`);
    lg.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = lg;
    g.fillRect(phX - 1, Y(0.1), 2, Y(0.92) - Y(0.1));
    g.globalCompositeOperation = "lighter";
    const halo = 46 * (view.glow ?? 1);
    const glow = g.createLinearGradient(phX - halo, 0, phX + halo, 0);
    glow.addColorStop(0, "rgba(255,255,255,0)");
    glow.addColorStop(0.5, `rgba(255,255,255,${0.05 + energy * 0.04})`);
    glow.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = glow;
    g.fillRect(phX - halo, Y(0.1), halo * 2, Y(0.92) - Y(0.1));

    // ---- particles ("glow" adds light on top of the picture; the other styles are drawn solid, so they stay crisp)
    if (style !== "glow") g.globalCompositeOperation = "source-over";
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
      let x = s.x;
      let alpha: number;
      let r: number;
      if (s.kind === 0) {
        s.vy += 120 * dt;
        s.vx *= 1 - dt * 1.4;
        alpha = Math.min(1, k * 1.4) * 0.65;
        r = 1 + 2.4 * k;
      } else if (s.kind === 2) {
        x = xOf(s.tick ?? cur) + s.x;
        alpha = Math.sin(Math.PI * (1 - k)) * 0.7; // fades in and out, so nothing pops
        r = s.r;
      } else {
        s.vx *= 1 - dt * 1.2;
        s.vy *= 1 - dt * 1.2;
        alpha = k * 0.5;
        r = s.r * (0.5 + k);
      }
      if (style === "off") continue;
      if (style === "sparks") {
        // a short streak along the way it is flying
        g.strokeStyle = `rgba(${s.rgb},${Math.min(1, alpha * 1.6)})`;
        g.lineWidth = Math.max(0.8, r * 0.55 * dot);
        g.lineCap = "round";
        g.beginPath();
        g.moveTo(x, s.y);
        g.lineTo(x - (s.kind === 2 ? 5 : s.vx * 0.04), s.y - s.vy * 0.04);
        g.stroke();
        continue;
      }
      const solid = style === "spheres";
      const size = solid ? Math.max(1, r * 0.85) * dot : r * dot;
      g.fillStyle = `rgba(${s.rgb},${solid ? Math.min(1, alpha * 1.9) : alpha})`;
      g.beginPath();
      g.arc(x, s.y, size, 0, Math.PI * 2);
      g.fill();
      if (solid && size > 1.1) {
        // the highlight that makes a dot read as a little ball
        g.fillStyle = `rgba(255,255,255,${Math.min(0.85, alpha * 1.5)})`;
        g.beginPath();
        g.arc(x - size * 0.3, s.y - size * 0.3, size * 0.34, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.globalCompositeOperation = "source-over";
  };
}
