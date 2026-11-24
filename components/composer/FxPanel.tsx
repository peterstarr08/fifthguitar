"use client";

import { FX_DEFS, FX_ORDER, chainOf, type ParamDef } from "./fxchain";
import { FX_PRESETS, PRESETS } from "./instruments";
import { PATCHES } from "./synth";
import type { FxType, TrackKind } from "./model";
import Icon from "./Icon";
import type { Store } from "./store";

const toPos = (d: ParamDef, v: number) => (d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min));
const fromPos = (d: ParamDef, x: number) => {
  const raw = d.log ? d.min * Math.pow(d.max / d.min, x) : d.min + x * (d.max - d.min);
  return Math.round(raw / d.step) * d.step;
};

function Slider({ def, value, onChange }: { def: ParamDef; value: number; onChange: (v: number) => void }) {
  const text = def.options ? def.options[Math.round(value)] : def.fmt ? def.fmt(value) : String(value);
  return (
    <label className="cp-fx-par" title={`${def.label} (double-click to reset)`}>
      <span>{def.label}</span>
      <input
        type="range"
        min={0}
        max={1000}
        step={def.options ? 1000 / (def.options.length - 1) : 1}
        value={Math.round(toPos(def, value) * 1000)}
        aria-label={def.label}
        onChange={(e) => onChange(Math.max(def.min, Math.min(def.max, fromPos(def, Number(e.target.value) / 1000))))}
        onDoubleClick={() => onChange(def.def)}
      />
      <em>{text}</em>
    </label>
  );
}

/**
 * The track's effect chain, left to right in the order the sound passes through it (Ableton-style devices): bypass, reorder,
 * remove, and edit each one's parameters. The EQ is a device like any other, so it can sit before or after the rest.
 */
export default function FxPanel({ store, onEditEq, onEditSound }: { store: Store; onEditEq: () => void; onEditSound: () => void }) {
  const t = store.track;
  const chain = chainOf(t);
  const editable = t.kind === "synth" || (t.kind === "bass" && !!PATCHES[t.preset]);
  return (
    <div className="cp-fx">
      <div className="cp-fx-bar">
        <label>
          Add
          <select
            value=""
            aria-label="Add an effect"
            onChange={(e) => {
              if (e.target.value) store.addDevice(t.id, e.target.value as FxType);
              e.target.blur();
            }}
          >
            <option value="" disabled>Effect…</option>
            {FX_ORDER.map((k) => <option key={k} value={k}>{FX_DEFS[k].label}</option>)}
          </select>
        </label>
        <label>
          Start from
          <select
            value=""
            aria-label="Load a chain preset"
            onChange={(e) => {
              if (e.target.value) store.loadFxPreset(t.id, e.target.value);
              e.target.blur();
            }}
          >
            <option value="" disabled>Preset…</option>
            {FX_PRESETS.map((n) => <option key={n} value={n}>{n === "None" ? "Empty (EQ only)" : n}</option>)}
          </select>
        </label>
        <span className="cp-hint">Signal flows left to right. Use ◀ ▶ to change what is applied first.</span>
      </div>
      <div className="cp-fx-row">
        <section className="cp-fx-dev cp-fx-inst">
          <header>
            <strong title="The instrument plays this track's MIDI. With none, MIDI on the track is silent; audio clips always play.">Instrument</strong>
          </header>
          <div className="cp-fx-pars">
            <select
              value={t.kind === "none" ? "none" : `${t.kind}|${t.preset}`}
              aria-label="Track instrument"
              onChange={(e) => {
                const [kind, preset] = e.target.value.split("|");
                store.setInstrument(t.id, kind as TrackKind, preset ?? "");
                e.target.blur();
              }}
            >
              <option value="none">None (audio / empty)</option>
              {(["synth", "guitar", "bass", "drums"] as const).map((k) => (
                <optgroup key={k} label={k === "synth" ? "Synth / keys" : k[0].toUpperCase() + k.slice(1)}>
                  {PRESETS[k].map((n) => (
                    <option key={n} value={`${k}|${n}`}>{n}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            {editable && <button onClick={onEditSound}>Edit sound</button>}
            {t.kind === "none" && <span className="cp-hint">MIDI here is silent until you pick one.</span>}
          </div>
        </section>
        {chain.map((d, i) => {
          const def = FX_DEFS[d.type];
          return (
            <div key={d.id} className="cp-fx-flow">
              <span className="cp-fx-arrow" aria-hidden="true">›</span>
              <section className={`cp-fx-dev${d.on ? "" : " off"}`}>
                <header>
                  <button className={`cp-mini${d.on ? " on-fx" : ""}`} aria-pressed={d.on} onClick={() => store.patchDevice(t.id, d.id, { on: !d.on })} title={d.on ? "On: click to bypass" : "Bypassed: click to turn on"}>
                    {d.on ? "On" : "Off"}
                  </button>
                  <strong title={def.blurb}>{def.label}</strong>
                  <span className="cp-spacer" />
                  <button className="cp-mini" disabled={i === 0} onClick={() => store.moveDevice(t.id, d.id, -1)} aria-label={`Move ${def.label} earlier`} title="Apply earlier">◀</button>
                  <button className="cp-mini" disabled={i === chain.length - 1} onClick={() => store.moveDevice(t.id, d.id, 1)} aria-label={`Move ${def.label} later`} title="Apply later">▶</button>
                  <button className="cp-mini cp-del" onClick={() => store.removeDevice(t.id, d.id)} aria-label={`Remove ${def.label}`} title="Remove from the chain"><Icon name="close" size={12} /></button>
                </header>
                {d.type === "eq" ? (
                  <div className="cp-fx-eq">
                    <span className="cp-hint">{def.blurb}</span>
                    <button onClick={onEditEq}>Open EQ</button>
                  </div>
                ) : (
                  <div className="cp-fx-pars">
                    {def.params.map((pd) => (
                      <Slider key={pd.key} def={pd} value={d.p[pd.key] ?? pd.def} onChange={(v) => store.patchDevice(t.id, d.id, { p: { [pd.key]: v } })} />
                    ))}
                  </div>
                )}
              </section>
            </div>
          );
        })}
        <span className="cp-fx-arrow" aria-hidden="true">›</span>
        <div className="cp-fx-end">fader<small>then sends</small></div>
      </div>
    </div>
  );
}
