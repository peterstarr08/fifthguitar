"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { loadYouTubeApi, parseId, YT_ERRORS, type YTPlayer } from "@/lib/youtube";
import type { Engine } from "./engine";
import { PPQ } from "./model";
import type { Store } from "./store";
import { makeTap } from "./tap";

const nearest = (rates: number[], r: number) => rates.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a), rates[0] ?? 1);

/**
 * Reference video. YouTube plays inside a cross-origin iframe, so its audio can't go through the
 * mixer or EQ; this strip just keeps it in step with the composer's transport (play/pause/seek/
 * tempo) by polling, correcting drift with seeks. `start` is the video time that lands on bar 1.
 */
export default function YouTubeStrip({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const host = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState("");
  const [tap] = useState(makeTap);
  const yt = store.project.youtube;
  const id = yt?.id;

  useEffect(() => {
    if (!id || !host.current) return;
    const box = host.current;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let ready = false;
    let seenAnchor = -1;
    let seenTick = -1;
    let wasPlaying = false;

    void loadYouTubeApi().then((YT) => {
      if (cancelled) return;
      const el = document.createElement("div");
      box.appendChild(el);
      const player = new YT.Player(el, {
        videoId: id,
        playerVars: { rel: 0, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => {
            ready = true;
            playerRef.current = player;
            player.setVolume(store.project.youtube?.vol ?? 80);
            timer = setInterval(sync, 250);
          },
          onError: (e) => setMsg(YT_ERRORS[e.data] ?? `Player error ${e.data}`),
        },
      });
    });

    const sync = () => {
      const p = playerRef.current;
      const cfg = store.project.youtube;
      const eng = engineRef.current;
      if (!ready || !p || !cfg || !eng) return;
      const rate = store.project.tempo / cfg.bpm;
      const best = nearest(p.getAvailablePlaybackRates?.() ?? [1], rate);
      p.setPlaybackRate(best);
      p.setVolume(cfg.vol);

      const tick = eng.tick();
      const expected = cfg.start + (tick * 60) / (cfg.bpm * PPQ);
      const state = p.getPlayerState();

      if (store.playing) {
        if (expected < 0) {
          if (state === 1) p.pauseVideo(); // the video starts after bar 1; wait for it
        } else if (eng.anchorVersion !== seenAnchor || state !== 1) {
          seenAnchor = eng.anchorVersion;
          p.seekTo(expected, true);
          p.playVideo();
        } else if (Math.abs(p.getCurrentTime() - expected) > 0.3) {
          p.seekTo(expected, true);
        }
      } else {
        if (wasPlaying && state === 1) p.pauseVideo();
        if (Math.abs(tick - seenTick) > 1 && expected >= 0 && seenTick >= 0) p.seekTo(expected, true); // playhead moved while stopped
      }
      wasPlaying = store.playing;
      seenTick = tick;
    };

    return () => {
      cancelled = true;
      clearInterval(timer);
      playerRef.current?.destroy();
      playerRef.current = null;
      box.textContent = "";
    };
  }, [id, store, engineRef]);

  const load = () => {
    const vid = parseId(url);
    if (!vid) return setMsg("That doesn't look like a YouTube link.");
    setMsg("");
    store.setYoutube({ id: vid, start: 0, bpm: store.project.tempo, vol: 80, ...(vid === id ? yt : {}) });
  };
  const set = (f: (y: NonNullable<typeof yt>) => void) => {
    if (!yt) return;
    f(yt);
    store.emit("project");
  };
  const syncHere = () => {
    const p = playerRef.current;
    const eng = engineRef.current;
    if (!p || !eng || !yt) return;
    set((y) => (y.start = p.getCurrentTime() - (eng.tick() * 60) / (y.bpm * PPQ)));
    store.toast("Synced: this video moment is now at the playhead.");
  };

  return (
    <div className="cp-yt">
      <div className="cp-yt-bar">
        <input
          type="text"
          placeholder="Paste a YouTube link…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && load()}
          aria-label="YouTube link"
        />
        <button onClick={load}>Load</button>
        {yt && (
          <>
            <label className="cp-field"><span>Video BPM</span>
              <input type="number" min={30} max={300} step={0.1} value={yt.bpm} onChange={(e) => set((y) => (y.bpm = Math.max(30, Math.min(300, parseFloat(e.target.value) || y.bpm))))} />
            </label>
            <button onClick={() => { const b = tap(); if (b) set((y) => (y.bpm = b)); }} title="Tap along with the beat">Tap</button>
            <button onClick={() => set((y) => (y.bpm = store.project.tempo))} title="Use the project tempo">= Project</button>
            <button onClick={syncHere} title="Pause the video on bar 1's downbeat, put the playhead on bar 1, then click">Sync here</button>
            <label className="cp-field"><span>Vol</span>
              <input type="range" min={0} max={100} value={yt.vol} onChange={(e) => set((y) => (y.vol = Number(e.target.value)))} />
            </label>
            <button onClick={() => store.setYoutube(undefined)} aria-label="Remove video">✕</button>
          </>
        )}
      </div>
      {msg && <div className="cp-yt-msg">{msg}</div>}
      <div className="cp-yt-body" style={{ display: yt ? "flex" : "none" }}>
        <div className="cp-yt-frame" ref={host} />
        <p className="cp-yt-help">
          Reference only: YouTube audio can&apos;t go through the mixer or EQ (import an audio file for that). To align: find
          the downbeat in the video, pause there, set the playhead to bar 1, press <b>Sync here</b>. The video follows play,
          seek and tempo (at YouTube&apos;s nearest speed).
        </p>
      </div>
    </div>
  );
}
