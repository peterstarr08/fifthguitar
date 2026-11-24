"use client";

import { useState, type RefObject } from "react";
import * as A from "./actions";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { DRUM_ICON, SOUND_ICON } from "./icons";
import NumField from "./NumField";
import { DRUM_CANON, DRUM_SOUNDS, PPQ, gridTicks, padsOf, type DrumSound, type DrumTweak } from "./model";
import { drumDefaults } from "./instruments";
import { isSampleKit } from "./drumsampler";
import { DRUM_KEY_LABEL } from "./keys";
import type { Store } from "./store";

const ROWS: [number, string][] = [
  [42, "Hat"],
  [46, "Open hat"],
  [38, "Snare"],
  [39, "Clap"],
  [36, "Kick"],
];
const CYMBAL = new Set<DrumSound>(["hat", "ohat", "crash"]);
const SLIDERS: { key: keyof DrumTweak; label: string; min: number; max: number; step: number; fmt: (v: number) => string; cymbal?: boolean }[] = [
  { key: "tune", label: "Tune", min: -12, max: 12, step: 0.5, fmt: (v) => `${v > 0 ? "+" : ""}${v} st` },
  { key: "decay", label: "Decay", min: 0.3, max: 3, step: 0.05, fmt: (v) => `x${v.toFixed(2)}` },
  { key: "level", label: "Level", min: -24, max: 6, step: 0.5, fmt: (v) => `${v > 0 ? "+" : ""}${v} dB` },
  { key: "layers", label: "Layers", min: 1, max: 4, step: 1, fmt: (v) => `${v}`, cymbal: true },
  { key: "spread", label: "Spread", min: 1.15, max: 2.6, step: 0.05, fmt: (v) => `x${v.toFixed(2)}`, cymbal: true },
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
  const [sel, setSel] = useState(42);
  const pads = padsOf(store.track);
  const pad = pads.find((p) => p.note === sel) ?? pads[0];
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
        <h4>Drum sounds</h4>
        <div className="cp-seg cp-seg-wrap" role="group" aria-label="Pad to edit">
          {pads.map((p) => (
            <button key={p.note} className={pad?.note === p.note ? "on" : ""} aria-pressed={pad?.note === p.note} aria-label={p.name} title={`${p.name} (note ${p.note}${DRUM_KEY_LABEL[p.note] ? `, key ${DRUM_KEY_LABEL[p.note]}` : ""})`} onClick={() => { setSel(p.note); engineRef.current?.preview(store.track.id, p.note); }}>
              <Icon name={SOUND_ICON[p.sound]} size={18} />
            </button>
          ))}
        </div>
        <div className="cp-fx-pars" style={{ marginTop: 8 }}>
          {pad && SLIDERS.filter((s) => !s.cymbal || CYMBAL.has(pad.sound)).map((s0) => {
            const s = s0.key === "decay" && isSampleKit(store.track.preset) ? { ...s0, max: 1 } : s0; // a recording can't be made longer
            const def = drumDefaults(store.track.preset, DRUM_CANON[pad.sound]);
            const val = store.track.drums?.[sel]?.[s.key] ?? def[s.key];
            return (
              <label key={s.key} className="cp-fx-par" title={`${s.label} (double-click to reset)`}>
                <span>{s.label}</span>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={val}
                  aria-label={s.label}
                  onChange={(e) => store.setDrumTweak(store.track.id, sel, { [s.key]: Number(e.target.value) })}
                  onPointerUp={() => engineRef.current?.preview(store.track.id, sel)}
                  onKeyUp={() => engineRef.current?.preview(store.track.id, sel)}
                  onDoubleClick={() => store.setDrumTweak(store.track.id, sel, { [s.key]: def[s.key] })}
                />
                <em>{s.fmt(val)}</em>
              </label>
            );
          })}
        </div>
        <div className="cp-row">
          <button onClick={() => engineRef.current?.preview(store.track.id, sel)}>Hear it</button>
          <button onClick={() => store.setDrumTweak(store.track.id, sel, null)}>Reset this drum</button>
        </div>
        {store.track.preset === "My Kit" && (
          <div className="cp-row">
            <label className="cp-field"><span>Sample</span>
              <input
                type="file"
                accept="audio/*"
                aria-label="Load a sample for this drum"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void store.setDrumSample(store.track.id, sel, f).then(() => engineRef.current?.preview(store.track.id, sel));
                }}
              />
            </label>
            <span className="cp-hint">{store.track.drumSamples?.[sel]?.name ?? "TR-808 sample"}</span>
            {store.track.drumSamples?.[sel] && <button onClick={() => void store.setDrumSample(store.track.id, sel, null)}>Use kit sample</button>}
          </div>
        )}
        <p className="cp-hint">{pad && CYMBAL.has(pad.sound) ? "Cymbals are stacks of metallic voices: Layers plays several together, Spread sets how far apart in frequency they sit (trap hats stack 3). " : ""}Tune is in semitones; changes apply from the next hit.{isSampleKit(store.track.preset) ? " Sampled kits: pick one in the track's sound menu; choose My Kit to load your own file onto any drum." : " The track's sound menu also has sampled drum machines (TR-808, LM-2...) and My Kit."}</p>
      </section>

      <section className="cp-pads-sec">
        <h4>Pads: which note plays which drum</h4>
        <p className="cp-hint">General MIDI percussion map (kick 36, snare 38, closed hat 42, open hat 46, crash 49 ...). Any MIDI item or file that uses these notes plays the matching drum. Toms are one sound at different tunes.</p>
        <div className="cp-pads">
          {pads.map((p) => (
            <div className="cp-pad" key={p.note}>
              <Icon name={SOUND_ICON[p.sound]} size={16} />
              <input type="text" value={p.name} aria-label={`Name of pad ${p.note}`} onChange={(e) => store.patchPad(store.track.id, p.note, { name: e.target.value })} />
              <NumField label={`Note of ${p.name}`} className="w48" value={p.note} min={0} max={127} step={1} onCommit={(v) => store.patchPad(store.track.id, p.note, { note: Math.round(v) })} />
              <select value={p.sound} aria-label={`Sound of ${p.name}`} onChange={(e) => { store.patchPad(store.track.id, p.note, { sound: e.target.value as DrumSound }); e.target.blur(); }}>
                {DRUM_SOUNDS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <NumField label={`Tune of ${p.name} in semitones`} className="w48" value={p.tune ?? 0} min={-24} max={24} step={0.5} onCommit={(v) => store.patchPad(store.track.id, p.note, { tune: v || undefined })} />
              <button className="cp-mini" onClick={() => engineRef.current?.preview(store.track.id, p.note)} aria-label={`Hear ${p.name}`} title="Hear it"><Icon name="play" size={12} /></button>
              <button className="cp-mini cp-del" onClick={() => store.removePad(store.track.id, p.note)} aria-label={`Remove pad ${p.name}`} title="Remove this pad (notes on it become silent)"><Icon name="close" size={12} /></button>
            </div>
          ))}
        </div>
        <div className="cp-row">
          <button onClick={() => store.addPad(store.track.id)}>Add pad</button>
          <button onClick={() => store.resetPads(store.track.id)} disabled={!store.track.pads}>Reset to General MIDI</button>
        </div>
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
