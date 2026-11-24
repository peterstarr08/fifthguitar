"use client";

import { useState, type RefObject } from "react";
import { audioData } from "./audio";
import type { Engine } from "./engine";
import { FADE_SHAPES, PPQ, type FadeShape } from "./model";
import type { Store } from "./store";
import NumField from "./NumField";
import { startStemSplit } from "./session";
import { makeTap } from "./tap";
import { alignBeats, detectTempo, type BeatAlignment, type TempoAnalysis, type TempoEstimate } from "./tempo";

interface Detection {
  trackId: number;
  analysis: TempoAnalysis;
  estimate: TempoEstimate;
  alignment: BeatAlignment;
  drifting: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmt = (b: number) => (Math.round(b * 100) / 100).toString();

/**
 * Tempo + alignment controls for the selected imported song: type / tap / detect its BPM, then line
 * its first downbeat up with bar 1. Detection analyses the whole file (see tempo.ts), so stray hits
 * or a count-in before the groove don't throw it; ambiguous half/double readings are offered as chips.
 */
export default function SongPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const [tap] = useState(makeTap);
  const [busy, setBusy] = useState<number | null>(null); // 0..1 while analysing
  const [det, setDet] = useState<Detection | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [matchProject, setMatchProject] = useState(true);
  const [error, setError] = useState("");
  const [stemErr, setStemErr] = useState("");
  const t = store.track;
  // the song being edited: the file of the selected clip, else of the track's first clip
  const clipsHere = t.clips ?? [];
  const focus = clipsHere.find((c) => store.clipSel.has(c.id)) ?? clipsHere[0];
  const a = focus ? store.project.sources?.[focus.src] : undefined;
  const data = focus ? audioData.get(focus.src) : undefined;
  const result = det && det.trackId === t.id ? det : null;
  if (!a) return null;

  const refresh = () => engineRef.current?.refresh();

  const hasStems = Object.values(store.project.sources ?? {}).some((x) => x.of === a.key);
  const job = store.job;
  const running = job?.kind === "stems" && job.trackId === t.id;
  const split = () => {
    if (!data || job) return;
    const min = data.buffer.duration / 60;
    if (min > 15) return setStemErr("That song is over 15 minutes. Use a shorter file for stem splitting.");
    if (min > 7 && !window.confirm(`This song is ${min.toFixed(1)} minutes. Splitting uses a lot of memory and time (roughly ${Math.round(min * 0.1 * 10) / 10} GB, longer on a CPU). Continue?`)) return;
    setStemErr("");
    startStemSplit(store, t.id, a.key);
  };
  const setBpm = (bpm: number) => {
    store.setSource(a.key, { bpm: clamp(Math.round(bpm * 100) / 100, 30, 300) });
    refresh();
  };
  const nudge = (beats: number) => {
    store.setSource(a.key, { start: a.start + (beats * 60) / a.bpm });
    refresh();
  };

  const run = async () => {
    if (!data) return;
    setError("");
    setBusy(0);
    try {
      const chans = Array.from({ length: data.buffer.numberOfChannels }, (_, i) => data.buffer.getChannelData(i));
      const r = await detectTempo(chans, data.buffer.sampleRate, store.project.beatsPerBar, setBusy);
      setDet({ trackId: t.id, ...r });
      setPick(r.drifting ? r.alignment.bpm : r.estimate.bpm);
    } catch {
      setError("Couldn't analyse that audio.");
    }
    setBusy(null);
  };

  const apply = () => {
    if (!result || pick === null) return;
    const primary = result.drifting ? result.alignment.bpm : result.estimate.bpm;
    const al = pick === primary ? result.alignment : alignBeats(result.analysis, pick, store.project.beatsPerBar);
    store.setSource(a.key, { bpm: al.bpm, start: al.downbeat });
    if (matchProject) store.setTempo(al.bpm);
    refresh();
    engineRef.current?.seek(0);
    store.toast(`Set song to ${fmt(al.bpm)} BPM, bar 1 at ${al.downbeat.toFixed(2)} s`);
  };

