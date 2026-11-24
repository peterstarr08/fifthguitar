"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Engine } from "./engine";
import { PRESETS } from "./instruments";
import type { Store } from "./store";
import { PATCHES, PATCH_GROUPS, clonePatch, type Env, type Layer, type Patch, type Wave } from "./synth";

const WAVES: Wave[] = ["sawtooth", "square", "triangle", "sine"];
const WAVE_PATH: Record<Wave, string> = {
  sawtooth: "M2 14 L14 14 L14 4 L14 14 L26 4 L26 14",
  square: "M2 14 V4 H10 V14 H18 V4 H26 V14",
  triangle: "M2 14 L8 4 L14 14 L20 4 L26 14",
  sine: "M2 9 C6 0 10 0 14 9 S22 18 26 9",
};
const WAVE_NAME: Record<Wave, string> = { sawtooth: "Saw", square: "Square", triangle: "Triangle", sine: "Sine" };

// ---- rotary knob ------------------------------------------------------------------------------

interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  def: number;
  log?: boolean;
  step?: number;
  fmt?: (v: number) => string;
  onChange: (v: number) => void;
}

const ARC0 = -135;
const ARC1 = 135;
const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
};
const arc = (cx: number, cy: number, r: number, d0: number, d1: number) => {
  const [x0, y0] = polar(cx, cy, r, d0);
  const [x1, y1] = polar(cx, cy, r, d1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

/** Rotary knob: drag up / down (Shift = fine), wheel, arrow keys, double-click resets to the factory value. */
function Knob({ label, value, min, max, def, log, step, fmt, onChange }: KnobProps) {
  const toPos = (v: number) => Math.max(0, Math.min(1, log ? Math.log(Math.max(v, min) / min) / Math.log(max / min) : (v - min) / (max - min)));
  const fromPos = (p: number) => {
    const v = log ? min * Math.pow(max / min, p) : min + p * (max - min);
    return step ? Math.round(v / step) * step : v;
  };
  const drag = useRef<{ y: number; pos: number } | null>(null);
  const pos = toPos(value);
  const ang = ARC0 + pos * (ARC1 - ARC0);
  const [ix, iy] = polar(20, 20, 11, ang);
  const [ox, oy] = polar(20, 20, 15, ang);
  const text = fmt ? fmt(value) : Math.abs(value) >= 100 ? String(Math.round(value)) : String(Math.round(value * 100) / 100);
  return (
    <div
      className="cp-dial"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      title={`${label}: drag, wheel or arrow keys · double-click resets`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, pos };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dy = d.y - e.clientY;
        onChange(fromPos(Math.max(0, Math.min(1, d.pos + dy / (e.shiftKey ? 600 : 150)))));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => onChange(def)}
      onWheel={(e) => {
        e.preventDefault();
        onChange(fromPos(Math.max(0, Math.min(1, pos - Math.sign(e.deltaY) * (e.shiftKey ? 0.01 : 0.04)))));
      }}
      onKeyDown={(e) => {
        const k = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
        if (!k) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(fromPos(Math.max(0, Math.min(1, pos + k * (e.shiftKey ? 0.1 : 0.02)))));
      }}
    >
      <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
        <path d={arc(20, 20, 15, ARC0, ARC1)} className="cp-dial-track" />
        {pos > 0.004 && <path d={arc(20, 20, 15, ARC0, ang)} className="cp-dial-val" />}
        <line x1={ix} y1={iy} x2={ox} y2={oy} className="cp-dial-tick" />
      </svg>
      <span className="cp-dial-v">{text}</span>
      <span className="cp-dial-l">{label}</span>
    </div>
  );
}

// ---- graphs -----------------------------------------------------------------------------------

/** ADSR shape. Times are compressed (sqrt) so a 0.01 s attack and a 3 s release are both visible. */
function EnvGraph({ env, sustainLabel }: { env: Env; sustainLabel?: string }) {
  const w = 200;
  const h = 54;
  const seg = (t: number) => 8 + Math.sqrt(Math.min(t, 8)) * 20;
  const a = seg(env.a);
  const d = seg(env.d);
  const r = seg(env.r);
  const hold = 24;
  const sum = a + d + hold + r;
  const k = (w - 4) / sum;
  const x1 = 2 + a * k;
  const x2 = x1 + d * k;
  const x3 = x2 + hold * k;
  const x4 = x3 + r * k;
  const sy = h - 3 - env.s * (h - 8);
  const path = `M2 ${h - 3} L${x1} 4 L${x2} ${sy} L${x3} ${sy} L${x4} ${h - 3}`;
  return (
    <svg className="cp-graph" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`Envelope: attack ${env.a}s, decay ${env.d}s, ${sustainLabel ?? "sustain"} ${env.s}, release ${env.r}s`}>
      <path d={`${path} L${x4} ${h - 3} Z`} className="cp-graph-fill" />
      <path d={path} className="cp-graph-line" />
    </svg>
  );
}

