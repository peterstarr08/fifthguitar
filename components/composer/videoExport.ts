/**
 * Video export of the Show-off picture. The sound is rendered offline (`Engine.render`), then every frame is
 * drawn off screen at the chosen size on its own clock and encoded with WebCodecs (through Mediabunny), so the picture never
 * drops frames and doesn't depend on the screen. MP4 (H.264 + AAC) where the browser can encode it, else WebM.
 */
import type { Engine } from "./engine";
import { drawIcon } from "./icons";
import { PPQ, barTicks, totalTicks } from "./model";
import { KEY_NAMES, hasScale } from "./scales";
import { THEMES, createShowRenderer, type ParticleStyle } from "./showRender";
import type { Store } from "./store";

export const SIZES = [
  { id: "phone", label: "Phone: Shorts / Reels / TikTok (1080 × 1920)", w: 1080, h: 1920 },
  { id: "phone720", label: "Phone, smaller file (720 × 1280)", w: 720, h: 1280 },
  { id: "yt1080", label: "YouTube landscape 1080p (1920 × 1080)", w: 1920, h: 1080 },
  { id: "yt1440", label: "YouTube 1440p (2560 × 1440)", w: 2560, h: 1440 },
  { id: "yt4k", label: "YouTube 4K (3840 × 2160)", w: 3840, h: 2160 },
  { id: "yt720", label: "Landscape 720p (1280 × 720)", w: 1280, h: 720 },
  { id: "square", label: "Square (1080 × 1080)", w: 1080, h: 1080 },
  { id: "portrait45", label: "Instagram post 4:5 (1080 × 1350)", w: 1080, h: 1350 },
  { id: "custom", label: "Custom…", w: 0, h: 0 },
] as const;

/** bits per pixel per frame */
const QUALITY = { standard: 0.12, high: 0.22, max: 0.36 };

export interface VideoSettings {
  size: string;
  customW: number;
  customH: number;
  fps: number;
  quality: keyof typeof QUALITY;
  range: "all" | "bars" | "time" | "loop" | "head";
  barFrom: number;
  barTo: number;
  timeFrom: string;
  timeTo: string;
  headLen: string;
  /** seconds of silent run-up before the first note, and of ring-out after the last */
  lead: number;
  tail: number;
  fade: number;
  theme: string;
  /** stretches the timeline: bigger, faster notes */
  zoom: number;
  particles: ParticleStyle;
  title: string;
  showTitle: boolean;
  showInfo: boolean;
  showLegend: boolean;
  showProgress: boolean;
  /** vertical video: keep clear of where phone apps put their buttons and captions */
  safe: boolean;
  normalize: boolean;
}

export const DEFAULTS: VideoSettings = {
  size: "phone",
  customW: 1080,
  customH: 1920,
  fps: 60,
  quality: "high",
  range: "all",
  barFrom: 1,
  barTo: 8,
  timeFrom: "0:00",
  timeTo: "0:30",
  headLen: "0:30",
  lead: 1,
  tail: 2,
  fade: 0.5,
  theme: THEMES[0].id,
  zoom: 1,
  particles: "spheres",
  title: "",
  showTitle: true,
  showInfo: true,
  showLegend: true,
  showProgress: true,
  safe: true,
  normalize: true,
};

export function sizeOf(s: VideoSettings) {
  const preset = SIZES.find((x) => x.id === s.size) ?? SIZES[0];
  const even = (v: number) => Math.max(240, Math.min(3840, Math.round((v || 0) / 2) * 2)); // encoders want even sizes
  return preset.id === "custom" ? { w: even(s.customW), h: even(s.customH) } : { w: preset.w as number, h: preset.h as number };
}

/** "1:23.5" or "83.5" -> seconds */
export function parseTime(text: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d*)?)\s*$/.exec(text);
  return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : null;
}

const secPerTick = (store: Store) => 60 / (store.project.tempo * PPQ);

