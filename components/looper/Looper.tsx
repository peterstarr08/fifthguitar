"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import HelpModal from "@/components/HelpModal";
import { parseId, YT_ERRORS, type YTPlayer } from "@/lib/youtube";
import "./looper.css";

const MIN_SPAN = 0.5;
const SNAP_MODES = ["off", "beat", "bar"] as const;
type SnapMode = (typeof SNAP_MODES)[number];

type Drag =
  | { mode: "slide"; x0: number; t0: number; A0: number; B0: number }
  | { mode: "A" }
  | { mode: "B" }
  | { mode: "new"; x0: number; t0: number };

function fmt(t: number | null) {
  if (t == null || isNaN(t)) return "–";
  const m = Math.floor(t / 60),
    s = t - m * 60;
  return m + ":" + (s < 10 ? "0" : "") + s.toFixed(2);
}

export default function Looper() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let cancelled = false;

    const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
      root.querySelector<T>("#" + id) as T;

    let player: YTPlayer | null = null;
    let pendingId: string | null = null;
    let dur = 0,
      A: number | null = null,
      B: number | null = null,
      looping = false,
      lastLoopSeek = 0;
    let v0 = 0,
      v1 = 0; // visible window of the timeline, seconds
    let OFFSET = 0; // seconds to the first downbeat
    let snapMode: SnapMode = "off";
    let marker: number | null = null; // cue point set by clicking the timeline

    function msg(s: string) {
      $("msg").textContent = s || "";
    }

    // ---- YouTube IFrame API ----
    let apiReady = !!window.YT?.Player;
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      if (cancelled) return;
      apiReady = true;
      if (pendingId) loadVideo(pendingId);
    };
    if (!apiReady && !document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
    }

    function loadVideo(id: string) {
      if (!apiReady) {
        pendingId = id;
        msg("Loading player…");
        return;
      }
      A = B = null;
      looping = false;
      dur = 0;
      v0 = v1 = 0;
      marker = null;
      updateLoopUI();
      setOffset(0);
      lastBeatIdx = null;
      msg("");
      if (player) {
        player.cueVideoById(id);
        return;
      }
      $("player").classList.remove("empty");
      $("player").textContent = "";
      player = new window.YT!.Player("player", {
        videoId: id,
        playerVars: { rel: 0, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => {
            setRate(parseFloat($<HTMLInputElement>("speed").value));
            rafId = requestAnimationFrame(tick);
          },
          onStateChange: (e) => {
            $("playBtn").textContent = e.data === window.YT!.PlayerState.PLAYING ? "Pause" : "Play";
          },
          onPlaybackRateChange: (e) => showRate(e.data),
          onError: (e) => {
            msg(YT_ERRORS[e.data] || "Player error " + e.data);
          },
        },
      });
    }

    function load() {
      const id = parseId($<HTMLInputElement>("url").value);
      if (!id) {
        msg("That doesn't look like a YouTube link.");
        return;
      }
      loadVideo(id);
    }

    const ok = () => !!player && typeof player.getCurrentTime === "function";
    const now = () => (ok() ? player!.getCurrentTime() : 0);
    const clamp = (t: number) => Math.max(0, Math.min(dur || 0, t));

    function seek(t: number) {
      if (ok()) player!.seekTo(clamp(t), true);
    }

    function togglePlay() {
      if (!ok()) return;
      if (player!.getPlayerState() === window.YT!.PlayerState.PLAYING) {
        player!.pauseVideo();
        return;
      }
      if (looping && A != null && B != null) seek(A);
      else if (marker != null) seek(marker);
      player!.playVideo();
    }

    function jumpToMarker() {
      if (!ok()) return;
      if (marker == null) {
        msg("Click the bar to set a marker first.");
        return;
      }
      msg("");
      player!.pauseVideo();
      seek(marker);
      player!.playVideo();
    }

    function setRate(r: number) {
      r = Math.max(0.25, Math.min(2, Math.round(r * 20) / 20));
      $<HTMLInputElement>("speed").value = String(r);
      if (ok()) player!.setPlaybackRate(r);
      showRate(r);
    }
    function showRate(r: number) {
      $("speedVal").textContent = Number(r).toFixed(2) + "×";
    }

    // ---- BPM / time-signature grid ----
    function beatLen() {
      const bpm = parseFloat($<HTMLInputElement>("bpm").value);
      return 60 / (bpm > 0 ? bpm : 120);
    }
    function barLen() {
      const n = parseInt($<HTMLInputElement>("tsNum").value, 10);
      return beatLen() * (n > 0 ? n : 4);
    }
    function snapTime(t: number) {
      const unit = snapMode === "bar" ? barLen() : beatLen();
      if (!(unit > 0)) return t;
      return clamp(OFFSET + Math.round((t - OFFSET) / unit) * unit);
    }
    function maybeSnap(t: number, e?: { altKey: boolean }) {
      return snapMode !== "off" && !e?.altKey ? snapTime(t) : t;
    }
    function setOffset(t: number) {
      OFFSET = Math.max(0, t);
      $("offVal").textContent = fmt(OFFSET);
    }
    function cycleSnap() {
      snapMode = SNAP_MODES[(SNAP_MODES.indexOf(snapMode) + 1) % SNAP_MODES.length];
      $("snapBtn").textContent = "Snap: " + snapMode;
      $("snapBtn").classList.toggle("on", snapMode !== "off");
    }

    // ---- Metronome ----
    let audioCtx: AudioContext | null = null;
    let metroBuf: AudioBuffer | null = null;
    let metroAccentBuf: AudioBuffer | null = null;
    let metroOn = false;
    let lastBeatIdx: number | null = null;

    function clickBuffer(ctx: AudioContext, freq: number, gain: number) {
      const d = 0.05,
        n = Math.round(ctx.sampleRate * d);
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < n; i++) {
        const t = i / ctx.sampleRate;
        data[i] = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 45) * gain;
      }
      return buf;
    }

    function playClick(accent: boolean) {
      if (!audioCtx) return;
      const src = audioCtx.createBufferSource();
      src.buffer = accent ? metroAccentBuf : metroBuf;
      src.connect(audioCtx.destination);
      src.start();
    }

    function toggleMetro() {
      metroOn = !metroOn;
      if (metroOn) {
        if (!audioCtx) {
          audioCtx = new AudioContext();
          metroBuf = clickBuffer(audioCtx, 1000, 0.5);
          metroAccentBuf = clickBuffer(audioCtx, 1600, 0.7);
        }
        if (audioCtx.state === "suspended") audioCtx.resume();
        lastBeatIdx = null;
      }
      $("metroBtn").textContent = "Metro: " + (metroOn ? "on" : "off");
      $("metroBtn").classList.toggle("on", metroOn);
    }

    function metroStep(t: number) {
      if (!metroOn || !dur || player!.getPlayerState() !== window.YT!.PlayerState.PLAYING) return;
      const bl = beatLen();
      if (!(bl > 0) || t < OFFSET) return;
      const idx = Math.floor((t - OFFSET) / bl);
      if (lastBeatIdx === null) {
        lastBeatIdx = idx;
        return;
      }
      if (idx === lastBeatIdx) return;
      if (idx > lastBeatIdx) {
        const perBar = Math.max(1, parseInt($<HTMLInputElement>("tsNum").value, 10) || 4);
        playClick((((idx % perBar) + perBar) % perBar) === 0);
      }
      lastBeatIdx = idx;
    }

    // ---- Loop points ----
    function setPoint(which: "A" | "B", t: number, snap = true) {
      if (snap && snapMode !== "off") t = snapTime(t);
      if (which === "A") A = clamp(t);
      else B = clamp(t);
      if (A != null && B != null && A > B) [A, B] = [B, A];
      updateLoopUI();
    }

    function updateLoopUI() {
      $("aVal").textContent = fmt(A);
      $("bVal").textContent = fmt(B);
      $("loopBtn").textContent = looping ? "Loop on" : "Loop off";
      $("loopBtn").classList.toggle("on", looping);
    }

    function toggleLoop() {
      if (A == null || B == null) {
        msg("Set both A and B to loop.");
        return;
      }
      msg("");
      looping = !looping;
      if (looping) {
        const t = now();
        if (t < A || t > B) seek(A);
      }
      updateLoopUI();
    }

    function clearLoop() {
      A = B = null;
      looping = false;
      updateLoopUI();
    }

    // ---- Zoom / view window ----
    const span = () => v1 - v0;
    const xPct = (t: number) => ((t - v0) / span()) * 100;

    function clampView() {
      const s = Math.min(Math.max(span(), MIN_SPAN), dur);
      if (v0 < 0) v0 = 0;
      v1 = v0 + s;
      if (v1 > dur) {
        v1 = dur;
        v0 = dur - s;
      }
    }

    function zoomAt(f: number, center: number) {
      if (!dur) return;
      const old = span();
      const s = Math.min(Math.max(old * f, MIN_SPAN), dur);
      v0 = center - (center - v0) * (s / old);
      v1 = v0 + s;
      clampView();
    }

    function zoomCentered(f: number, center: number) {
      if (!dur) return;
      const s = Math.min(Math.max(span() * f, MIN_SPAN), dur);
      v0 = center - s / 2;
      v1 = v0 + s;
      clampView();
    }

    function panTo(v0new: number) {
      const s = span();
      v0 = v0new;
      v1 = v0 + s;
      clampView();
    }

    function fitLoop() {
      if (A == null || B == null) {
        msg("Set both A and B to fit the loop.");
        return;
      }
      msg("");
      const pad = Math.max((B - A) * 0.1, 0.1);
      v0 = A - pad;
      v1 = B + pad;
      clampView();
    }

    function fitAll() {
      if (dur) {
        v0 = 0;
        v1 = dur;
      }
    }

    // ---- Rendering ----
    function place(el: HTMLElement, t: number | null) {
      if (t == null || !dur) {
        el.style.display = "none";
        return;
      }
      const p = xPct(t);
      if (p < 0 || p > 100) {
        el.style.display = "none";
        return;
      }
      el.style.display = "block";
      el.style.left = p + "%";
    }

    let tickKey = "";
    function renderTicks() {
      const w = track.clientWidth || 600;
      const key = v0.toFixed(4) + "," + v1.toFixed(4) + "," + w;
      if (key === tickKey) return;
      tickKey = key;
      const box = $("ticks");
      box.textContent = "";
      if (!dur) return;
      const target = span() / Math.max(2, Math.floor(w / 80));
      const steps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
      const step = steps.find((s) => s >= target) || 7200;
      const dec = step < 0.1 ? 2 : step < 1 ? 1 : 0;
      for (let k = Math.ceil(v0 / step); k * step <= v1; k++) {
        const t = Math.round(k * step * 100) / 100;
        const m = Math.floor(t / 60);
        const s = (t - m * 60).toFixed(dec).padStart(dec ? dec + 3 : 2, "0");
        const d = document.createElement("div");
        d.className = "tick";
        d.style.left = xPct(t) + "%";
        d.textContent = m + ":" + s;
        box.appendChild(d);
      }
    }

    let gridKey = "";
    function renderGrid() {
      const w = track.clientWidth || 600;
      const key = [
        v0.toFixed(4),
        v1.toFixed(4),
        w,
        $<HTMLInputElement>("bpm").value,
        $<HTMLInputElement>("tsNum").value,
        OFFSET.toFixed(4),
      ].join(",");
      if (key === gridKey) return;
      gridKey = key;
      const box = $("gridlines");
      box.textContent = "";
      if (!dur) return;
      const bl = beatLen();
      if (!(bl > 0)) return;
      const perBar = Math.max(1, parseInt($<HTMLInputElement>("tsNum").value, 10) || 4);
      const first = Math.floor((v0 - OFFSET) / bl);
      const last = Math.ceil((v1 - OFFSET) / bl);
      for (let i = first; i <= last; i++) {
        const t = OFFSET + i * bl;
        if (t < 0 || t > dur) continue;
        const d = document.createElement("div");
        d.className = "gridline" + ((((i % perBar) + perBar) % perBar === 0) ? " bar" : "");
        d.style.left = xPct(t) + "%";
        box.appendChild(d);
      }
    }

    function render(t: number) {
      place($("playhead"), t);
      place($("hA"), A);
      place($("hB"), B);
      place($("marker"), marker);

      const r = $("region");
      if (A != null && B != null && dur) {
        const l = Math.max(0, xPct(A)),
          rr = Math.min(100, xPct(B));
        if (rr > l) {
          r.style.display = "block";
          r.style.left = l + "%";
          r.style.width = rr - l + "%";
        } else r.style.display = "none";
      } else r.style.display = "none";

      renderTicks();
      renderGrid();

      if (dur) {
        $("ovWin").style.left = (v0 / dur) * 100 + "%";
        $("ovWin").style.width = (span() / dur) * 100 + "%";
        $("ovHead").style.left = (t / dur) * 100 + "%";
        const or_ = $("ovRegion");
        if (A != null && B != null) {
          or_.style.display = "block";
          or_.style.left = (A / dur) * 100 + "%";
          or_.style.width = ((B - A) / dur) * 100 + "%";
        } else or_.style.display = "none";
        $("zoomVal").textContent = (dur / span()).toFixed(1) + "×";
      }
    }

    let rafId = 0;
    function tick() {
      if (ok()) {
        const d = player!.getDuration();
        if (d && d !== dur) {
          dur = d;
          $("dur").textContent = fmt(dur);
          fitAll();
        }
        const t = now();
        $("cur").textContent = fmt(t);

        if (looping && A != null && B != null && t >= B && performance.now() - lastLoopSeek > 250) {
          lastLoopSeek = performance.now();
          player!.seekTo(A, true);
        }

        metroStep(t);

        if (
          dur &&
          !drag &&
          !ovDrag &&
          player!.getPlayerState() === window.YT!.PlayerState.PLAYING &&
          span() < dur &&
          (t > v1 || t < v0)
        ) {
          panTo(t - span() * 0.05);
        }

        render(t);
      }
      rafId = requestAnimationFrame(tick);
    }

    // ---- Buttons ----
    $("loadBtn").onclick = load;
    $<HTMLInputElement>("url").addEventListener("keydown", (e) => {
      if (e.key === "Enter") load();
    });
    $("playBtn").onclick = togglePlay;
    root.querySelectorAll<HTMLElement>("[data-seek]").forEach((b) => {
      b.onclick = () => seek(now() + parseFloat(b.dataset.seek!));
    });
    $("setA").onclick = (e) => setPoint("A", now(), !(e as MouseEvent).altKey);
    $("setB").onclick = (e) => setPoint("B", now(), !(e as MouseEvent).altKey);
    root.querySelectorAll<HTMLElement>("[data-nudge]").forEach((b) => {
      b.onclick = () => {
        const w = b.dataset.nudge!;
        if (w === "Off") {
          setOffset(OFFSET + parseFloat(b.dataset.d!));
          return;
        }
        const cur = w === "A" ? A : B;
        if (cur == null) return;
        setPoint(w as "A" | "B", cur + parseFloat(b.dataset.d!), false);
      };
    });
    $("setOffset").onclick = () => setOffset(now());
    $("snapBtn").onclick = cycleSnap;
    $("metroBtn").onclick = toggleMetro;
    $("loopBtn").onclick = toggleLoop;
    $("clearBtn").onclick = clearLoop;
    $("zoomIn").onclick = () => zoomCentered(0.5, now());
    $("zoomOut").onclick = () => zoomCentered(2, now());
    $("fitLoop").onclick = fitLoop;
    $("fitAll").onclick = fitAll;
    $<HTMLInputElement>("speed").oninput = (e) => setRate(parseFloat((e.target as HTMLInputElement).value));
    root.querySelectorAll<HTMLElement>("[data-rate]").forEach((b) => {
      b.onclick = () => setRate(parseFloat(b.dataset.rate!));
    });

    // ---- Timeline: click to seek, drag to select, drag handles, wheel zoom/pan ----
    const track = $("track");
    let drag: Drag | null = null;
    const timeAt = (x: number) => {
      const r = track.getBoundingClientRect();
      return clamp(v0 + ((x - r.left) / r.width) * span());
    };

    const onTrackPointerDown = (e: PointerEvent) => {
      if (!dur) return;
      track.setPointerCapture(e.pointerId);
      if (e.shiftKey && A != null && B != null) {
        drag = { mode: "slide", x0: e.clientX, t0: timeAt(e.clientX), A0: A, B0: B };
      } else if (e.target === $("hA")) drag = { mode: "A" };
      else if (e.target === $("hB")) drag = { mode: "B" };
      else drag = { mode: "new", x0: e.clientX, t0: maybeSnap(timeAt(e.clientX), e) };
    };
    const onTrackPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      if (drag.mode === "slide") {
        const len = drag.B0 - drag.A0;
        let newA = drag.A0 + (timeAt(e.clientX) - drag.t0);
        newA = Math.max(0, Math.min((dur || 0) - len, newA));
        if (snapMode !== "off" && !e.altKey) newA = snapTime(newA);
        newA = Math.max(0, Math.min((dur || 0) - len, newA));
        A = newA;
        B = newA + len;
        updateLoopUI();
        return;
      }
      const t = maybeSnap(timeAt(e.clientX), e);
      if (drag.mode === "A") {
        A = B != null ? Math.min(t, B) : t;
        updateLoopUI();
      } else if (drag.mode === "B") {
        B = A != null ? Math.max(t, A) : t;
        updateLoopUI();
      } else if (Math.abs(e.clientX - drag.x0) > 4) {
        A = Math.min(drag.t0, t);
        B = Math.max(drag.t0, t);
        updateLoopUI();
      }
    };
    const onTrackPointerUp = (e: PointerEvent) => {
      if (!drag) return;
      if (drag.mode === "new") {
        if (Math.abs(e.clientX - drag.x0) <= 4) {
          marker = drag.t0;
          seek(drag.t0);
        } else if (looping) seek(A!);
      }
      drag = null;
    };
    const onTrackWheel = (e: WheelEvent) => {
      if (!dur) return;
      e.preventDefault();
      const r = track.getBoundingClientRect();
      const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (e.shiftKey || horiz) {
        const d = horiz ? e.deltaX : e.deltaY;
        panTo(v0 + (d / r.width) * span());
      } else {
        zoomAt(Math.exp(e.deltaY * 0.0015), timeAt(e.clientX));
      }
    };
    track.addEventListener("pointerdown", onTrackPointerDown);
    track.addEventListener("pointermove", onTrackPointerMove);
    track.addEventListener("pointerup", onTrackPointerUp);
    track.addEventListener("wheel", onTrackWheel, { passive: false });

    // ---- Overview strip: drag to pan ----
    const ov = $("overview");
    let ovDrag = false;
    function ovPan(x: number) {
      const r = ov.getBoundingClientRect();
      const t = ((x - r.left) / r.width) * dur;
      panTo(t - span() / 2);
    }
    const onOvPointerDown = (e: PointerEvent) => {
      if (!dur) return;
      ov.setPointerCapture(e.pointerId);
      ovDrag = true;
      ovPan(e.clientX);
    };
    const onOvPointerMove = (e: PointerEvent) => {
      if (ovDrag) ovPan(e.clientX);
    };
    const onOvPointerUp = () => {
      ovDrag = false;
    };
    ov.addEventListener("pointerdown", onOvPointerDown);
    ov.addEventListener("pointermove", onOvPointerMove);
    ov.addEventListener("pointerup", onOvPointerUp);

    // ---- Keyboard ----
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" && (target as HTMLInputElement).type === "text") return;
      const k = e.key.toLowerCase();
      if (k === " ") {
        e.preventDefault();
        togglePlay();
      } else if (k === "a") setPoint("A", now(), !e.altKey);
      else if (k === "b") setPoint("B", now(), !e.altKey);
      else if (k === "l") toggleLoop();
      else if (k === "j") jumpToMarker();
      else if (k === "c") clearLoop();
      else if (k === "f") fitLoop();
      else if (k === "0") fitAll();
      else if (k === "g") cycleSnap();
      else if (k === "m") toggleMetro();
      else if (k === "=" || k === "+") zoomCentered(0.5, now());
      else if (k === "-" || k === "_") zoomCentered(2, now());
      else if (k === "arrowleft") {
        e.preventDefault();
        seek(now() - (e.shiftKey ? 5 : 1));
      } else if (k === "arrowright") {
        e.preventDefault();
        seek(now() + (e.shiftKey ? 5 : 1));
      } else if (k === "[") setRate(parseFloat($<HTMLInputElement>("speed").value) - 0.05);
      else if (k === "]") setRate(parseFloat($<HTMLInputElement>("speed").value) + 0.05);
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", onKeyDown);
      track.removeEventListener("pointerdown", onTrackPointerDown);
      track.removeEventListener("pointermove", onTrackPointerMove);
      track.removeEventListener("pointerup", onTrackPointerUp);
      track.removeEventListener("wheel", onTrackWheel);
      ov.removeEventListener("pointerdown", onOvPointerDown);
      ov.removeEventListener("pointermove", onOvPointerMove);
      ov.removeEventListener("pointerup", onOvPointerUp);
      if (player) player.destroy();
    };
  }, []);

  return (
    <div className="feature-page" ref={containerRef}>
      <header className="feature-header">
        <Link href="/" className="back-link">
          ← Fifth Guitar
        </Link>
        <button
          type="button"
          className="help-btn"
          onClick={() => setHelpOpen(true)}
          aria-label="Help and keyboard shortcuts"
        >
          ?
        </button>
      </header>

      <h1>Practice Looper</h1>

      <div className="url">
        <input id="url" type="text" placeholder="Paste a YouTube link or video ID" autoComplete="off" />
        <button id="loadBtn" className="primary">
          Load
        </button>
      </div>

      <div className="video">
        <div id="player" className="empty">
          Paste a link above to load a video.
        </div>
      </div>
      <p id="msg"></p>

      <div className="track" id="track">
        <div className="ticks" id="ticks"></div>
        <div className="gridlines" id="gridlines"></div>
        <div className="region" id="region"></div>
        <div className="handle" id="hA" data-l="A"></div>
        <div className="handle" id="hB" data-l="B"></div>
        <div className="marker" id="marker"></div>
        <div className="playhead" id="playhead"></div>
      </div>
      <div className="overview" id="overview">
        <div className="ov-region" id="ovRegion"></div>
        <div className="ov-win" id="ovWin"></div>
        <div className="ov-head" id="ovHead"></div>
      </div>
      <div className="times">
        <span id="cur">0:00.00</span>
        <span id="dur">0:00.00</span>
      </div>

      <div className="rows">
        <div className="row">
          <span className="name">Play</span>
          <button data-seek="-5">−5s</button>
          <button data-seek="-1">−1s</button>
          <button id="playBtn">Play</button>
          <button data-seek="1">+1s</button>
          <button data-seek="5">+5s</button>
        </div>

        <div className="row">
          <span className="name">Loop</span>
          <button id="setA">Set A</button>
          <button data-nudge="A" data-d="-0.1">
            −.1
          </button>
          <span className="num" id="aVal">
            –
          </span>
          <button data-nudge="A" data-d="0.1">
            +.1
          </button>
          <span className="sep"></span>
          <button id="setB">Set B</button>
          <button data-nudge="B" data-d="-0.1">
            −.1
          </button>
          <span className="num" id="bVal">
            –
          </span>
          <button data-nudge="B" data-d="0.1">
            +.1
          </button>
          <span className="sep"></span>
          <button id="loopBtn">Loop off</button>
          <button id="clearBtn">Clear</button>
        </div>

        <div className="row">
          <span className="name">Grid</span>
          <span className="lbl">BPM</span>
          <input id="bpm" className="numIn" type="number" min={20} max={400} step={0.1} defaultValue={120} />
          <span className="sep"></span>
          <span className="lbl">Sig</span>
          <input id="tsNum" className="numIn" type="number" min={1} max={32} step={1} defaultValue={4} style={{ width: 44 }} />
          <span className="lbl">/</span>
          <select id="tsDen" className="numIn" defaultValue="4">
            <option>2</option>
            <option value="4">4</option>
            <option>8</option>
            <option>16</option>
          </select>
          <span className="sep"></span>
          <button id="setOffset">Set offset</button>
          <button data-nudge="Off" data-d="-0.05">
            −.05
          </button>
          <span className="num" id="offVal">
            0:00.00
          </span>
          <button data-nudge="Off" data-d="0.05">
            +.05
          </button>
          <span className="sep"></span>
          <button id="snapBtn">Snap: off</button>
          <button id="metroBtn">Metro: off</button>
        </div>

        <div className="row">
          <span className="name">Zoom</span>
          <button id="zoomOut">Zoom out</button>
          <span className="num" id="zoomVal">
            1.0×
          </span>
          <button id="zoomIn">Zoom in</button>
          <span className="sep"></span>
          <button id="fitLoop">Fit loop</button>
          <button id="fitAll">Full</button>
        </div>

        <div className="row">
          <span className="name">Speed</span>
          <input id="speed" type="range" min={0.25} max={2} step={0.05} defaultValue={1} />
          <span className="num" id="speedVal">
            1.00×
          </span>
          <button data-rate="0.5">0.5</button>
          <button data-rate="0.75">0.75</button>
          <button data-rate="1">1</button>
        </div>
      </div>

      <p className="hint">
        Drag the bar to select a loop, click it to drop a marker, scroll to zoom. Tap <kbd>?</kbd> above for the full
        shortcut list.
      </p>

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} title="Practice Looper shortcuts">
        <table>
          <caption>Keyboard</caption>
          <tbody>
            <tr>
              <th>
                <kbd>Space</kbd>
              </th>
              <td>Play / pause</td>
            </tr>
            <tr>
              <th>
                <kbd>A</kbd> / <kbd>B</kbd>
              </th>
              <td>Set loop point A / B at the current time</td>
            </tr>
            <tr>
              <th>
                <kbd>L</kbd>
              </th>
              <td>Toggle loop on/off</td>
            </tr>
            <tr>
              <th>
                <kbd>J</kbd>
              </th>
              <td>Jump to the marker and play</td>
            </tr>
            <tr>
              <th>
                <kbd>C</kbd>
              </th>
              <td>Clear the loop</td>
            </tr>
            <tr>
              <th>
                <kbd>←</kbd> / <kbd>→</kbd>
              </th>
              <td>Seek 1s (hold Shift for 5s)</td>
            </tr>
            <tr>
              <th>
                <kbd>[</kbd> / <kbd>]</kbd>
              </th>
              <td>Speed down / up</td>
            </tr>
            <tr>
              <th>
                <kbd>+</kbd> / <kbd>−</kbd>
              </th>
              <td>Zoom in / out on the timeline</td>
            </tr>
            <tr>
              <th>
                <kbd>F</kbd>
              </th>
              <td>Fit view to the loop</td>
            </tr>
            <tr>
              <th>
                <kbd>0</kbd>
              </th>
              <td>Fit view to the whole video</td>
            </tr>
            <tr>
              <th>
                <kbd>G</kbd>
              </th>
              <td>Cycle snap: off → beat → bar</td>
            </tr>
            <tr>
              <th>
                <kbd>M</kbd>
              </th>
              <td>Toggle metronome</td>
            </tr>
          </tbody>
        </table>

        <table>
          <caption>Timeline gestures</caption>
          <tbody>
            <tr>
              <th>Tap</th>
              <td>Seek there and drop a marker</td>
            </tr>
            <tr>
              <th>Drag</th>
              <td>Select a new A/B loop region</td>
            </tr>
            <tr>
              <th>Drag a handle</th>
              <td>Resize the A or B edge</td>
            </tr>
            <tr>
              <th>Shift + drag region</th>
              <td>Slide the whole loop without resizing it</td>
            </tr>
            <tr>
              <th>Alt + tap/drag</th>
              <td>Ignore snap for a one-off custom selection</td>
            </tr>
            <tr>
              <th>Scroll / pinch</th>
              <td>Zoom the timeline</td>
            </tr>
            <tr>
              <th>Shift + scroll</th>
              <td>Pan the timeline</td>
            </tr>
            <tr>
              <th>Drag the thin strip</th>
              <td>Pan around when zoomed in</td>
            </tr>
          </tbody>
        </table>
        <p className="note">The beat/bar grid always reflects the BPM, time signature and offset set in the Grid row.</p>
        <p className="note">If keys stop responding, click outside the video first — the embedded player can steal focus.</p>
      </HelpModal>
    </div>
  );
}
