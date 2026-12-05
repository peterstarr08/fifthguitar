"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent, type RefObject } from "react";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { PPQ, totalTicks } from "./model";
import { KEY_NAMES, hasScale } from "./scales";
import { PARTICLES, THEMES, ZOOMS, createShowRenderer, type ParticleStyle } from "./showRender";
import type { Store } from "./store";
import "./showcase.css";

export const ZOOM_KEY = "fg-showoff-zoom";
const PARTICLE_KEY = "fg-showoff-particles";
const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private window: the choice just isn't remembered
  }
};
export const THEME_KEY = "fg-showoff-theme";

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/**
 * Show-off player: the finished piece as a full-screen, chrome-free visual meant to be filmed. Notes
 * glide toward a fixed playhead and burst into sparks as they sound, an ambient glow breathes with the
 * energy of what is playing, drums get their own lane, and imported songs get a waveform band. Every
 * particle comes from a note or a waveform. A small button picks the colour theme.
 * Hidden tracks stay hidden; muted ones dim. Controls fade out while it plays; the exit button
 * (top-right, or Esc) is always one move of the mouse away.
 */
export default function Showcase({ store, engineRef, onExit, onExport }: { store: Store; engineRef: RefObject<Engine | null>; onExit: () => void; onExport: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const barEl = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const [themeId, setThemeId] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) ?? THEMES[0].id;
    } catch {
      return THEMES[0].id;
    }
  });
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0];
  const themeRef = useRef(theme); // read by the draw loop, which must not restart on a theme change
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const nextTheme = () => {
    const id = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length].id;
    setThemeId(id);
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch {
      // private window: the choice just isn't remembered
    }
  };
  const [zoom, setZoom] = useState(() => ZOOMS.find((z) => z === Number(stored(ZOOM_KEY))) ?? 1);
  const [particles, setParticles] = useState<ParticleStyle>(() => PARTICLES.find((x) => x.id === stored(PARTICLE_KEY))?.id ?? "glow");
  const lookRef = useRef({ zoom, particles });
  useEffect(() => {
    lookRef.current = { zoom, particles };
  }, [zoom, particles]);
  const nextZoom = () => {
    const z = ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length];
    setZoom(z);
    keep(ZOOM_KEY, String(z));
  };
  const particleName = PARTICLES.find((x) => x.id === particles)!.name;
  const nextParticles = () => {
    const next = PARTICLES[(PARTICLES.findIndex((x) => x.id === particles) + 1) % PARTICLES.length].id;
    setParticles(next);
    keep(PARTICLE_KEY, next);
  };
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
    const draw = createShowRenderer(store);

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
      cv.width = bw;
      cv.height = bh;
      if (prev) g.drawImage(prev, 0, 0, bw, bh);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
      const eng = engineRef.current;
      if (!eng || !W) return;
      const dt = Math.min(0.05, (nowMs - last) / 1000);
      last = nowMs;
      const pr = store.project;
      const cur = eng.tick();
      const total = totalTicks(pr);
      draw(g, { W, H, cur, nowMs, dt, playing: store.playing, theme: themeRef.current, ...lookRef.current });

      // ---- progress readout (DOM, written directly so React never re-renders per frame)
      const secPerTick = 60 / (pr.tempo * PPQ);
      if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, cur / total)})`;
      barEl.current?.setAttribute("aria-valuenow", String(Math.round(Math.min(1, cur / total) * 100)));
      if (clock.current) clock.current.textContent = `${mmss(cur * secPerTick)} / ${mmss(total * secPerTick)}`;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    resize();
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
      <div className="sc-looks">
        <button className="sc-theme sc-save" onClick={onExport} aria-label="Export as video" title="Export as video (phone, YouTube…)">
          <Icon name="download" size={18} />
        </button>
        <button className="sc-theme" onClick={nextZoom} aria-label={`Zoom ${zoom} times. Change zoom`} title="Zoom: bigger, faster notes">
          {zoom}×
        </button>
        <button className="sc-theme" onClick={nextParticles} aria-label={`Particles: ${particleName}. Change style`} title="Particle style">
          {particleName}
        </button>
        <button className="sc-theme" onClick={nextTheme} aria-label={`Colour theme: ${theme.name}. Switch theme`} title="Switch colour theme">
          <span className="sc-dot" data-theme-id={theme.id} />
          <span className="sc-theme-name">{theme.name}</span>
        </button>
      </div>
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