/** The ticks the settings select, or why they select nothing. `head` is the playhead. */
export function resolveRange(store: Store, s: VideoSettings, head: number): { from: number; to: number } | string {
  const p = store.project;
  const total = totalTicks(p);
  const spt = secPerTick(store);
  let from = 0;
  let to = total;
  if (s.range === "bars") {
    from = (s.barFrom - 1) * barTicks(p);
    to = s.barTo * barTicks(p); // the last bar is included
  } else if (s.range === "time") {
    const a = parseTime(s.timeFrom);
    const b = parseTime(s.timeTo);
    if (a === null || b === null) return "Write times as 1:23 or 83.5";
    from = a / spt;
    to = b / spt;
  } else if (s.range === "loop") {
    if (!store.loopRange) return "No loop region: Shift+drag on the arrangement ruler first";
    ({ from, to } = store.loopRange);
  } else if (s.range === "head") {
    const len = parseTime(s.headLen);
    if (len === null) return "Write the length as 0:30 or 30";
    from = head;
    to = head + len / spt;
  }
  from = Math.max(0, Math.round(from));
  to = Math.min(total, Math.round(to));
  return to - from < PPQ / 4 ? "That range is empty (check it against the length of the project)" : { from, to };
}

/** Length of the finished video in seconds. */
export const videoSeconds = (store: Store, s: VideoSettings, r: { from: number; to: number }) => s.lead + (r.to - r.from) * secPerTick(store) + s.tail;

const bitrateOf = (s: VideoSettings) => {
  const { w, h } = sizeOf(s);
  return Math.round(w * h * s.fps * QUALITY[s.quality]);
};
export const estimateMB = (s: VideoSettings, seconds: number) => ((bitrateOf(s) + 192_000) * seconds) / 8 / 1e6;

/**
 * Draws video time `t` (seconds) of an export onto a canvas of any resolution with the chosen shape. Layout is done in
 * drawing units (a vertical video is 432 wide, anything else 720 high), so every size of one shape looks the same.
 */
