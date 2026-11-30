"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { Engine } from "./engine";
import Icon from "./Icon";
import { kindIcon } from "./track";
import { chainOf } from "./fxchain";
import { SOUND_KITS, usesSamples } from "./instruments";
import { MIX_DEFAULT } from "./model";
import type { Store } from "./store";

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

function Mini({ label, value, min, max, step, def, fmt, onChange }: { label: string; value: number; min: number; max: number; step: number; def?: number; fmt?: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="cp-mx-row" title={`${label} (double-click to reset)`}>
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => def !== undefined && onChange(def)} />
      <em>{fmt ? fmt(value) : value}</em>
    </label>
  );
}

const dbText = (v: number) => (v <= DB_MIN ? "-inf" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`);

/**
 * Mixer: a channel strip per track (level, pan, insert FX, sidechain duck, reverb / delay sends, mute / solo, meter) and a master
 * section with the two shared send effects. Meters are driven straight from the engine on rAF (DOM writes, no React state).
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
          const audio = t.kind === "none"; // no instrument: nothing built in to switch, nothing to duck
          const silent = anySolo ? !t.solo : t.mute;
          return (
            <div key={t.id} className={`cp-mx-strip${t.id === store.activeTrack ? " active" : ""}${silent ? " silent" : ""}`} style={{ ["--c" as string]: t.color }}>
              <button className="cp-mx-name" onClick={() => store.setActive(t.id)} title={t.name}>
                <Icon name={kindIcon(t)} size={14} />
                <span>{t.name}</span>
              </button>
              {(
                <div className="cp-mx-sel">
                  {!audio && t.kind !== "drums" && (
                    <button
                      className={`cp-space${t.dry ? "" : " on"}`}
                      aria-pressed={!t.dry}
                      onClick={() => store.setTrack(t.id, { dry: !t.dry }, "mixer")}
                      title="The sound's own built-in reverb / delay / chorus. Turn it off to hear the instrument dry and add space yourself with the Rev / Dly sends. (Tone shaping such as a guitar cabinet stays.)"
                    >
                      Built-in FX {t.dry ? "off" : "on"}
                    </button>
                  )}
                  {usesSamples(t.kind, t.preset) && (
                    <button
                      className="cp-fxbtn"
                      onClick={() => {
                        const i = SOUND_KITS.findIndex((k) => k.id === (t.kit ?? SOUND_KITS[0].id));
                        store.setTrack(t.id, { kit: SOUND_KITS[(i + 1) % SOUND_KITS.length].id });
                      }}
                      title="Which soundfont the samples come from. Click to cycle Musyng / Fluid / FatBoy (first use downloads ~2 MB)."
                    >
                      Samples: {SOUND_KITS.find((k) => k.id === (t.kit ?? SOUND_KITS[0].id))?.label}
                    </button>
                  )}
                  <button className="cp-fxbtn" onClick={() => onOpenFx(t.id)} title="Open this track's effect chain (what is applied, and in what order)">
                    FX chain{chainOf(t).filter((d) => d.type !== "eq").length ? ` (${chainOf(t).filter((d) => d.type !== "eq").length})` : ""}
                  </button>
                  {audio || t.kind === "drums" ? (
                    <div className="cp-mx-ghost" aria-hidden="true" />
                  ) : (
                    <select value={t.duck ?? 0} aria-label={`${t.name} sidechain duck`} title="Sidechain ('ducking'): this track's volume dips for a moment on every kick drum hit, then swells back, which makes the kick punch through and gives pop / EDM its pumping feel. Needs a Drums track with kicks. Light = subtle, Heavy = obvious pump." onChange={(e) => { store.setTrack(t.id, { duck: Number(e.target.value) }, "mixer"); e.target.blur(); }}>
                      <option value={0}>Sidechain: off</option>
                      <option value={0.35}>Sidechain: light</option>
                      <option value={0.6}>Sidechain: medium</option>
                      <option value={0.85}>Sidechain: heavy</option>
                    </select>
                  )}
                </div>
              )}
              <div className="cp-mx-sends">
                <Mini label="Rev" value={t.sendR ?? 0} min={0} max={1} step={0.01} def={0} fmt={(v) => `${Math.round(v * 100)}`} onChange={(v) => store.setTrack(t.id, { sendR: v }, "mixer")} />
                <Mini label="Dly" value={t.sendD ?? 0} min={0} max={1} step={0.01} def={0} fmt={(v) => `${Math.round(v * 100)}`} onChange={(v) => store.setTrack(t.id, { sendD: v }, "mixer")} />
                <Mini label="Pan" value={t.pan} min={-1} max={1} step={0.05} def={0} fmt={(v) => (Math.abs(v) < 0.03 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)} onChange={(v) => store.setTrack(t.id, { pan: v }, "mixer")} />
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

      <div className="cp-mx-buses">
        <div className="cp-mx-bus">
          <h4>Reverb bus</h4>
          <Mini label="Size" value={mix.revSize} min={0.4} max={10} step={0.1} def={MIX_DEFAULT.revSize} fmt={(v) => `${v.toFixed(1)}s`} onChange={(v) => store.setMix({ revSize: v })} />
          <Mini label="Return" value={mix.revWet} min={0} max={1.5} step={0.01} def={1} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => store.setMix({ revWet: v })} />
        </div>
        <div className="cp-mx-bus">
          <h4>Delay bus</h4>
          <Mini label="Time" value={mix.delayTime} min={0.05} max={1} step={0.01} def={MIX_DEFAULT.delayTime} fmt={(v) => `${Math.round(v * 1000)}ms`} onChange={(v) => store.setMix({ delayTime: v })} />
          <Mini label="Feedbk" value={mix.delayFeedback} min={0} max={0.9} step={0.01} def={MIX_DEFAULT.delayFeedback} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => store.setMix({ delayFeedback: v })} />
          <Mini label="Return" value={mix.delayWet} min={0} max={1.5} step={0.01} def={1} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => store.setMix({ delayWet: v })} />
        </div>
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
