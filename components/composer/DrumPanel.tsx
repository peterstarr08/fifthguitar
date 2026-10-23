"use client";

import { useState, type RefObject } from "react";
import * as A from "./actions";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { DRUM_ICON } from "./icons";
import { PPQ, gridTicks } from "./model";
import type { Store } from "./store";

const ROWS: [number, string][] = [
  [42, "Hat"],
  [46, "Open hat"],
  [38, "Snare"],
  [39, "Clap"],
  [36, "Kick"],
];
const ROLL_LENGTHS: [number, string][] = [
  [0.5, "1/8 note"],
  [1, "1 beat"],
  [2, "2 beats"],
];
const ROLL_RATES: [number, string][] = [
  [120, "1/16"],
  [80, "1/16 triplet"],
  [60, "1/32"],
  [40, "1/32 triplet"],
];

/** Drum helpers: drop in a one-bar groove (repeated), or write a velocity-shaped hat roll at the playhead. */
export default function DrumPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const [bars, setBars] = useState(1);
  const [row, setRow] = useState(42);
  const [len, setLen] = useState(1);
  const [rate, setRate] = useState(60);
  const [shape, setShape] = useState<A.RollShape>("up");
  const [msg, setMsg] = useState("");
  const p = store.project;

  const at = () => {
    const g = gridTicks(p, store.gridDiv);
    const raw = engineRef.current?.tick() ?? 0;
    return store.snap ? Math.round(raw / g) * g : Math.round(raw);
  };

  return (
    <div className="cp-chords">
      <section>
        <h4>Grooves</h4>
        <div className="cp-chips">
          {Object.keys(A.DRUM_PATTERNS).map((name) => (
            <button
              key={name}
              onClick={() => {
                const t = at();
                A.stampPattern(store, name, t, bars);
                setMsg(`${name}: ${bars} bar${bars > 1 ? "s" : ""} from bar ${Math.floor(t / ((PPQ * 4 * p.beatsPerBar) / p.beatUnit)) + 1}`);
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="cp-row">
          <label className="cp-field"><span>Fill</span>
            <select value={bars} onChange={(e) => setBars(Number(e.target.value))}>
              {[1, 2, 4, 8].map((n) => (
                <option key={n} value={n}>{n} bar{n > 1 ? "s" : ""}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="cp-hint">{msg || "Fills from the bar at the playhead and replaces the drums there. Edit the hits afterwards like any notes."}</p>
      </section>

      <section>
        <h4>Roll</h4>
        <div className="cp-row">
          <div className="cp-field"><span>Sound</span>
            <div className="cp-seg" role="group" aria-label="Roll sound">
              {ROWS.map(([v, l]) => (
                <button key={v} className={row === v ? "on" : ""} aria-pressed={row === v} aria-label={l} title={l} onClick={() => setRow(v)}>
                  <Icon name={DRUM_ICON[v]} size={18} />
                </button>
              ))}
            </div>
          </div>
          <label className="cp-field"><span>Length</span>
            <select value={len} onChange={(e) => setLen(Number(e.target.value))}>
              {ROLL_LENGTHS.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="cp-row">
          <label className="cp-field"><span>Rate</span>
            <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {ROLL_RATES.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
          <label className="cp-field"><span>Velocity</span>
            <select value={shape} onChange={(e) => setShape(e.target.value as A.RollShape)}>
              {A.ROLL_SHAPES.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            onClick={() => {
              A.stampRoll(store, { at: at(), len: len * ((PPQ * 4) / p.beatUnit), rate, shape, pitch: row });
              setMsg("Roll written at the playhead");
            }}
          >
            Stamp roll
          </button>
        </div>
      </section>
    </div>
  );
}
