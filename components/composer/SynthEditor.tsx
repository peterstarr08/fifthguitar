"use client";

import { useEffect, useRef, useState } from "react";
import { PRESETS } from "./instruments";
import Knob from "./Knob";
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
  const pick = (n: string) => store.setInstrument(t.id, t.kind, n);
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

const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`);
const sec = (v: number) => (v < 1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(1)}s`);
const pct = (v: number) => `${Math.round(v * 100)}%`;

export { PresetBrowser };

/**
 * The synth engine's sound on the active track (the rig's Source block when the instrument is a synth patch). Edits are stored on
 * the track as an override of the preset. It is a dry source: effects are devices in the rig after it.
 */
export default function SynthEditor({ store }: { store: Store }) {
  const t = store.track;
  const base = PATCHES[t.preset];
  const patch: Patch | undefined = t.synth && t.synth.base === t.preset ? t.synth.patch : base;
  if (!base || !patch) return null;
  const edited = !!t.synth && t.synth.base === t.preset;
  const edit = (fn: (p: Patch) => void) => {
    const p = clonePatch(patch);
    fn(p);
    store.setSynthPatch(t.id, p);
  };
  const setLayer = (i: number, k: keyof Layer, v: number | Wave) => edit((p) => void ((p.layers[i] as unknown as Record<string, unknown>)[k] = v));
  const f = patch.filter;
  const dF = base.filter;

  return (
    <div className="cp-syn">
      <div className="cp-syn-top">
        {edited && <span className="cp-edited">edited</span>}
        <span className="cp-spacer" />
        <button disabled={!edited} onClick={() => store.setSynthPatch(t.id, undefined)} title="Back to the factory sound">Reset sound</button>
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

        <section className="cp-card">
          <h4>Pitch drop &amp; level</h4>
          <div className="cp-knobs">
            <Knob label="Drop" value={patch.drop?.amt ?? 0} min={0} max={36} step={1} def={base.drop?.amt ?? 0} fmt={(v) => (v === 0 ? "off" : `+${v}st`)} onChange={(v) => edit((p) => void (p.drop = { amt: v, d: p.drop?.d ?? 0.06 }))} />
            <Knob label="Drop time" value={Math.max(patch.drop?.d ?? 0.06, 0.005)} min={0.005} max={1} log def={base.drop?.d ?? 0.06} fmt={sec} onChange={(v) => edit((p) => void (p.drop = { amt: p.drop?.amt ?? 0, d: v }))} />
            <Knob label="Volume" value={patch.vol} min={-12} max={12} step={0.5} def={base.vol} fmt={(v) => `${v > 0 ? "+" : ""}${v}dB`} onChange={(v) => edit((p) => void (p.vol = v))} />
          </div>
        </section>
      </div>
    </div>
  );
}