/** Magnitude response of the patch's filter (analytic 2-pole), log frequency axis, -30..+20 dB. */
function FilterGraph({ f }: { f: Patch["filter"] }) {
  const w = 200;
  const h = 64;
  const pts: string[] = [];
  const q = f.type === "bandpass" ? Math.max(0.1, f.res * 4) : Math.pow(10, (f.res * 4) / 20);
  for (let i = 0; i <= 80; i++) {
    const hz = 30 * Math.pow(18000 / 30, i / 80);
    const x = hz / f.cutoff;
    // |H| of a 2-pole filter at normalised frequency x (s = jx)
    const den = Math.hypot(1 - x * x, x / q);
    const mag = f.type === "lowpass" ? 1 / den : f.type === "highpass" ? (x * x) / den : x / q / den;
    const db = 20 * Math.log10(Math.max(mag, 1e-4));
    const y = h - ((Math.max(-30, Math.min(20, db)) + 30) / 50) * h;
    pts.push(`${((i / 80) * w).toFixed(1)} ${y.toFixed(1)}`);
  }
  const line = `M${pts.join(" L")}`;
  return (
    <svg className="cp-graph" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`Filter response: ${f.type}, ${Math.round(f.cutoff)} Hz`}>
      <path d={`${line} L${w} ${h} L0 ${h} Z`} className="cp-graph-fill" />
      <path d={line} className="cp-graph-line" />
    </svg>
  );
}

// ---- preset browser ---------------------------------------------------------------------------

