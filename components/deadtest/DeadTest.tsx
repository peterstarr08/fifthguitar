"use client";

import { useEffect, useRef, useState } from "react";
import * as Tone from "tone";
import { loadPitchVoice, type PitchVoice } from "../composer/sampler";
import { DEAD_VARIANTS, deadVariant, setDeadVariant } from "../composer/deadnote";
import "./deadtest.css";

const INSTRUMENTS = [
  ["electric_guitar_clean", "Clean guitar"],
  ["electric_guitar_muted", "Muted guitar (GM)"],
  ["overdriven_guitar", "Overdriven guitar"],
  ["distortion_guitar", "Distortion guitar"],
  ["acoustic_guitar_nylon", "Nylon guitar"],
  ["electric_bass_finger", "Bass (finger)"],
] as const;

const E2 = 40;
/** One bar of eighths, 'x' = dead: a chug riff, a funk scratch bar, a dead-chord rake, fast ghost sixteenths. */
type Step = [kind: "n" | "x", pitch: number, beats: number, vel?: number];
const PATTERNS: Record<string, { label: string; bpm: number; steps: Step[]; chords?: boolean }> = {
  single: { label: "Single x", bpm: 100, steps: [["x", E2 + 7, 1, 100]] },
  chug: {
    label: "Chug riff",
    bpm: 120,
    steps: [
      ["n", E2, 0.5], ["x", E2, 0.5], ["n", E2, 0.5], ["x", E2, 0.5],
      ["n", E2 + 3, 0.5], ["x", E2, 0.5], ["n", E2 + 5, 0.5], ["x", E2 + 5, 0.5],
    ],
  },
  funk: {
    label: "Funk scratches",
    bpm: 96,
    steps: [
      ["n", E2 + 12 + 7, 0.25, 110], ["x", E2 + 12 + 7, 0.25, 80], ["x", E2 + 12 + 7, 0.25, 70], ["n", E2 + 12 + 10, 0.25, 105],
      ["x", E2 + 12 + 7, 0.25, 75], ["n", E2 + 12 + 7, 0.25, 100], ["x", E2 + 12 + 7, 0.25, 70], ["x", E2 + 12 + 7, 0.25, 85],
    ],
  },
  fast: {
    label: "Fast 16ths",
    bpm: 140,
    steps: Array.from({ length: 16 }, (_, i): Step => [i % 4 === 0 ? "n" : "x", E2 + 7, 0.25, i % 4 === 0 ? 110 : 85]),
  },
  rake: { label: "Dead chord rake", bpm: 90, steps: [], chords: true },
};

