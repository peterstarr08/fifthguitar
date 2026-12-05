"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import HelpModal from "../HelpModal";
import type { Engine } from "./engine";
import { PPQ, barTicks } from "./model";
import RangeStrip from "./RangeStrip";
import { missingAudio } from "./session";
import { PARTICLES, THEMES, ZOOMS } from "./showRender";
import { THEME_KEY, ZOOM_KEY } from "./Showcase";
import type { Store } from "./store";
import { DEFAULTS, SIZES, estimateMB, exportVideo, renderStill, resolveRange, sizeOf, videoSeconds, type VideoResult, type VideoSettings } from "./videoExport";
import "./video-export.css";

const KEY = "fg-video-export-2";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** "1:05.3" */
const clock = (s: number) => {
  const t = Math.round(s * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
};

/** The last used settings; the theme and zoom follow the Show-off view, the title starts as the project's name and a loop region is preselected. */
const initial = (store: Store): VideoSettings => {
  let saved: Partial<VideoSettings> = {};
  let theme = DEFAULTS.theme;
  let zoom: number | undefined;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<VideoSettings>;
    theme = localStorage.getItem(THEME_KEY) ?? theme;
    zoom = Number(localStorage.getItem(ZOOM_KEY)) || undefined;
  } catch {
    // storage blocked: start from the defaults
  }
  const merged = { ...DEFAULTS, ...saved, theme, title: "" };
  if (zoom) merged.zoom = zoom;
  return store.loopRange ? { ...merged, range: "loop" } : merged;
};