function createComposer(store: Store, canvas: HTMLCanvasElement, s: VideoSettings, r: { from: number; to: number }) {
  const g = canvas.getContext("2d", { alpha: false })!;
  const draw = createShowRenderer(store, r);
  const { w, h } = sizeOf(s);
  const vertical = h > w;
  const k = vertical ? canvas.width / 432 : canvas.height / 720; // pixels per drawing unit
  const W = canvas.width / k;
  const H = canvas.height / k;
  const safe = s.safe && H / W > 1.5;
  const theme = THEMES.find((x) => x.id === s.theme) ?? THEMES[0];
  const spt = secPerTick(store);
  const total = videoSeconds(store, s, r);
  const css = getComputedStyle(document.documentElement);
  const body = `${css.getPropertyValue("--font-barlow") || "system-ui"}, system-ui, sans-serif`;
  const head = `${css.getPropertyValue("--font-barlow-condensed") || "Arial Narrow"}, sans-serif`;

  const overlay = (t: number) => {
    const p = store.project;
    const pad = vertical ? 24 : 44;
    const x = vertical ? W / 2 : pad;
    g.textAlign = vertical ? "center" : "left";
    g.textBaseline = "alphabetic";
    g.shadowColor = "rgba(0,0,0,0.7)";
    g.shadowBlur = 9 * k;
    let y = H * (safe ? 0.075 : 0.045);
    if (s.showTitle) {
      const text = s.title.trim() || p.name || "Untitled";
      let size = vertical ? 42 : 52;
      g.font = `600 ${size}px ${head}`;
      const wide = g.measureText(text).width;
      if (wide > W - pad * 2) g.font = `600 ${(size = Math.max(20, (size * (W - pad * 2)) / wide))}px ${head}`;
      y += size * 0.8;
      g.fillStyle = "#eef0f5";
      g.fillText(text, x, y, W - pad * 2);
      y += 8;
    }
    if (s.showInfo) {
      const info = [hasScale(p) ? `${KEY_NAMES[p.key]} ${p.scale}` : "", `${p.tempo} BPM`, `${p.beatsPerBar}/${p.beatUnit}`].filter(Boolean).join("  ·  ").toUpperCase();
      g.font = `500 13px ${body}`;
      g.letterSpacing = "2.4px";
      g.fillStyle = "rgba(238,240,245,0.6)";
      g.fillText(info, x, y + 14, W - pad * 2);
      g.letterSpacing = "0px";
    }

    const barY = H * (safe ? 0.835 : 0.972);
    if (s.showLegend) {
      const anySolo = p.tracks.some((tr) => tr.solo);
      g.font = `500 12px ${body}`;
      g.textAlign = "left";
      // wrap into rows, then stack them upwards from just above the progress bar
      const rows: { w: number; items: { name: string; icon: string; color: string; w: number; on: boolean }[] }[] = [];
      for (const tr of p.tracks) {
        if (tr.hidden || !(tr.notes.length || tr.clips?.length)) continue;
        const name = tr.name.toUpperCase();
        const item = { name, icon: tr.kind, color: tr.color, w: 20 + g.measureText(name).width, on: anySolo ? tr.solo : !tr.mute };
        let row = rows[rows.length - 1];
        if (!row || row.w + 18 + item.w > W - pad * 2) rows.push((row = { w: -18, items: [] }));
        row.items.push(item);
        row.w += 18 + item.w;
      }
      rows.slice(0, 4).forEach((row, i) => {
        const ry = barY - 14 - (Math.min(rows.length, 4) - 1 - i) * 21;
        let rx = vertical ? (W - row.w) / 2 : pad;
        for (const it of row.items) {
          g.globalAlpha = it.on ? 1 : 0.35;
          drawIcon(g, it.icon === "none" ? "import" : it.icon, rx, ry - 12, 14, it.color);
          g.fillStyle = "rgba(238,240,245,0.8)";
          g.fillText(it.name, rx + 20, ry);
          rx += it.w + 18;
        }
        g.globalAlpha = 1;
      });
    }
    g.shadowBlur = 0;
    if (s.showProgress) {
      g.fillStyle = "rgba(255,255,255,0.14)";
      g.fillRect(pad, barY, W - pad * 2, 3);
      const gr = g.createLinearGradient(pad, 0, W - pad, 0);
      gr.addColorStop(0, "#6ee7c2");
      gr.addColorStop(0.5, "#8ab4ff");
      gr.addColorStop(1, "#c79bff");
      g.fillStyle = gr;
      g.fillRect(pad, barY, (W - pad * 2) * Math.max(0, Math.min(1, t / total)), 3);
    }
  };

  return (t: number, dt: number) => {
    g.setTransform(k, 0, 0, k, 0, 0);
    draw(g, {
      W,
      H,
      cur: r.from + (t - s.lead) / spt,
      nowMs: t * 1000,
      dt,
      playing: true,
      theme,
      // shadows and glows as on a 1080p screen: scaling them with the drawing units made the video soft
      px: Math.min(canvas.width, canvas.height) / 1080,
      glow: vertical ? 0.5 : 0.75,
      dot: vertical ? 0.7 : 0.85,
      bdDiv: 2,
      bars: vertical ? 2 : 3,
      zoom: s.zoom,
      particles: s.particles,
      off: safe ? 0.06 : 0,
      span: safe ? 0.8 : 1,
    });
    overlay(t);
    if (s.fade > 0) {
      const dark = 1 - Math.max(0, Math.min(1, t / s.fade, (total - t) / s.fade));
      if (dark > 0) {
        g.fillStyle = `rgba(0,0,0,${dark})`;
        g.fillRect(0, 0, W, H);
      }
    }
  };
}

