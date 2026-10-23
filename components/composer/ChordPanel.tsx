"use client";

import { useState, type RefObject } from "react";
import * as A from "./actions";
import { degreeChords, parseChord, voiceChord, type Chord } from "./chords";
import type { Engine } from "./engine";
import { PPQ, barTicks, gridTicks } from "./model";
import { hasScale, KEY_NAMES } from "./scales";
import type { Store } from "./store";

const LENGTHS: [string, string][] = [
  ["b1", "1 beat"],
  ["b2", "2 beats"],
  ["bar1", "1 bar"],
  ["bar2", "2 bars"],
];
const RATES: [number, string][] = [
  [240, "1/8"],
  [120, "1/16"],
  [60, "1/32"],
];

/**
 * Chord stamp: type a chord (Em9, F#m7b5, A/C#) or click a diatonic degree, and it is written at the
 * playhead in the chosen style; the playhead then moves past it, so stamping a progression is just a
 * run of clicks / Enter presses. Voicings sit in each instrument's natural register.
 */
export default function ChordPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const [text, setText] = useState("");
  const [style, setStyle] = useState<A.ChordStyle>("block");
  const [length, setLength] = useState("bar1");
  const [octave, setOctave] = useState(0);
  const [inversion, setInversion] = useState(0);
  const [rate, setRate] = useState(120);
  const [sevenths, setSevenths] = useState(false);
  const [advance, setAdvance] = useState(true);
  const [msg, setMsg] = useState("");
  const p = store.project;
  const degrees = degreeChords(p, sevenths);

  const stamp = (chord: Chord) => {
    const eng = engineRef.current;
    if (!eng) return;
    const bar = barTicks(p);
    const len = length === "bar1" ? bar : length === "bar2" ? bar * 2 : (length === "b1" ? 1 : 2) * ((PPQ * 4) / p.beatUnit);
    const g = gridTicks(p, store.gridDiv);
    const raw = eng.tick();
    const at = store.snap ? Math.round(raw / g) * g : Math.round(raw);
    A.stampChord(store, { chord, style, len, octave, inversion, rate, spread: 30, vel: 100 }, at);
    for (const pt of voiceChord(chord, store.track.kind, octave, inversion)) eng.preview(store.track.id, pt, 90);
    if (advance) eng.seek(at + len);
    setMsg(`${chord.name} at bar ${Math.floor(at / bar) + 1}`);
  };

  const fromText = () => {
    const c = parseChord(text);
    if (!c) return setMsg(text.trim() ? `"${text.trim()}" isn't a chord I know (try Em, Cmaj7, F#m7b5, A/C#, G5)` : "Type a chord first, e.g. Em9");
    stamp(c);
  };

  const num = (label: string, v: number, set: (n: number) => void, min: number, max: number) => (
    <label className="cp-field"><span>{label}</span>
      <select aria-label={label} value={v} onChange={(e) => set(Number(e.target.value))}>
        {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((n) => (
          <option key={n} value={n}>{n > 0 ? `+${n}` : n}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="cp-chords">
      <section>
        <h4>Chord</h4>
        <div className="cp-row">
          <input
            id="cp-chord-input"
            type="text"
            className="cp-chord-text"
            placeholder="Em9, Cmaj7, F#m7b5…"
            value={text}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") fromText();
              if (e.key === "Escape") (e.target as HTMLInputElement).blur();
            }}
            aria-label="Chord symbol"
          />
          <button className="primary" onClick={fromText}>Stamp</button>
        </div>
        <p className="cp-hint">{msg || "Stamps at the playhead, then moves the playhead along. Press C anywhere to jump here."}</p>
      </section>

      <section className="cp-degrees">
        <h4>
          In {KEY_NAMES[p.key]} {p.scale === "Chromatic" ? "(pick a scale in the toolbar)" : p.scale.toLowerCase()}
          <label className="cp-check"><input type="checkbox" checked={sevenths} onChange={(e) => setSevenths(e.target.checked)} /> 7ths</label>
        </h4>
        {degrees.length ? (
          <div className="cp-chips">
            {degrees.map((d) => (
              <button key={d.roman} onClick={() => stamp(d.chord)} title={`Stamp ${d.chord.name}`}>
                <span className="cp-roman">{d.roman}</span>
                <span>{d.chord.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="cp-hint">{hasScale(p) ? "Diatonic chords need a 7-note scale (major, minor, a mode)." : "Choose a key and scale in the toolbar to get its chords here."}</p>
        )}
      </section>

      <section>
        <h4>How it&apos;s written</h4>
        <div className="cp-row">
          <label className="cp-field"><span>Style</span>
            <select value={style} onChange={(e) => setStyle(e.target.value as A.ChordStyle)}>
              {A.CHORD_STYLES.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
          <label className="cp-field"><span>Length</span>
            <select value={length} onChange={(e) => setLength(e.target.value)}>
              {LENGTHS.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
          <label className="cp-field"><span>Rate</span>
            <select value={rate} onChange={(e) => setRate(Number(e.target.value))} title="Step size for arpeggios, octave bounce and scale runs">
              {RATES.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="cp-row">
          {num("Octave", octave, setOctave, -2, 2)}
          {num("Inversion", inversion, setInversion, 0, 3)}
          <label className="cp-check"><input type="checkbox" checked={advance} onChange={(e) => setAdvance(e.target.checked)} /> move playhead after</label>
        </div>
      </section>
    </div>
  );
}
