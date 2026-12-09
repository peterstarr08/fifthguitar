"use client";

import RigPresetBar from "./RigPresetBar";
import { useRef, useState, type RefObject } from "react";
import EqPanel from "./EqPanel";
import type { Engine } from "./engine";
import { CHAIN_PRESETS, FX_CATS, FX_DEFS, FX_ORDER, chainOf, type ParamDef } from "./fxchain";
import FxPresetBar from "./FxPresetBar";
import Icon from "./Icon";
import { PRESETS, SOUND_KITS, usesSamples } from "./instruments";
import Knob from "./Knob";
import type { FxDevice, FxType, Track, TrackKind } from "./model";
import { ATTACK_DEFAULTS } from "./sampler";
import type { Store } from "./store";
import SynthEditor, { PresetBrowser } from "./SynthEditor";
import { PATCHES } from "./synth";
import { kindIcon } from "./track";
import "./rig.css";

/** Which block of the rig is open below the flow row: the source, the output, or a device (by id). */
export type RigSel = "source" | "output" | number;

const pctText = (v: number) => `${Math.round(v * 100)}%`;
/** How plucked notes start (Track.attack, applied by the sampler): part of the source, it shapes how the sample is played. */
const ATTACK_PARAMS: (ParamDef & { key: "level" | "fade" | "bloom" | "legato" | "auto" | "human" })[] = [
  { key: "level", label: "Pick", min: 0, max: 1, step: 0.01, def: ATTACK_DEFAULTS.level, fmt: pctText },
  { key: "fade", label: "Fade-in", min: 0, max: 30, step: 0.5, def: ATTACK_DEFAULTS.fade, fmt: (v) => `${v} ms` },
  { key: "bloom", label: "Bloom", min: 0, max: 1, step: 0.01, def: ATTACK_DEFAULTS.bloom, fmt: pctText },
  { key: "legato", label: "Legato", min: 0, max: 1, step: 0.01, def: ATTACK_DEFAULTS.legato, fmt: pctText },
  { key: "auto", label: "Speed", min: 0, max: 1, step: 0.01, def: ATTACK_DEFAULTS.auto, fmt: pctText },
  { key: "human", label: "Human", min: 0, max: 1, step: 0.01, def: ATTACK_DEFAULTS.human, fmt: pctText },
];
const DB_MIN = -40;
const panText = (v: number) => (Math.abs(v) < 0.03 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`);
const isPatch = (t: Track) => !!PATCHES[t.preset] && (t.kind === "synth" || t.kind === "bass");
const kindLabel = (k: TrackKind) => (k === "synth" ? "Synth / keys" : k[0].toUpperCase() + k.slice(1));

/** The one value a device tile shows under its name. */
const MAIN: Partial<Record<FxType, string>> = { comp: "ratio", amp: "drive", cab: "cab", drive: "drive", filter: "freq", chorus: "mix", phaser: "rate", autofilter: "rate", delay: "time", reverb: "decay", widen: "width", duck: "depth" };
function devText(d: FxDevice, t: Track) {
  if (!d.on) return "bypassed";
  if (d.type === "eq") {
    const n = (t.eq ?? []).filter((b) => b.on).length;
    return n ? `${n} band${n > 1 ? "s" : ""}` : "flat";
  }
  const pd = FX_DEFS[d.type].params.find((x) => x.key === MAIN[d.type]);
  if (!pd) return "";
  const v = d.p[pd.key] ?? pd.def;
  return pd.options ? pd.options[Math.round(v)] : `${pd.label} ${pd.fmt ? pd.fmt(v) : v}`;
}

/** What the source tile says under its name. */
function sourceText(t: Track) {
  if (t.kind === "none") return t.clips?.length ? "audio clips" : "no instrument";
  return t.preset;
}

/** A stepped choice: segmented buttons when short, a select otherwise. */
function Choice({ def, value, onChange }: { def: ParamDef; value: number; onChange: (v: number) => void }) {
  const opts = def.options ?? [];
  const cur = Math.round(value);
  if (opts.length <= 4 && opts.every((o) => o.length <= 10)) {
    return (
      <div className="cp-rig-choice" role="radiogroup" aria-label={def.label}>
        <span>{def.label}</span>
        <div>
          {opts.map((o, i) => (
            <button key={o} role="radio" aria-checked={i === cur} className={i === cur ? "on" : ""} onClick={() => onChange(i)}>
              {o}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <label className="cp-rig-choice">
      <span>{def.label}</span>
      <select value={cur} onChange={(e) => { onChange(Number(e.target.value)); e.target.blur(); }}>
        {opts.map((o, i) => <option key={o} value={i}>{o}</option>)}
      </select>
    </label>
  );
}

/** One parameter of a device: a dial, or a choice for stepped options. */
function Param({ def, value, onChange }: { def: ParamDef; value: number; onChange: (v: number) => void }) {
  if (def.options) return <Choice def={def} value={value} onChange={onChange} />;
  return <Knob big label={def.label} value={value} min={def.min} max={def.max} step={def.step} log={def.log} def={def.def} fmt={def.fmt} onChange={onChange} />;
}

function DeviceEditor({ store, engineRef, t, d, index, count }: { store: Store; engineRef: RefObject<Engine | null>; t: Track; d: FxDevice; index: number; count: number }) {
  const def = FX_DEFS[d.type];
  const set = (key: string, v: number) => store.patchDevice(t.id, d.id, { p: { [key]: v } });
  // the Amp's many dials come in labelled groups; other devices are one row
  const groups: [string, ParamDef[]][] = [];
  for (const pd of def.params) {
    const g = pd.group ?? "";
    const last = groups[groups.length - 1];
    if (last && last[0] === g) last[1].push(pd);
    else groups.push([g, [pd]]);
  }
  return (
    <div className={`cp-rig-dev cat-${def.cat}${d.on ? "" : " off"}`}>
      <header className="cp-rig-head">
        <button className={`cp-rig-power${d.on ? " on" : ""}`} aria-pressed={d.on} onClick={() => store.patchDevice(t.id, d.id, { on: !d.on })} title={d.on ? "On: click to bypass" : "Bypassed: click to turn on"}>
          {d.on ? "On" : "Off"}
        </button>
        <strong>{def.label}</strong>
        <span className="cp-dim">{def.blurb}</span>
        <span className="cp-spacer" />
        {d.type !== "eq" && <FxPresetBar device={d} onLoad={(p) => store.patchDevice(t.id, d.id, { p })} onNotice={(m) => store.toast(m)} />}
        <button className="cp-mini" disabled={index === 0} onClick={() => store.moveDevice(t.id, d.id, -1)} aria-label={`Move ${def.label} earlier`} title="Earlier in the chain">◀</button>
        <button className="cp-mini" disabled={index === count - 1} onClick={() => store.moveDevice(t.id, d.id, 1)} aria-label={`Move ${def.label} later`} title="Later in the chain">▶</button>
        <button className="cp-mini cp-del" onClick={() => store.removeDevice(t.id, d.id)} aria-label={`Remove ${def.label}`} title="Remove from the rig"><Icon name="close" size={12} /></button>
      </header>
      {d.type === "eq" ? (
        <div className="cp-rig-eq">
          <EqPanel store={store} engineRef={engineRef} />
        </div>
      ) : (
        <div className="cp-rig-groups">
          {groups.map(([g, list]) => (
            <section key={g || "main"} className="cp-rig-group">
              {g && <h5>{g}</h5>}
              <div className="cp-rig-dials">
                {list.map((pd) => <Param key={pd.key} def={pd} value={d.p[pd.key] ?? pd.def} onChange={(v) => set(pd.key, v)} />)}
              </div>
            </section>
          ))}
          {d.type === "duck" && <p className="cp-hint">Listens to the kicks (note 36) of every drum track. Place it anywhere: before a reverb the tail keeps ringing, after it the tail pumps too.</p>}
        </div>
      )}
    </div>
  );
}

function SourceEditor({ store, engineRef, t, onOpenDrums }: { store: Store; engineRef: RefObject<Engine | null>; t: Track; onOpenDrums: () => void }) {
  const sampled = usesSamples(t.kind, t.preset);
  const pluck = sampled && (t.kind === "guitar" || t.kind === "bass");
  const attack = t.attack ?? ATTACK_DEFAULTS;
  const audition = () => {
    const root = t.kind === "bass" ? 36 : t.kind === "drums" ? 36 : 57;
    const notes = t.kind === "drums" ? [36, 38, 42] : [0, 4, 7, 12].map((o) => root + o);
    notes.forEach((n) => engineRef.current?.preview(t.id, n, 100));
  };
  return (
    <div className="cp-rig-dev cp-rig-src">
      <header className="cp-rig-head">
        <Icon name={kindIcon(t)} size={16} />
        <strong>Source</strong>
        <span className="cp-dim">makes the sound, dry: everything after it is in the chain</span>
        <span className="cp-spacer" />
        {t.kind !== "none" && <button onClick={audition} title="Play a chord (or a few drum hits) through the whole rig">Audition</button>}
      </header>
      <div className="cp-rig-srcbar">
        <label>
          Instrument
          <select
            value={t.kind === "none" ? "none" : `${t.kind}|${t.preset}`}
            aria-label="Track instrument"
            onChange={(e) => {
              const [kind, preset] = e.target.value.split("|");
              store.setInstrument(t.id, kind as TrackKind, preset ?? "");
              e.target.blur();
            }}
          >
            <option value="none">None (audio clips only)</option>
            {(["synth", "guitar", "bass", "drums"] as const).map((k) => (
              <optgroup key={k} label={kindLabel(k)}>
                {PRESETS[k].map((n) => <option key={n} value={`${k}|${n}`}>{n}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        {isPatch(t) && <PresetBrowser store={store} />}
        {sampled && (
          <label title="Which General MIDI soundfont the samples come from (first use downloads ~2 MB)">
            Samples
            <select value={t.kit ?? SOUND_KITS[0].id} onChange={(e) => { store.setTrack(t.id, { kit: e.target.value }); e.target.blur(); }}>
              {SOUND_KITS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </label>
        )}
      </div>
      {t.kind === "none" && (
        <p className="cp-hint">No instrument: MIDI on this track is silent. Audio clips always play, through the same chain as an instrument would.</p>
      )}
      {t.kind === "drums" && (
        <p className="cp-hint">
          Drum kit. Pads, tuning, decay and your own samples are edited per drum: <button onClick={onOpenDrums}>Drum pads &amp; sounds</button>
        </p>
      )}
      {sampled && !pluck && <p className="cp-hint">Sampled instrument: pick another soundfont above. Shape it with the devices after it.</p>}
      {pluck && (
        <section className={`cp-rig-group cp-rig-atk${attack.on ? "" : " off"}`}>
          <h5>
            <button className={`cp-rig-power${attack.on ? " on" : ""}`} aria-pressed={attack.on} onClick={() => store.setAttack(t.id, { on: !attack.on })} title={attack.on ? "On: click for the raw sample attack" : "Off: click to soften the attack"}>
              {attack.on ? "On" : "Off"}
            </button>
            <span title="How each note of the sampled guitar / bass starts. Pick = how loud the pick spike is, Fade-in smooths it, Bloom starts each note darker, Legato = hammer-ons and slurs from a tab lose their pick, Speed = fast notes are picked softer, Human = random variation.">Pick attack</span>
            <button className="cp-mini" onClick={() => store.setAttack(t.id, null)} title="Back to the default attack">Reset</button>
          </h5>
          <div className="cp-rig-dials">
            {ATTACK_PARAMS.map((pd) => (
              <Knob big key={pd.key} label={pd.label} value={attack[pd.key]} min={pd.min} max={pd.max} step={pd.step} def={pd.def} fmt={pd.fmt} onChange={(v) => store.setAttack(t.id, { [pd.key]: v })} />
            ))}
          </div>
        </section>
      )}
      {isPatch(t) && <SynthEditor store={store} />}
    </div>
  );
}

function OutputEditor({ store, t }: { store: Store; t: Track }) {
  return (
    <div className="cp-rig-dev cp-rig-out">
      <header className="cp-rig-head">
        <strong>Output</strong>
        <span className="cp-dim">the track&apos;s channel: level and pan into the master (same as its mixer strip)</span>
      </header>
      <div className="cp-rig-dials">
        <Knob big label="Volume" value={t.vol} min={DB_MIN} max={6} step={0.5} def={-6} fmt={(v) => (v <= DB_MIN ? "-inf" : `${v > 0 ? "+" : ""}${v} dB`)} onChange={(v) => store.setTrack(t.id, { vol: v }, "mixer")} />
        <Knob big label="Pan" value={t.pan} min={-1} max={1} step={0.05} def={0} fmt={panText} onChange={(v) => store.setTrack(t.id, { pan: v }, "mixer")} />
        <div className="cp-rig-ms">
          <button className={`cp-mini${t.mute ? " on" : ""}`} aria-pressed={t.mute} onClick={() => store.setTrack(t.id, { mute: !t.mute }, "mixer")}>Mute</button>
          <button className={`cp-mini solo${t.solo ? " on" : ""}`} aria-pressed={t.solo} onClick={() => store.setTrack(t.id, { solo: !t.solo }, "mixer")}>Solo</button>
        </div>
      </div>
    </div>
  );
}

/**
 * The track's rig (Axe-FX / BIAS style): Source -> devices in order -> Output, as a row of blocks. Tap a block to edit it below with
 * dials, tap its light to bypass it, drag it to change where it sits in the chain, + adds a device after the selected block.
 */
export default function RigPanel({ store, engineRef, sel, onSel, onOpenDrums }: { store: Store; engineRef: RefObject<Engine | null>; sel: RigSel; onSel: (s: RigSel) => void; onOpenDrums: () => void }) {
  const t = store.track;
  const chain = chainOf(t);
  const cur: RigSel = typeof sel === "number" && !chain.some((d) => d.id === sel) ? "source" : sel;
  const selIdx = typeof cur === "number" ? chain.findIndex((d) => d.id === cur) : cur === "output" ? chain.length - 1 : -1;
  const [adding, setAdding] = useState(false);
  const [dropX, setDropX] = useState<number | null>(null); // where the drop line is drawn while dragging a block
  const row = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; pid: number } | null>(null);

  /** The insertion slot (0..chain.length) under clientX, from the device tiles' midpoints. */
  const slotAt = (x: number) => {
    const tiles = Array.from(row.current?.querySelectorAll<HTMLElement>("[data-dev]") ?? []);
    let k = 0;
    for (const el of tiles) {
      const r = el.getBoundingClientRect();
      if (x > r.left + r.width / 2) k++;
    }
    return k;
  };
  /** Where the drop line goes for a slot: just left of the tile at that slot (or after the last one). */
  const slotX = (k: number) => {
    const tiles = Array.from(row.current?.querySelectorAll<HTMLElement>("[data-dev]") ?? []);
    const box = row.current?.getBoundingClientRect();
    if (!box || !tiles.length) return 0;
    const r = k < tiles.length ? tiles[k].getBoundingClientRect() : tiles[tiles.length - 1].getBoundingClientRect();
    return (k < tiles.length ? r.left - 7 : r.right + 5) - box.left + (row.current?.scrollLeft ?? 0);
  };

  const add = (type: FxType) => {
    setAdding(false);
    const id = store.addDevice(t.id, type, selIdx + 1);
    if (id !== undefined) onSel(id);
  };

  return (
    <div className="cp-rig">
      <RigPresetBar
        track={t}
        chain={chain}
        onLoad={(pr) => {
          store.applyRigPreset(t.id, pr);
          onSel("source");
        }}
        onNotice={(m) => store.toast(m, 2500)}
      />
      <div className="cp-rig-flow" ref={row}>
        <button className={`cp-rig-tile src${cur === "source" ? " sel" : ""}`} onClick={() => onSel("source")} title="The sound source (instrument / samples / audio clips)">
          <Icon name={kindIcon(t)} size={16} />
          <b>Source</b>
          <small>{sourceText(t)}</small>
        </button>
        {chain.map((d) => {
          const def = FX_DEFS[d.type];
          return (
            <div key={d.id} className="cp-rig-link">
              <span className="cp-rig-wire" aria-hidden="true" />
              <div
                data-dev={d.id}
                role="button"
                tabIndex={0}
                aria-pressed={cur === d.id}
                className={`cp-rig-tile cat-${def.cat}${d.on ? "" : " off"}${cur === d.id ? " sel" : ""}`}
                title={`${def.label}: ${def.blurb}. Drag to move it in the chain.`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSel(d.id);
                  }
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || (e.target as HTMLElement).closest(".cp-rig-led")) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { id: d.id, x: e.clientX, y: e.clientY, moved: false, pid: e.pointerId };
                }}
                onPointerMove={(e) => {
                  const g = drag.current;
                  if (!g || g.pid !== e.pointerId) return;
                  if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return;
                  g.moved = true;
                  setDropX(slotX(slotAt(e.clientX)));
                }}
                onPointerUp={(e) => {
                  const g = drag.current;
                  drag.current = null;
                  setDropX(null);
                  if (!g || g.pid !== e.pointerId) return;
                  if (!g.moved) return onSel(d.id);
                  store.moveDeviceTo(t.id, g.id, slotAt(e.clientX));
                }}
                onPointerCancel={() => {
                  drag.current = null;
                  setDropX(null);
                }}
              >
                <button
                  className={`cp-rig-led${d.on ? " on" : ""}`}
                  aria-label={`${def.label} ${d.on ? "on (click to bypass)" : "bypassed (click to turn on)"}`}
                  aria-pressed={d.on}
                  onClick={() => store.patchDevice(t.id, d.id, { on: !d.on })}
                />
                <b>{def.short}</b>
                <small>{devText(d, t)}</small>
              </div>
            </div>
          );
        })}
        <span className="cp-rig-wire" aria-hidden="true" />
        <div className="cp-rig-addwrap">
          <button className={`cp-rig-add${adding ? " on" : ""}`} onClick={() => setAdding(!adding)} aria-expanded={adding} title="Add a device after the selected block">
            <Icon name="plus" size={16} />
          </button>
        </div>
        <span className="cp-rig-wire" aria-hidden="true" />
        <button className={`cp-rig-tile out${cur === "output" ? " sel" : ""}`} onClick={() => onSel("output")} title="Level and pan into the master">
          <b>Output</b>
          <small>{t.vol <= DB_MIN ? "-inf" : `${t.vol > 0 ? "+" : ""}${t.vol} dB`} · {panText(t.pan)}</small>
        </button>
        {dropX !== null && <span className="cp-rig-drop" style={{ left: dropX }} aria-hidden="true" />}
      </div>

      {adding && (
        <div className="cp-rig-menu" role="menu" aria-label="Add a device">
          {FX_CATS.map((c) => {
            const types = FX_ORDER.filter((k) => FX_DEFS[k].cat === c.id && !(k === "eq" && chain.some((d) => d.type === "eq")));
            if (!types.length) return null;
            return (
              <div key={c.id} className={`cp-rig-menucat cat-${c.id}`}>
                <h5>{c.label}</h5>
                {types.map((k) => (
                  <button key={k} role="menuitem" onClick={() => add(k)} title={FX_DEFS[k].blurb}>
                    {FX_DEFS[k].label}
                  </button>
                ))}
              </div>
            );
          })}
          <div className="cp-rig-menucat">
            <h5>Start from</h5>
            {CHAIN_PRESETS.map((n) => (
              <button key={n} role="menuitem" onClick={() => { setAdding(false); store.loadFxPreset(t.id, n); onSel("source"); }} title="Replace the effects with this starting point (the EQ stays)">
                {n === "Empty" ? "Empty (EQ only)" : n}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="cp-rig-edit">
        {cur === "source" && <SourceEditor store={store} engineRef={engineRef} t={t} onOpenDrums={onOpenDrums} />}
        {cur === "output" && <OutputEditor store={store} t={t} />}
        {typeof cur === "number" && selIdx >= 0 && <DeviceEditor store={store} engineRef={engineRef} t={t} d={chain[selIdx]} index={selIdx} count={chain.length} />}
      </div>
    </div>
  );
}