function PresetBrowser({ store }: { store: Store }) {
  const t = store.track;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const names = PATCH_GROUPS.map(([g, list]) => [g, list.filter((n) => PRESETS[t.kind].includes(n))] as const).filter(([, list]) => list.length);
  const flat = names.flatMap(([, list]) => list);
  const idx = flat.indexOf(t.preset);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  const pick = (n: string) => store.setTrack(t.id, { preset: n }, "preset");
  const step = (d: number) => flat.length && pick(flat[(Math.max(0, idx) + d + flat.length) % flat.length]);
  return (
    <div className="cp-presets" ref={ref}>
      <button className="cp-pbtn" onClick={() => step(-1)} aria-label="Previous preset" title="Previous preset">‹</button>
      <button className="cp-pcur" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open}>
        <span>{t.preset}</span>
        <i aria-hidden="true">▾</i>
      </button>
      <button className="cp-pbtn" onClick={() => step(1)} aria-label="Next preset" title="Next preset">›</button>
      {open && (
        <div className="cp-plist" role="listbox" aria-label="Synth presets">
          {names.map(([g, list]) => (
            <div key={g} className="cp-pgroup">
              <h5>{g}</h5>
              {list.map((n) => (
                <button key={n} role="option" aria-selected={n === t.preset} className={n === t.preset ? "on" : ""} onClick={() => { pick(n); setOpen(false); }}>
                  {n}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- editor -----------------------------------------------------------------------------------

const FX_KEYS: [NonNullable<Patch["fxOff"]>[number], string][] = [["drive", "Drive"], ["chorus", "Chorus"], ["delay", "Delay"], ["reverb", "Reverb"], ["shimmer", "Shimmer"]];
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`);
const sec = (v: number) => (v < 1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(1)}s`);
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Editor for the synth-engine patch on the active track (Synth tab). Edits are stored on the track as an override of the preset. */
export default function SynthEditor({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const t = store.track;
  const base = PATCHES[t.preset];
  const patch: Patch | undefined = t.synth && t.synth.base === t.preset ? t.synth.patch : base;
  const audition = () => {
    const root = t.kind === "bass" ? 36 : 57;
    [0, 4, 7, 12].forEach((o) => engineRef.current?.preview(t.id, root + o, 100));
  };
  if (!base || !patch) {
    const plain = t.kind === "guitar" || t.kind === "drums" || (t.kind === "bass" && !PATCH_GROUPS.some(([, l]) => l.includes(t.preset)));
    return (
      <div className="cp-syn">
        <div className="cp-syn-top">
          {t.kind === "synth" || t.kind === "bass" ? <PresetBrowser store={store} /> : null}
          {plain && (
            <select aria-label={`${t.name} sound`} value={t.preset} onChange={(e) => { store.setTrack(t.id, { preset: e.target.value }, "preset"); e.target.blur(); }}>
              {PRESETS[t.kind].map((n) => <option key={n}>{n}</option>)}
            </select>
          )}
          <span className="cp-hint">
            {t.kind === "none"
              ? "This track has no instrument. Pick one in the track list or the FX chain panel."
              : t.kind === "synth"
                ? "This is a sampled / classic sound. Pick one of the synth presets above to design it."
                : "Sampled instrument: it has no oscillators to edit. Its own reverb / delay / chorus can be switched off with Built-in FX in the mixer."}
          </span>
        </div>
      </div>
    );
  }
  const edited = !!t.synth && t.synth.base === t.preset;
  const edit = (fn: (p: Patch) => void) => {
    const p = clonePatch(patch);
    fn(p);
    store.setSynthPatch(t.id, p);
  };
  const setLayer = (i: number, k: keyof Layer, v: number | Wave) => edit((p) => void ((p.layers[i] as unknown as Record<string, unknown>)[k] = v));
  const f = patch.filter;
  const fx = patch.fx;
  const dF = base.filter;
  const dFx = base.fx;

  return (
    <div className="cp-syn">
      <div className="cp-syn-top">
        <PresetBrowser store={store} />
        {edited && <span className="cp-edited">edited</span>}
        <span className="cp-spacer" />
        <button onClick={audition} title="Play a chord with this sound">Audition</button>
        <button disabled={!edited} onClick={() => store.setSynthPatch(t.id, undefined)} title="Back to the factory sound">Reset</button>
      </div>
      <div className="cp-syn-grid">
        <section className="cp-card wide">
          <h4>Oscillators</h4>
          <div className="cp-layers">
            {patch.layers.map((l, i) => (
              <div className="cp-layer" key={i}>
                <div className="cp-waves" role="radiogroup" aria-label={`Layer ${i + 1} waveform`}>
                  {WAVES.map((w) => (
                    <button key={w} role="radio" aria-checked={l.wave === w} aria-label={WAVE_NAME[w]} title={WAVE_NAME[w]} className={l.wave === w ? "on" : ""} onClick={() => setLayer(i, "wave", w)}>
                      <svg viewBox="0 0 28 18" width="28" height="18" aria-hidden="true"><path d={WAVE_PATH[w]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" /></svg>
                    </button>
                  ))}
                </div>
                <div className="cp-knobs">
                  <Knob label="Voices" value={l.voices} min={1} max={9} step={1} def={base.layers[i]?.voices ?? 1} onChange={(v) => setLayer(i, "voices", v)} />
                  <Knob label="Detune" value={l.spread} min={0} max={60} step={1} def={base.layers[i]?.spread ?? 0} fmt={(v) => `${v}¢`} onChange={(v) => setLayer(i, "spread", v)} />
                  <Knob label="Pitch" value={l.ratio} min={0.25} max={8} log step={0.01} def={base.layers[i]?.ratio ?? 1} fmt={(v) => `×${v.toFixed(2)}`} onChange={(v) => setLayer(i, "ratio", v)} />
                  <Knob label="Level" value={l.level} min={0} max={1} step={0.01} def={base.layers[i]?.level ?? 0.5} fmt={pct} onChange={(v) => setLayer(i, "level", v)} />
                </div>
                {patch.layers.length > 1 && <button className="cp-x" aria-label={`Remove layer ${i + 1}`} title="Remove layer" onClick={() => edit((p) => void p.layers.splice(i, 1))}>×</button>}
              </div>
            ))}
            <div className="cp-layer-add">
              {patch.layers.length < 4 && <button onClick={() => edit((p) => void p.layers.push({ wave: "sawtooth", voices: 1, spread: 0, ratio: 1, level: 0.5 }))}>+ Layer</button>}
              <Knob label="Noise" value={patch.noise} min={0} max={0.3} step={0.005} def={base.noise} fmt={(v) => `${Math.round((v / 0.3) * 100)}%`} onChange={(v) => edit((p) => void (p.noise = v))} />
            </div>
          </div>
        </section>

        <section className="cp-card">
          <h4>Filter</h4>
          <FilterGraph f={f} />
          <div className="cp-ftype" role="radiogroup" aria-label="Filter type">
            {(["lowpass", "bandpass", "highpass"] as const).map((ty) => (
              <button key={ty} role="radio" aria-checked={f.type === ty} className={f.type === ty ? "on" : ""} onClick={() => edit((p) => void (p.filter.type = ty))}>
                {ty === "lowpass" ? "Low" : ty === "bandpass" ? "Band" : "High"}
              </button>
            ))}
          </div>
          <div className="cp-knobs">
            <Knob label="Cutoff" value={f.cutoff} min={80} max={12000} log def={dF.cutoff} fmt={hz} onChange={(v) => edit((p) => void (p.filter.cutoff = v))} />
            <Knob label="Reso" value={f.res} min={0} max={4} step={0.05} def={dF.res} fmt={(v) => v.toFixed(1)} onChange={(v) => edit((p) => void (p.filter.res = v))} />
            <Knob label="Env" value={f.env} min={0} max={5} step={0.05} def={dF.env} fmt={(v) => `${v.toFixed(1)}oct`} onChange={(v) => edit((p) => void (p.filter.env = v))} />
            <Knob label="Key" value={f.keytrack} min={0} max={1} step={0.05} def={dF.keytrack} fmt={pct} onChange={(v) => edit((p) => void (p.filter.keytrack = v))} />
          </div>
        </section>

        <section className="cp-card">
          <h4>Amp envelope</h4>
          <EnvGraph env={patch.amp} />
          <div className="cp-knobs">
            <Knob label="Attack" value={Math.max(patch.amp.a, 0.002)} min={0.002} max={6} log def={base.amp.a} fmt={sec} onChange={(v) => edit((p) => void (p.amp.a = v))} />
            <Knob label="Decay" value={Math.max(patch.amp.d, 0.02)} min={0.02} max={6} log def={base.amp.d} fmt={sec} onChange={(v) => edit((p) => void (p.amp.d = v))} />
            <Knob label="Sustain" value={patch.amp.s} min={0} max={1} step={0.01} def={base.amp.s} fmt={pct} onChange={(v) => edit((p) => void (p.amp.s = v))} />
            <Knob label="Release" value={Math.max(patch.amp.r, 0.02)} min={0.02} max={8} log def={base.amp.r} fmt={sec} onChange={(v) => edit((p) => void (p.amp.r = v))} />
          </div>
        </section>

        <section className="cp-card">
          <h4>Filter envelope</h4>
          <EnvGraph env={patch.fenv} sustainLabel="hold" />
          <div className="cp-knobs">
            <Knob label="Attack" value={Math.max(patch.fenv.a, 0.002)} min={0.002} max={6} log def={base.fenv.a} fmt={sec} onChange={(v) => edit((p) => void (p.fenv.a = v))} />
            <Knob label="Decay" value={Math.max(patch.fenv.d, 0.02)} min={0.02} max={6} log def={base.fenv.d} fmt={sec} onChange={(v) => edit((p) => void (p.fenv.d = v))} />
            <Knob label="Hold" value={patch.fenv.s} min={0} max={1} step={0.01} def={base.fenv.s} fmt={pct} onChange={(v) => edit((p) => void (p.fenv.s = v))} />
            <Knob label="Release" value={Math.max(patch.fenv.r, 0.02)} min={0.02} max={8} log def={base.fenv.r} fmt={sec} onChange={(v) => edit((p) => void (p.fenv.r = v))} />
          </div>
        </section>

        <section className="cp-card">
          <h4>Movement (LFO)</h4>
          <div className="cp-knobs">
            <Knob label="Rate" value={Math.max(patch.lfo.rate, 0.05)} min={0.05} max={12} log def={base.lfo.rate} fmt={(v) => `${v.toFixed(1)}Hz`} onChange={(v) => edit((p) => void (p.lfo.rate = v))} />
            <Knob label="Vibrato" value={patch.lfo.pitch} min={0} max={60} step={1} def={base.lfo.pitch} fmt={(v) => `${v}¢`} onChange={(v) => edit((p) => void (p.lfo.pitch = v))} />
            <Knob label="Filter" value={patch.lfo.filter} min={0} max={1200} step={10} def={base.lfo.filter} fmt={(v) => `${v}¢`} onChange={(v) => edit((p) => void (p.lfo.filter = v))} />
          </div>
        </section>

        <section className="cp-card wide">
          <h4>Effects</h4>
          <div className="cp-fxsw" role="group" aria-label="Switch effects on or off">
            {FX_KEYS.map(([k, label]) => {
              const on = !patch.fxOff?.includes(k);
              return (
                <button
                  key={k}
                  className={on ? "on" : ""}
                  aria-pressed={on}
                  title={`${label} ${on ? "on" : "off"}: click to switch it ${on ? "off" : "on"} (the amount is kept)`}
                  onClick={() => edit((p) => void (p.fxOff = on ? [...(p.fxOff ?? []), k] : (p.fxOff ?? []).filter((x) => x !== k)))}
                >
                  {label}
                </button>
              );
            })}
            <span className="cp-hint">Tip: the mixer&apos;s Built-in FX switch turns chorus, delay and reverb off together.</span>
          </div>
          <div className="cp-knobs">
            <Knob label="Drive" value={fx.drive} min={0} max={1} step={0.01} def={dFx.drive} fmt={pct} onChange={(v) => edit((p) => void (p.fx.drive = v))} />
            <Knob label="Chorus" value={fx.chorus} min={0} max={1} step={0.01} def={dFx.chorus} fmt={pct} onChange={(v) => edit((p) => void (p.fx.chorus = v))} />
            <Knob label="Width" value={fx.width} min={0} max={1.5} step={0.01} def={dFx.width} fmt={pct} onChange={(v) => edit((p) => void (p.fx.width = v))} />
            <Knob label="Delay" value={fx.delay} min={0} max={1} step={0.01} def={dFx.delay} fmt={pct} onChange={(v) => edit((p) => void (p.fx.delay = v))} />
            <Knob label="Time" value={fx.delayTime} min={0.05} max={1} step={0.01} def={dFx.delayTime} fmt={(v) => `${Math.round(v * 1000)}ms`} onChange={(v) => edit((p) => void (p.fx.delayTime = v))} />
            <Knob label="Reverb" value={fx.reverb} min={0} max={1} step={0.01} def={dFx.reverb} fmt={pct} onChange={(v) => edit((p) => void (p.fx.reverb = v))} />
            <Knob label="Size" value={fx.decay} min={0.3} max={10} step={0.1} def={dFx.decay} fmt={(v) => `${v.toFixed(1)}s`} onChange={(v) => edit((p) => void (p.fx.decay = v))} />
            <Knob label="Shimmer" value={fx.shimmer} min={0} max={1} step={0.01} def={dFx.shimmer} fmt={pct} onChange={(v) => edit((p) => void (p.fx.shimmer = v))} />
            <Knob label="Volume" value={patch.vol} min={-12} max={12} step={0.5} def={base.vol} fmt={(v) => `${v > 0 ? "+" : ""}${v}dB`} onChange={(v) => edit((p) => void (p.vol = v))} />
          </div>
        </section>
      </div>
    </div>
  );
}