/** One still of the export at video time `t`, for the preview: the canvas gets the export's shape at a small size. */
export function renderStill(store: Store, canvas: HTMLCanvasElement, s: VideoSettings, r: { from: number; to: number }, t: number) {
  const { w, h } = sizeOf(s);
  const k = 640 / Math.max(w, h);
  const cw = Math.round(w * k);
  const ch = Math.round(h * k);
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const frame = createComposer(store, canvas, s, r);
  for (let i = 45; i >= 0; i--) frame(t - i / 30, 1 / 30); // run up to it, so particles and colours are there
}

/** Which container and codecs this browser can write at this size. */
async function pickFormat(s: VideoSettings, sampleRate: number) {
  const mb = await import("mediabunny");
  const { w, h } = sizeOf(s);
  const video = { width: w, height: h, frameRate: s.fps, quality: new mb.Quality({ bitrate: bitrateOf(s) }) };
  const audio = { numberOfChannels: 2, quality: new mb.Quality({ bitrate: 192_000 }) };
  const avc = await mb.getFirstEncodableVideoCodec(["avc"], video);
  const aac = await mb.getFirstEncodableAudioCodec(["aac"], { ...audio, sampleRate });
  const make = (mp4: boolean, v: "avc" | "vp9" | "vp8", a: "aac" | "opus") => ({ mb, mp4, v, a, rate: a === "opus" ? 48000 : sampleRate, vq: video.quality, aq: audio.quality });
  if (avc && aac) return make(true, "avc", "aac");
  const opus = await mb.getFirstEncodableAudioCodec(["opus"], { ...audio, sampleRate: 48000 });
  const vp = await mb.getFirstEncodableVideoCodec(["vp9", "vp8"], video);
  if (opus && vp) return make(false, vp as "vp9" | "vp8", "opus");
  if (opus && avc) return make(true, "avc", "opus");
  throw new Error(`this browser can't encode a ${w} × ${h} video; try a smaller size, or a current Chrome / Edge`);
}

async function resample(buf: AudioBuffer, rate: number) {
  if (buf.sampleRate === rate) return buf;
  const ctx = new OfflineAudioContext(2, Math.ceil(buf.duration * rate), rate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return ctx.startRendering();
}

/** Let the page paint and handle clicks (not throttled in background tabs the way timers are). */
const breathe = () =>
  new Promise<void>((resolve) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => {
      c.port1.close();
      resolve();
    };
    c.port2.postMessage(0);
  });

export interface VideoResult {
  url: string;
  name: string;
  note: string;
}

/**
 * Run an export as the global background job. `preview` shows the frames as they are drawn. Resolves with the downloaded
 * file, or null when cancelled; throws with a readable message when it can't be done.
 */