export default function DeadTest() {
  const [inst, setInst] = useState<string>(INSTRUMENTS[0][0]);
  const [status, setStatus] = useState("loading samples...");
  const [active, setActive] = useState(deadVariant().id);
  const [playing, setPlaying] = useState("");
  const [drive, setDrive] = useState(false);
  const [vol, setVol] = useState(0.8);
  const voice = useRef<PitchVoice | null>(null);
  const master = useRef<Tone.Gain | null>(null);
  const fx = useRef<Tone.Distortion | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    let dead = false;
    const m = new Tone.Gain(vol);
    const d = new Tone.Distortion(0.6);
    master.current = m;
    fx.current = d;
    m.toDestination();
    loadPitchVoice(inst, drive ? d : m, "fifthguitar-deadtest")
      .then((v) => {
        if (dead) return v.dispose();
        voice.current = v;
        setStatus("ready");
      })
      .catch((e) => setStatus("failed to load: " + (e instanceof Error ? e.message : String(e))));
    return () => {
      dead = true;
      voice.current?.dispose();
      voice.current = null;
      m.dispose();
      d.dispose();
    };
    // volume has its own effect below; changing it must not reload the samples
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inst, drive]);

  useEffect(() => {
    if (master.current) master.current.gain.value = vol;
  }, [vol]);

  // Distortion routes to the master gain
  useEffect(() => {
    if (master.current && fx.current) fx.current.connect(master.current);
  }, [inst, drive, status]);

  const stopAll = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    voice.current?.stop();
    setPlaying("");
  };

  /** Schedule one pattern from `t0` (Tone time); returns when it ends. */
  const schedule = (key: string, t0: number): number => {
    const v = voice.current!;
    const p = PATTERNS[key];
    const sec = 60 / p.bpm;
    if (p.chords) {
      // a rake across the low strings, dead, then the same chord played open for contrast
      const chord = [E2, E2 + 7, E2 + 12, E2 + 15];
      chord.forEach((n) => v.dead(n, 100, t0));
      chord.forEach((n) => v.dead(n, 90, t0 + sec));
      chord.forEach((n, i) => v.play(n, sec * 0.9, 90, t0 + sec * 2 + i * 0.01));
      return t0 + sec * 3.5;
    }
    let t = t0;
    for (const [kind, pitch, beats, vel = 100] of p.steps) {
      if (kind === "x") v.dead(pitch, vel, t);
      else v.play(pitch, beats * sec * 0.9, vel, t);
      t += beats * sec;
    }
    return t + 0.25;
  };

  const run = async (variantIds: string[], key: string) => {
    if (!voice.current) return;
    await Tone.start();
    stopAll();
    let t = Tone.now() + 0.1;
    const t00 = t;
    const first = deadVariant().id;
    variantIds.forEach((id, i) => {
      const startAt = t;
      // the variant is read when each dead note is scheduled, so switch right before scheduling this block
      timers.current.push(
        window.setTimeout(() => setPlaying(id), Math.max(0, (startAt - t00) * 1000)),
      );
      setDeadVariant(id);
      t = schedule(key, t) + (i < variantIds.length - 1 ? 0.35 : 0);
    });
    // `playDead` reads the variant at scheduling time, which is now, so every block above used `id` correctly
    setDeadVariant(variantIds.length === 1 ? variantIds[0] : first);
    setActive(deadVariant().id);
    timers.current.push(window.setTimeout(() => setPlaying(""), (t - t00) * 1000));
  };

  const choose = (id: string) => {
    setDeadVariant(id);
    setActive(id);
  };

  return (
    <div className="dt">
      <header className="dt-head">
        <h1>Dead note tester</h1>
        <p>
          Development only. Pick a variant and a pattern, or run <b>A/B all</b> to hear every variant in turn. The Composer always plays
          <b> Brighter</b> (<code>DEFAULT_DEAD</code> in <code>deadnote.ts</code>); open <code>samples/dead-notes.gp</code> there to hear it in a real tab. Changes here last until reload.
        </p>
      </header>

      <section className="dt-bar">
        <label>
          Instrument{" "}
          <select value={inst} onChange={(e) => {
              setStatus("loading samples...");
              setInst(e.target.value);
            }}>
            {INSTRUMENTS.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={drive} onChange={(e) => {
              setStatus("loading samples...");
              setDrive(e.target.checked);
            }} /> Extra distortion
        </label>
        <label>
          Volume{" "}
          <input type="range" min={0.1} max={1.5} step={0.05} value={vol} onChange={(e) => setVol(+e.target.value)} />
        </label>
        <button onClick={stopAll}>Stop</button>
        <span className="dt-status">{status}</span>
      </section>

      <section className="dt-bar">
        <span>A/B all variants:</span>
        {Object.entries(PATTERNS).map(([key, p]) => (
          <button key={key} disabled={status !== "ready"} onClick={() => run(DEAD_VARIANTS.map((v) => v.id), key)}>
            {p.label}
          </button>
        ))}
      </section>

      <ul className="dt-list">
        {DEAD_VARIANTS.map((v) => (
          <li key={v.id} className={(playing === v.id ? "on " : "") + (active === v.id ? "sel" : "")}>
            <div className="dt-name">
              <b>{v.name}</b>
              {active === v.id && <i> selected</i>}
              <p>{v.desc}</p>
            </div>
            <div className="dt-btns">
              {Object.entries(PATTERNS).map(([key, p]) => (
                <button key={key} disabled={status !== "ready"} onClick={() => run([v.id], key)}>
                  {p.label}
                </button>
              ))}
              <button className="use" onClick={() => choose(v.id)} disabled={active === v.id}>
                Select
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