/** Export the Show-off picture and the mix as a video file. Mounted only while open. */
export default function VideoDialog({ store, engineRef, head, onClose }: { store: Store; engineRef: RefObject<Engine | null>; head: number; onClose: () => void }) {
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  const version = store.getVersion();
  const [s, setS] = useState(() => initial(store));
  const [at, setAt] = useState(0.3); // which moment the preview shows, 0..1 of the video
  const [result, setResult] = useState<VideoResult | null>(null);
  const [error, setError] = useState("");
  const preview = useRef<HTMLCanvasElement>(null);
  const job = store.job?.kind === "video" ? store.job : null;
  const busy = !!job;

  const set = <K extends keyof VideoSettings>(key: K, value: VideoSettings[K]) => patch({ [key]: value });
  const patch = (change: Partial<VideoSettings>) => {
    const next = { ...s, ...change };
    setS(next);
    setError("");
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // not remembered
    }
  };

  const range = resolveRange(store, s, head);
  const from = typeof range === "string" ? -1 : range.from;
  const to = typeof range === "string" ? -1 : range.to;
  const r = useMemo(() => (from < 0 ? null : { from, to }), [from, to]);
  const seconds = r ? videoSeconds(store, s, r) : 0;
  const { w, h } = sizeOf(s);
  const missing = missingAudio(store).length;

  useEffect(() => {
    if (busy || !r || !preview.current) return;
    renderStill(store, preview.current, s, r, at * videoSeconds(store, s, r));
  }, [store, s, r, at, busy, version]);

  // while exporting, the dialog can't be dismissed (Cancel stops it). Stable: HelpModal re-focuses when this changes.
  const close = useCallback(() => {
    if (store.job?.kind !== "video") onClose();
  }, [store, onClose]);
  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url);
  }, [result]);

  const spt = 60 / (store.project.tempo * PPQ);
  const bar = barTicks(store.project);
  /** a drag on the strip: whole bars, unless the range is being given as times */
  const pick = (a: number, b: number) => {
    if (s.range === "time") patch({ timeFrom: clock(a * spt), timeTo: clock(b * spt) });
    else patch({ range: "bars", barFrom: Math.round(a / bar) + 1, barTo: Math.round(b / bar) });
  };

  const start = async () => {
    const engine = engineRef.current;
    if (!engine || !r) return;
    setError("");
    setResult(null);
    try {
      setResult(await exportVideo(store, engine, s, r, preview.current));
    } catch (e) {
      setError(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const num = (key: "barFrom" | "barTo" | "customW" | "customH" | "lead" | "tail" | "fade", label: string, min: number, max: number, step = 1) => (
    <label>
      {label}
      <input type="number" min={min} max={max} step={step} value={s[key]} onChange={(e) => set(key, Math.max(0, Math.min(max, Number(e.target.value) || 0)))} onBlur={() => s[key] < min && set(key, min)} />
    </label>
  );
  const text = (key: "timeFrom" | "timeTo" | "headLen", label: string) => (
    <label>
      {label}
      <input type="text" inputMode="decimal" value={s[key]} onChange={(e) => set(key, e.target.value)} />
    </label>
  );
  const check = (key: "showTitle" | "showInfo" | "showLegend" | "showProgress" | "safe" | "normalize", label: string) => (
    <label className="vx-check">
      <input type="checkbox" checked={s[key]} onChange={(e) => set(key, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <HelpModal open onClose={close} title="Export video">
      <div className="vx">
        <div className="vx-preview">
          <canvas ref={preview} aria-label="Preview of the video" />
        </div>
        {!busy && (
          <label className="vx-wide">
            Preview moment
            <input type="range" min={0} max={1} step={0.01} value={at} onChange={(e) => setAt(Number(e.target.value))} />
          </label>
        )}

        <fieldset disabled={busy}>
          <legend>What to export</legend>
          <div className="vx-wide">
            <RangeStrip store={store} from={from} to={to} free={s.range === "time"} disabled={busy} onPick={pick} />
            <p>
              {r ? `Bars ${Math.floor(r.from / bar) + 1} to ${Math.ceil(r.to / bar)} · ${clock(r.from * spt)} to ${clock(r.to * spt)}. ` : ""}
              Drag across the timeline, or drag either end.
            </p>
          </div>
          <label className="vx-wide">
            Range
            <select value={s.range} onChange={(e) => set("range", e.target.value as VideoSettings["range"])}>
              <option value="all">Whole project</option>
              <option value="bars">Bars</option>
              <option value="time">Time</option>
              <option value="loop">Loop region</option>
              <option value="head">From the playhead</option>
            </select>
          </label>
          {s.range === "bars" && (
            <>
              {num("barFrom", "First bar", 1, store.project.bars)}
              {num("barTo", "Last bar", 1, store.project.bars)}
            </>
          )}
          {s.range === "time" && (
            <>
              {text("timeFrom", "Start (m:ss)")}
              {text("timeTo", "Stop (m:ss)")}
            </>
          )}
          {s.range === "head" && text("headLen", "Length (m:ss)")}
          {num("lead", "Lead-in (s)", 0, 10, 0.5)}
          {num("tail", "Ring-out (s)", 0, 10, 0.5)}
          {num("fade", "Fade in / out (s)", 0, 5, 0.1)}
          <div className="vx-wide">{check("normalize", "Make the sound as loud as it can be without clipping")}</div>
        </fieldset>

        <fieldset disabled={busy}>
          <legend>Format</legend>
          <label className="vx-wide">
            Size
            <select value={s.size} onChange={(e) => set("size", e.target.value)}>
              {SIZES.map((x) => (
                <option key={x.id} value={x.id}>{x.label}</option>
              ))}
            </select>
          </label>
          {s.size === "custom" && (
            <>
              {num("customW", "Width", 240, 3840, 2)}
              {num("customH", "Height", 240, 3840, 2)}
            </>
          )}
          <label>
            Frames per second
            <select value={s.fps} onChange={(e) => set("fps", Number(e.target.value))}>
              <option value={30}>30</option>
              <option value={60}>60</option>
            </select>
          </label>
          <label>
            Quality
            <select value={s.quality} onChange={(e) => set("quality", e.target.value as VideoSettings["quality"])}>
              <option value="standard">Standard</option>
              <option value="high">High</option>
              <option value="max">Maximum</option>
            </select>
          </label>
        </fieldset>

        <fieldset disabled={busy}>
          <legend>Look</legend>
          <label>
            Colour theme
            <select value={s.theme} onChange={(e) => set("theme", e.target.value)}>
              {THEMES.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          <label>
            Zoom (bigger, faster)
            <select value={s.zoom} onChange={(e) => set("zoom", Number(e.target.value))}>
              {ZOOMS.map((z) => (
                <option key={z} value={z}>{z}×</option>
              ))}
            </select>
          </label>
          <label>
            Particles
            <select value={s.particles} onChange={(e) => set("particles", e.target.value as VideoSettings["particles"])}>
              {PARTICLES.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
          </label>
          <label className="vx-wide">
            Title
            <input type="text" value={s.title} placeholder={store.project.name} onChange={(e) => set("title", e.target.value)} />
          </label>
          <div className="vx-wide vx-checks">
            {check("showTitle", "Title")}
            {check("showInfo", "Key and tempo")}
            {check("showLegend", "Track names")}
            {check("showProgress", "Progress bar")}
            {h / w > 1.5 && check("safe", "Keep clear of phone app buttons")}
          </div>
        </fieldset>

        {typeof range === "string" && <p className="vx-error" role="alert">{range}</p>}
        {error && <p className="vx-error" role="alert">{error}</p>}
        {missing > 0 && <p className="vx-error">{missing} audio file(s) aren&apos;t linked and will be silent.</p>}

        <div className="vx-foot">
          {job ? (
            <div className="vx-job" role="status" aria-live="polite">
              <span>
                {job.text}
                {job.pct !== undefined ? ` ${Math.round(job.pct * 100)}%` : ""}
                {job.etaSec !== undefined ? ` · about ${Math.max(1, Math.round(job.etaSec))} s left` : ""}
              </span>
              <div className={`cp-prog-bar${job.pct === undefined ? " indeterminate" : ""}`}>
                <div style={job.pct === undefined ? undefined : { width: `${Math.max(2, Math.round(job.pct * 100))}%` }} />
              </div>
              <button type="button" onClick={() => job.cancel()}>Cancel</button>
            </div>
          ) : (
            <>
              {r && (
                <p>
                  {w} × {h} · {mmss(seconds)} · up to about {Math.max(1, Math.round(estimateMB(s, seconds)))} MB.
                </p>
              )}
              {result && (
                <p>
                  Saved <a href={result.url} download={result.name}>{result.name}</a> ({result.note})
                </p>
              )}
              <button type="button" className="primary" disabled={!r || !!store.job} onClick={() => void start()}>
                Export video
              </button>
            </>
          )}
        </div>
      </div>
    </HelpModal>
  );
}