  // chips: the detected readings plus explicit half / double time
  const chips: number[] = [];
  if (result) {
    const base = result.drifting ? result.alignment.bpm : result.estimate.bpm;
    for (const b of [base, ...result.estimate.candidates.map((c) => c.bpm), base / 2, base * 2]) {
      if (b >= 40 && b <= 300 && chips.every((c) => Math.abs(c / b - 1) > 0.03)) chips.push(b);
    }
  }
  const conf = result?.estimate.confidence ?? 0;

  return (
    <div className="cp-song">
      <section>
        <h4>Tempo</h4>
        <div className="cp-row">
          <label className="cp-field"><span>Song BPM</span>
            <NumField label="Song BPM" className="w72" value={a.bpm} min={30} max={300} step={0.01} onCommit={setBpm} />
          </label>
          <button onClick={() => { const b = tap(); if (b) setBpm(b); }} title="Tap along with the song">Tap</button>
          <button onClick={() => setBpm(store.project.tempo)} title="Use the project tempo">= Project</button>
          <button onClick={() => store.setTempo(a.bpm)} title="Set the project tempo to this song's">Project = this</button>
        </div>
        <div className="cp-row">
          <button className="primary" disabled={!data || busy !== null} onClick={() => void run()}>
            {busy !== null ? `Analysing… ${Math.round(busy * 100)}%` : "Detect tempo"}
          </button>
          {!data && <span className="cp-hint">Relink the audio file first.</span>}
          {error && <span className="cp-hint bad">{error}</span>}
        </div>
      </section>

      <section>
        <h4>Clips</h4>
        {(() => {
          const sel = clipsHere.filter((c) => store.clipSel.has(c.id));
          const c0 = sel[0];
          const ids = new Set(sel.map((c) => c.id));
          return (
            <>
              <div className="cp-row">
                <button disabled={!data} onClick={() => store.splitAt(engineRef.current?.tick() ?? 0)} title="Split at the playhead (S)">Split</button>
                <button disabled={!sel.length} onClick={() => store.duplicateClips(ids)} title="Duplicate after itself (Ctrl+D)">Duplicate</button>
                <button disabled={!sel.length} onClick={() => store.deleteClips(ids)} title="Delete (Delete)">Delete</button>
              </div>
              {c0 ? (
                <div className="cp-row">
                  <label className="cp-field"><span>Gain dB</span>
                    <NumField label="Clip gain dB" className="w72" value={Math.round(20 * Math.log10(c0.gain) * 10) / 10} min={-40} max={12} step={0.5} onCommit={(v) => store.patchClips(ids, { gain: Math.pow(10, v / 20) })} />
                  </label>
                  <label className="cp-field"><span>Fade in s</span>
                    <NumField label="Fade in seconds" className="w72" value={Math.round(c0.fadeIn * 100) / 100} min={0} max={30} step={0.05} onCommit={(v) => store.patchClips(ids, { fadeIn: v })} />
                  </label>
                  <label className="cp-field"><span>Fade out s</span>
                    <NumField label="Fade out seconds" className="w72" value={Math.round(c0.fadeOut * 100) / 100} min={0} max={30} step={0.05} onCommit={(v) => store.patchClips(ids, { fadeOut: v })} />
                  </label>
                  <label className="cp-field"><span>Curve</span>
                    <select value={c0.shape ?? "lin"} aria-label="Fade curve" onChange={(e) => { store.patchClips(ids, { shape: e.target.value as FadeShape }); e.target.blur(); }}>
                      {FADE_SHAPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                  </label>
                </div>
              ) : (
                <span className="cp-hint">Click a clip in the arrangement. Drag to move, drag an edge to trim, drag the white squares at its top corners for fades, S splits at the playhead, Alt-drag a clip slips the audio inside it (both halves of a split keep the whole file), Alt-drag on empty lane space moves every clip. Clips that overlap crossfade automatically.</span>
              )}
            </>
          );
        })()}
      </section>

      {result && (
        <section>
          <h4>Detected</h4>
          <div className="cp-detect">
            <div className="cp-detect-head">
              <b className="mono">{fmt(result.drifting ? result.alignment.bpm : result.estimate.bpm)} BPM</b>
              <span className={`cp-conf ${conf >= 0.7 ? "hi" : conf >= 0.4 ? "mid" : "lo"}`}>
                {conf >= 0.7 ? "high confidence" : conf >= 0.4 ? "medium confidence" : "low confidence"}
              </span>
            </div>
            {conf < 0.4 && <p className="cp-hint">Not much of a steady beat found. Check by ear, or tap it in.</p>}
            {result.drifting && (
              <p className="cp-hint">
                The tempo drifts (live playing?): {fmt(result.estimate.bpm)} BPM on average, but {fmt(result.alignment.bpm)} near the start,
                which is what the grid is fitted to.
              </p>
            )}
            <div className="cp-chips" role="radiogroup" aria-label="Tempo reading">
              {chips.map((b) => (
                <button key={b} role="radio" aria-checked={pick === b} className={pick === b ? "on" : ""} onClick={() => setPick(b)}>
                  {fmt(b)}
                </button>
              ))}
            </div>
            <p className="cp-hint">Half / double readings are common: if the grid feels twice or half as dense as the music, pick the other chip.</p>
            <div className="cp-row">
              <button className="primary" onClick={apply} disabled={pick === null}>Apply tempo + align bar 1</button>
              <label className="cp-check"><input type="checkbox" checked={matchProject} onChange={(e) => setMatchProject(e.target.checked)} /> also set project BPM</label>
            </div>
          </div>
          </section>
      )}

      <section>
        <h4>Stems</h4>
        {a.stem ? (
          <p className="cp-hint">This is the <b>{a.stem}</b> stem of a split song. It plays in time with the others and has its own volume, pan and EQ.</p>
        ) : hasStems ? (
          <p className="cp-hint">Already split: the stems are the tracks just below this one (the original is muted, unmute it to hear the full mix).</p>
        ) : running ? (
          <div className="cp-prog" role="status">
            <p className="cp-hint">Splitting is running in the background. You can switch tracks or tabs; progress is in the status bar at the bottom.</p>
            <div className="cp-row"><button onClick={() => job?.cancel()}>Cancel</button></div>
          </div>
        ) : (
          <>
            <p className="cp-hint">
              Split this song into <b>drums, bass, other and vocals</b> tracks to mix, EQ and mute separately. Uses your GPU when the
              browser has one (Chrome / Edge); the first time it downloads a 170 MB model, which is then kept.
            </p>
            <div className="cp-row">
              <button className="primary" disabled={!data || !!job} title={job ? "Another task is running; wait for it or cancel it in the status bar" : undefined} onClick={split}>Split into stems</button>
            </div>
          </>
        )}
        {stemErr && <p className="cp-hint bad">{stemErr}</p>}
      </section>

      <section>
        <h4>Alignment</h4>
        <p className="cp-hint">
          Song position at bar 1: <b className="mono">{a.start.toFixed(2)} s</b>. Drag the waveform in the roll, nudge by a beat, or
          play to a downbeat, stop, and press <i>Bar 1 = playhead</i>.
        </p>
        <div className="cp-row">
          <button onClick={() => nudge(-1)} title="Move the song one beat earlier against the grid">◂ 1 beat</button>
          <button onClick={() => nudge(1)} title="Move the song one beat later against the grid">1 beat ▸</button>
          <button
            title="Play the song, stop on a downbeat, then press this: that moment becomes bar 1"
            onClick={() => {
              const tick = engineRef.current?.tick() ?? 0;
              store.setSource(a.key, { start: a.start + (tick * 60) / (a.bpm * PPQ) });
              engineRef.current?.seek(0);
              refresh();
            }}
          >
            Bar 1 = playhead
          </button>
        </div>
        {result && result.alignment.downbeatConfidence < 0.3 && pick !== null && (
          <p className="cp-hint">Which beat is the downbeat was a close call here. If bars feel shifted, nudge by a beat.</p>
        )}
      </section>
    </div>
  );
}