export async function exportVideo(store: Store, engine: Engine, s: VideoSettings, r: { from: number; to: number }, preview: HTMLCanvasElement | null): Promise<VideoResult | null> {
  if (store.job) throw new Error("another task is already running");
  let cancelled = false;
  store.setJob({ kind: "video", trackId: store.activeTrack, title: "Exporting video", text: "Getting ready…", cancel: () => (cancelled = true) });
  try {
    const { w, h } = sizeOf(s);
    const { getContext } = await import("tone");
    const fmt = await pickFormat(s, getContext().sampleRate); // fail before spending time on the sound
    await document.fonts.ready;
    if (cancelled) return null;

    // 1. sound, rendered offline
    store.updateJob({ text: "1/2 Rendering the sound…", pct: undefined });
    const pcm = await engine.render({ from: r.from, to: r.to, tail: s.tail, cancelled: () => cancelled, onProgress: (pct) => store.updateJob({ pct }) });
    if (!pcm || cancelled) return null;

    const total = videoSeconds(store, s, r);
    const rate = pcm.sampleRate;
    const length = Math.ceil(total * rate);
    let audio = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
    const lead = Math.round(s.lead * rate);
    let peak = 0;
    for (const ch of [pcm.left, pcm.right]) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    // never over -1.5 dBFS (the limiter lets sharp peaks through, and AAC overshoots a little: both would clip). "Loud" also
    // brings a quiet mix up to that level, by at most +18 dB
    const gain = peak > 0.001 ? Math.min(s.normalize ? 8 : 1, 0.84 / peak) : 1;
    const fade = Math.round(s.fade * rate);
    [pcm.left, pcm.right].forEach((ch, c) => {
      const out = audio.getChannelData(c);
      out.set(ch.subarray(0, Math.max(0, length - lead)), lead);
      for (let i = 0; i < length; i++) out[i] *= gain * (fade ? Math.min(1, i / fade, (length - 1 - i) / fade) : 1);
    });
    audio = await resample(audio, fmt.rate);

    // 2. picture, frame by frame
    store.updateJob({ text: "2/2 Drawing and encoding the frames…", pct: 0 });
    const { mb } = fmt;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const frame = createComposer(store, canvas, s, r);
    const target = new mb.BufferTarget();
    const output = new mb.Output({ format: fmt.mp4 ? new mb.Mp4OutputFormat({ fastStart: "in-memory" }) : new mb.WebMOutputFormat(), target });
    const video = new mb.CanvasSource(canvas, { codec: fmt.v, quality: fmt.vq });
    const sound = new mb.AudioBufferSource({ codec: fmt.a, quality: fmt.aq });
    output.addVideoTrack(video, { frameRate: s.fps });
    output.addAudioTrack(sound);
    await output.start();

    const dt = 1 / s.fps;
    const frames = Math.ceil(total * s.fps);
    for (let i = Math.round(2 * s.fps); i > 0; i--) frame(-i * dt, dt); // run up, so the first frame is already alive
    const pg = preview?.getContext("2d");
    let fed = 0; // audio samples handed over: fed in one-second slices alongside the picture
    const started = performance.now();
    for (let i = 0; i < frames; i++) {
      if (cancelled) {
        await output.cancel();
        return null;
      }
      if (fed < audio.length && fed <= i * dt * audio.sampleRate) {
        const n = Math.min(audio.sampleRate, audio.length - fed);
        const slice = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: audio.sampleRate });
        for (let c = 0; c < 2; c++) slice.copyToChannel(audio.getChannelData(c).subarray(fed, fed + n), c);
        await sound.add(slice);
        fed += n;
      }
      frame(i * dt, dt);
      await video.add(i * dt, dt);
      if (i % 6 === 0) {
        if (preview && pg) pg.drawImage(canvas, 0, 0, preview.width, preview.height);
        const done = (i + 1) / frames;
        store.updateJob({ pct: done, etaSec: i > s.fps ? ((performance.now() - started) / 1000 / done) * (1 - done) : undefined });
        await breathe();
      }
    }
    await output.finalize();

    const ext = fmt.mp4 ? "mp4" : "webm";
    const name = `${(s.title.trim() || store.project.name).replace(/[\\/:*?"<>|]+/g, "_") || "composition"}_${w}x${h}.${ext}`;
    const url = URL.createObjectURL(new Blob([target.buffer!], { type: fmt.mp4 ? "video/mp4" : "video/webm" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    const notes = [
      `${(target.buffer!.byteLength / 1e6).toFixed(1)} MB`,
      fmt.mp4 && fmt.a === "aac" ? "" : `this browser can't write H.264 + AAC, so it is ${ext.toUpperCase()} with ${fmt.a === "opus" ? "Opus sound" : "AAC sound"}`,
      peak < 0.001 ? "the sound is silent: check mutes and instruments" : "",
    ];
    const note = notes.filter(Boolean).join("; ");
    store.toast(`Exported ${name}`, 6000);
    return { url, name, note };
  } finally {
    store.setJob(null);
  }
}
