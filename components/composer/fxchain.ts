import * as Tone from "tone";
import { newId, type FxDevice, type FxType, type Track } from "./model";

/** One adjustable parameter of an effect. `log` params are shown on a logarithmic slider (frequencies). */
export interface ParamDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  log?: boolean;
  fmt?: (v: number) => string;
  options?: string[]; // a stepped choice (value = index)
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${Math.round(v)}`);

/** The effects you can add, with their parameters. An "eq" device is special: it uses the track's 8-band EQ (Track.eq). */
export const FX_DEFS: Record<FxType, { label: string; blurb: string; params: ParamDef[] }> = {
  eq: { label: "EQ", blurb: "8-band parametric EQ (edit it in the EQ tab)", params: [] },
  comp: {
    label: "Compressor",
    blurb: "Evens out loud and quiet parts",
    params: [
      { key: "thresh", label: "Thresh", min: -60, max: 0, step: 1, def: -18, fmt: (v) => `${v} dB` },
      { key: "ratio", label: "Ratio", min: 1, max: 20, step: 0.5, def: 4, fmt: (v) => `${v}:1` },
      { key: "attack", label: "Attack", min: 0.001, max: 0.3, step: 0.001, def: 0.01, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "release", label: "Release", min: 0.02, max: 1, step: 0.01, def: 0.2, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "makeup", label: "Makeup", min: 0, max: 24, step: 0.5, def: 0, fmt: (v) => `+${v} dB` },
    ],
  },
  drive: {
    label: "Drive",
    blurb: "Saturation / distortion",
    params: [
      { key: "drive", label: "Drive", min: 0, max: 1, step: 0.01, def: 0.4, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 1, fmt: pct },
    ],
  },
  filter: {
    label: "Filter",
    blurb: "Low-pass / high-pass / band-pass",
    params: [
      { key: "mode", label: "Mode", min: 0, max: 2, step: 1, def: 0, options: ["Low-pass", "High-pass", "Band-pass"] },
      { key: "freq", label: "Freq", min: 20, max: 20000, step: 1, def: 3000, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "q", label: "Reso", min: 0.1, max: 12, step: 0.1, def: 0.8, fmt: (v) => v.toFixed(1) },
    ],
  },
  chorus: {
    label: "Chorus",
    blurb: "Thickens and widens",
    params: [
      { key: "rate", label: "Rate", min: 0.1, max: 8, step: 0.1, def: 1.2, fmt: (v) => `${v.toFixed(1)} Hz` },
      { key: "depth", label: "Depth", min: 0, max: 1, step: 0.01, def: 0.6, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.5, fmt: pct },
    ],
  },
  phaser: {
    label: "Phaser",
    blurb: "Sweeping notches",
    params: [
      { key: "rate", label: "Rate", min: 0.05, max: 8, step: 0.05, def: 0.5, fmt: (v) => `${v.toFixed(2)} Hz` },
      { key: "oct", label: "Range", min: 1, max: 6, step: 0.1, def: 3, fmt: (v) => `${v.toFixed(1)} oct` },
      { key: "base", label: "Centre", min: 100, max: 2000, step: 10, def: 500, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.6, fmt: pct },
    ],
  },
  delay: {
    label: "Delay",
    blurb: "Echoes",
    params: [
      { key: "time", label: "Time", min: 0.03, max: 1, step: 0.01, def: 0.34, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "fb", label: "Feedback", min: 0, max: 0.9, step: 0.01, def: 0.35, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.3, fmt: pct },
    ],
  },
  reverb: {
    label: "Reverb",
    blurb: "Room / hall space",
    params: [
      { key: "decay", label: "Decay", min: 0.3, max: 10, step: 0.1, def: 2.5, fmt: (v) => `${v.toFixed(1)} s` },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.3, fmt: pct },
    ],
  },
  widen: {
    label: "Widener",
    blurb: "Stereo width (50% = unchanged)",
    params: [{ key: "width", label: "Width", min: 0, max: 1, step: 0.01, def: 0.75, fmt: pct }],
  },
  autofilter: {
    label: "Auto-filter",
    blurb: "Filter swept by an LFO",
    params: [
      { key: "rate", label: "Rate", min: 0.1, max: 12, step: 0.1, def: 1.5, fmt: (v) => `${v.toFixed(1)} Hz` },
      { key: "oct", label: "Range", min: 0.5, max: 6, step: 0.1, def: 3.5, fmt: (v) => `${v.toFixed(1)} oct` },
      { key: "base", label: "Base", min: 50, max: 2000, step: 10, def: 250, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.9, fmt: pct },
    ],
  },
};

export const FX_ORDER: FxType[] = ["eq", "comp", "drive", "filter", "chorus", "phaser", "delay", "reverb", "widen", "autofilter"];

export function newDevice(type: FxType, id: number = newId()): FxDevice {
  const p: Record<string, number> = {};
  for (const d of FX_DEFS[type].params) p[d.key] = d.def;
  return { id, type, on: true, p };
}

const dev = (type: FxType, id: number, p: Record<string, number>): FxDevice => ({ ...newDevice(type, id), p: { ...newDevice(type, id).p, ...p } });

/** The old fixed insert-effect presets, as chains (ids come from `mk`). Tape / Lo-fi lose their wobble, the rest are close. */
export function presetDevices(name: string, mk: () => number): FxDevice[] {
  switch (name) {
    case "Wide":
      return [dev("chorus", mk(), { rate: 0.9, depth: 0.6, mix: 0.7 }), dev("widen", mk(), { width: 0.9 })];
    case "Space":
      return [dev("delay", mk(), { time: 0.34, fb: 0.38, mix: 0.28 }), dev("reverb", mk(), { decay: 5, mix: 0.4 })];
    case "Tape":
      return [dev("drive", mk(), { drive: 0.12, mix: 0.6 }), dev("filter", mk(), { mode: 0, freq: 8500, q: 0.7 })];
    case "Phaser":
      return [dev("phaser", mk(), {})];
    case "Auto-filter":
      return [dev("autofilter", mk(), {})];
    case "Lo-fi":
      return [dev("filter", mk(), { mode: 0, freq: 3800, q: 0.7 }), dev("drive", mk(), { drive: 0.2, mix: 0.5 })];
    default:
      return [];
  }
}

/**
 * The chain a track plays. With no explicit chain it is derived from the legacy `fx` preset followed by an EQ (the old fixed order),
 * with stable negative ids so nothing is rebuilt between calls.
 */
export function chainOf(t: Track): FxDevice[] {
  if (t.chain) return t.chain;
  let k = 0;
  const base = -(t.id * 100);
  return [...presetDevices(t.fx ?? "None", () => base - ++k), dev("eq", base - 99, {})];
}

// ---- building the Tone nodes ----

export interface Built {
  id: number;
  type: FxType;
  nodes: Tone.ToneAudioNode[];
  input: Tone.ToneAudioNode;
  output: Tone.ToneAudioNode;
  /** Apply the device's current parameter values to the live nodes. */
  set: (d: FxDevice) => void;
}

const v = (d: FxDevice, key: string) => d.p[key] ?? FX_DEFS[d.type].params.find((x) => x.key === key)?.def ?? 0;
const FILTER_TYPES = ["lowpass", "highpass", "bandpass"] as const;

export async function buildDevice(d: FxDevice): Promise<Built> {
  const base = { id: d.id, type: d.type };
  switch (d.type) {
    case "comp": {
      const c = new Tone.Compressor();
      const mk = new Tone.Gain(1);
      c.connect(mk);
      return { ...base, nodes: [c, mk], input: c, output: mk, set: (x) => { c.threshold.value = v(x, "thresh"); c.ratio.value = v(x, "ratio"); c.attack.value = v(x, "attack"); c.release.value = v(x, "release"); mk.gain.value = Tone.dbToGain(v(x, "makeup")); } };
    }
    case "drive": {
      const n = new Tone.Distortion({ distortion: v(d, "drive"), wet: v(d, "mix") });
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.distortion = v(x, "drive"); n.wet.value = v(x, "mix"); } };
    }
    case "filter": {
      const n = new Tone.Filter({ type: FILTER_TYPES[v(d, "mode")] ?? "lowpass", frequency: v(d, "freq"), Q: v(d, "q"), rolloff: -12 });
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.type = FILTER_TYPES[v(x, "mode")] ?? "lowpass"; n.frequency.value = v(x, "freq"); n.Q.value = v(x, "q"); } };
    }
    case "chorus": {
      const n = new Tone.Chorus({ frequency: v(d, "rate"), delayTime: 3.5, depth: v(d, "depth"), wet: v(d, "mix") }).start();
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.frequency.value = v(x, "rate"); n.depth = v(x, "depth"); n.wet.value = v(x, "mix"); } };
    }
    case "phaser": {
      const n = new Tone.Phaser({ frequency: v(d, "rate"), octaves: v(d, "oct"), baseFrequency: v(d, "base"), wet: v(d, "mix") });
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.frequency.value = v(x, "rate"); n.octaves = v(x, "oct"); n.baseFrequency = v(x, "base"); n.wet.value = v(x, "mix"); } };
    }
    case "delay": {
      const n = new Tone.FeedbackDelay({ delayTime: v(d, "time"), feedback: v(d, "fb"), wet: v(d, "mix") });
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.delayTime.value = v(x, "time"); n.feedback.value = v(x, "fb"); n.wet.value = v(x, "mix"); } };
    }
    case "reverb": {
      const n = new Tone.Reverb({ decay: v(d, "decay"), wet: v(d, "mix") });
      await n.ready;
      let decay = v(d, "decay");
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.wet.value = v(x, "mix"); if (Math.abs(v(x, "decay") - decay) > 0.05) n.decay = decay = v(x, "decay"); } };
    }
    case "widen": {
      const n = new Tone.StereoWidener(v(d, "width"));
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.width.value = v(x, "width"); } };
    }
    case "autofilter": {
      const n = new Tone.AutoFilter({ frequency: v(d, "rate"), baseFrequency: v(d, "base"), octaves: v(d, "oct"), wet: v(d, "mix") }).start();
      return { ...base, nodes: [n], input: n, output: n, set: (x) => { n.frequency.value = v(x, "rate"); n.octaves = v(x, "oct"); n.baseFrequency = v(x, "base"); n.wet.value = v(x, "mix"); } };
    }
    default:
      throw new Error(`no node for ${d.type}`);
  }
}
