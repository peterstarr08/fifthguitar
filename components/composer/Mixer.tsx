"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { kindIcon } from "./track";
import { FX_DEFS, chainOf } from "./fxchain";
import Knob from "./Knob";
import { MIX_DEFAULT, type Track } from "./model";
import type { Store } from "./store";

const panText = (v: number) => (Math.abs(v) < 0.03 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`);
/** The rig at a glance: the active effects in order (the EQ, which every track has, is left out). */
const rigSummary = (t: Track) => {
  const on = chainOf(t).filter((d) => d.on && d.type !== "eq");
  return on.length ? on.map((d) => FX_DEFS[d.type].short).join(" › ") : "dry";
};

const DB_MIN = -40;
const DB_MAX = 6;
const meterPct = (db: number) => Math.max(0, Math.min(1, (db - -60) / 66)); // -60..+6 dB

/** Vertical fader (dB). Double-click resets. */
function Fader({ value, label, def, onChange }: { value: number; label: string; def: number; onChange: (v: number) => void }) {
  return (
    <input
      className="cp-fader"
      type="range"
      min={DB_MIN}
      max={DB_MAX}
      step={0.5}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))}
      onDoubleClick={() => onChange(def)}
    />
  );
}

const dbText = (v: number) => (v <= DB_MIN ? "-inf" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`);

/**
 * Mixer: a channel strip per track (its rig at a glance, pan, level, mute / solo, meter) and the master. All processing is in each
 * track's rig; the mixer only balances them. Meters are driven straight from the engine on rAF (DOM writes, no React state).
 */
export default function Mixer({ store, engineRef, onOpenFx }: { store: Store; engineRef: RefObject<Engine | null>; onOpenFx: (trackId: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const p = store.project;
  const mix = { ...MIX_DEFAULT, ...p.mix };

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const eng = engineRef.current;
      const el = root.current;
      if (!eng || !el) return;
      el.querySelectorAll<HTMLElement>(".cp-meter-fill").forEach((f) => {
        const id = f.dataset.t;
        const db = id === "master" ? eng.masterLevel() : eng.level(Number(id));
        f.style.transform = `scaleY(${meterPct(db)})`;
        f.dataset.hot = db > -1 ? "1" : "0";
      });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engineRef]);

  const anySolo = p.tracks.some((t) => t.solo);

  return (
    <div className="cp-mixer" ref={root}>
      <div className="cp-mx-strips">
        {p.tracks.map((t) => {
          const silent = anySolo ? !t.solo : t.mute;
          return (
            <div key={t.id} className={`cp-mx-strip${t.id === store.activeTrack ? " active" : ""}${silent ? " silent" : ""}`} style={{ ["--c" as string]: t.color }}>
              <button className="cp-mx-name" onClick={() => store.setActive(t.id)} title={t.name}>
                <Icon name={kindIcon(t)} size={14} />
                <span>{t.name}</span>
              </button>
              <button className="cp-mx-rig" onClick={() => onOpenFx(t.id)} title="Open this track's rig: the sound source and every effect after it, in order">
                <b>Rig</b>
                <span>{rigSummary(t)}</span>
              </button>
              <div className="cp-mx-pan">
                <Knob label="Pan" value={t.pan} min={-1} max={1} step={0.05} def={0} fmt={panText} onChange={(v) => store.setTrack(t.id, { pan: v }, "mixer")} />
              </div>
              <div className="cp-mx-fader">
                <Fader value={t.vol} label={`${t.name} level`} def={-6} onChange={(v) => store.setTrack(t.id, { vol: v }, "mixer")} />
                <div className="cp-meter"><div className="cp-meter-fill" data-t={t.id} /></div>
              </div>
              <div className="cp-mx-db">{dbText(t.vol)} dB</div>
              <div className="cp-mx-ms">
                <button className={`cp-mini${t.mute ? " on" : ""}`} aria-pressed={t.mute} onClick={() => store.setTrack(t.id, { mute: !t.mute }, "mixer")} title="Mute">M</button>
                <button className={`cp-mini solo${t.solo ? " on" : ""}`} aria-pressed={t.solo} onClick={() => store.setTrack(t.id, { solo: !t.solo }, "mixer")} title="Solo">S</button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="cp-mx-strip cp-mx-master">
        <div className="cp-mx-name static"><span>Master</span></div>
        <div className="cp-mx-fader">
          <Fader value={mix.master} label="Master level" def={0} onChange={(v) => store.setMix({ master: v })} />
          <div className="cp-meter"><div className="cp-meter-fill" data-t="master" /></div>
        </div>
        <div className="cp-mx-db">{dbText(mix.master)} dB</div>
      </div>
    </div>
  );
}
