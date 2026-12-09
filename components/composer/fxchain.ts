import * as Tone from "tone";
import { buildCab, CABS, createAmp, type AmpParams, type CabId } from "./amp";
import { newId, type FxDevice, type FxType, type Track, type TrackKind } from "./model";
import { SAT_TYPES, createSaturator, type SatParams } from "./saturator";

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
  group?: string; // devices with many dials show them in labelled groups (the Amp)
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const db = (v: number) => `${v > 0 ? "+" : ""}${v} dB`;
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `${Math.round(v)}`);

/** What kind of block a device is: colours its tile in the rig and groups the Add menu. */
export type FxCat = "tone" | "dyn" | "drive" | "mod" | "time";
export const FX_CATS: { id: FxCat; label: string }[] = [
  { id: "drive", label: "Amp & drive" },
  { id: "tone", label: "EQ & filter" },
  { id: "dyn", label: "Dynamics" },
  { id: "mod", label: "Modulation" },
  { id: "time", label: "Delay & reverb" },
];

/** The effects you can add, with their parameters. An "eq" device is special: it uses the track's 8-band EQ (Track.eq). */
export const FX_DEFS: Record<FxType, { label: string; short: string; cat: FxCat; blurb: string; params: ParamDef[] }> = {
  eq: { label: "EQ", short: "EQ", cat: "tone", blurb: "Parametric EQ, as many bands as you need", params: [] },
  comp: {
    label: "Compressor",
    short: "Comp",
    cat: "dyn",
    blurb: "Evens out loud and quiet parts",
    params: [
      { key: "thresh", label: "Thresh", min: -60, max: 0, step: 1, def: -18, fmt: (v) => `${v} dB` },
      { key: "ratio", label: "Ratio", min: 1, max: 20, step: 0.5, def: 4, fmt: (v) => `${v}:1` },
      { key: "attack", label: "Attack", min: 0.001, max: 0.3, step: 0.001, def: 0.01, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "release", label: "Release", min: 0.02, max: 1, step: 0.01, def: 0.2, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "makeup", label: "Makeup", min: 0, max: 24, step: 0.5, def: 0, fmt: (v) => `+${v} dB` },
    ],
  },
  amp: {
    label: "Amp",
    short: "Amp",
    cat: "drive",
    blurb: "Guitar amp: preamp, EQ stack, noise gate and a cabinet (load a rig from Presets)",
    params: [
      { key: "type", label: "Type", min: 0, max: 3, step: 1, def: 0, options: SAT_TYPES.map((t) => t.label), group: "Preamp" },
      { key: "drive", label: "Gain", min: 0, max: 1, step: 0.01, def: 0.45, fmt: (v) => `${Math.round(v * 45)} dB`, group: "Preamp" },
      { key: "push", label: "Push", min: 0, max: 1, step: 0.01, def: 0.35, fmt: pct, group: "Preamp" },
      { key: "tight", label: "Tight", min: 20, max: 500, step: 1, def: 140, log: true, fmt: (v) => `${hz(v)} Hz`, group: "Preamp" },
      { key: "tone", label: "Tone", min: 800, max: 16000, step: 1, def: 8500, log: true, fmt: (v) => `${hz(v)} Hz`, group: "Preamp" },
      { key: "bias", label: "Bias", min: 0, max: 1, step: 0.01, def: 0.1, fmt: pct, group: "Preamp" },
      { key: "stage2", label: "Stage 2", min: 0, max: 1, step: 0.01, def: 0, fmt: (v) => (v === 0 ? "off" : `${Math.round(v * 45)} dB`), group: "Stage 2 & gate" },
      { key: "hard2", label: "Stage 2 clip", min: 0, max: 1, step: 1, def: 0, options: ["Soft", "Hard"], group: "Stage 2 & gate" },
      { key: "gate", label: "Gate", min: -80, max: -20, step: 1, def: -80, fmt: (v) => (v <= -79 ? "off" : `${v} dB`), group: "Stage 2 & gate" },
      { key: "bass", label: "Bass", min: -12, max: 12, step: 0.5, def: -1, fmt: db, group: "Tone stack" },
      { key: "mid", label: "Mid", min: -12, max: 12, step: 0.5, def: -1, fmt: db, group: "Tone stack" },
      { key: "midf", label: "Mid freq", min: 200, max: 2000, step: 1, def: 650, log: true, fmt: (v) => `${hz(v)} Hz`, group: "Tone stack" },
      { key: "treble", label: "Treble", min: -12, max: 12, step: 0.5, def: 2.5, fmt: db, group: "Tone stack" },
      { key: "pres", label: "Presence", min: -12, max: 12, step: 0.5, def: 3, fmt: db, group: "Tone stack" },
      { key: "out", label: "Out", min: -18, max: 12, step: 0.5, def: 0, fmt: db, group: "Output" },
      { key: "cab", label: "Cabinet", min: 0, max: CABS.length - 1, step: 1, def: 2, options: CABS.map((c) => c.label.split(" (")[0]), group: "Output" },
    ],
  },
  cab: {
    label: "Cabinet",
    short: "Cab",
    cat: "drive",
    blurb: "Speaker cabinet on its own (after a Drive, or to tame a distorted sample)",
    params: [
      { key: "cab", label: "Cabinet", min: 0, max: CABS.length - 1, step: 1, def: CABS.findIndex((c) => c.id === "smooth4x12"), options: CABS.map((c) => c.label.split(" (")[0]) },
      { key: "level", label: "Level", min: -18, max: 12, step: 0.5, def: 0, fmt: db },
    ],
  },
  drive: {
    label: "Drive",
    short: "Drive",
    cat: "drive",
    blurb: "Saturation / distortion (oversampled, with tone controls)",
    params: [
      { key: "type", label: "Type", min: 0, max: 3, step: 1, def: 0, options: SAT_TYPES.map((t) => t.label) },
      { key: "drive", label: "Drive", min: 0, max: 1, step: 0.01, def: 0.4, fmt: (v) => `${Math.round(v * 45)} dB` },
      { key: "tight", label: "Tight", min: 20, max: 500, step: 1, def: 100, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "tone", label: "Tone", min: 800, max: 16000, step: 1, def: 8000, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "bias", label: "Bias", min: 0, max: 1, step: 0.01, def: 0, fmt: pct },
      { key: "level", label: "Level", min: -18, max: 12, step: 0.5, def: 0, fmt: db },
      { key: "auto", label: "Auto level", min: 0, max: 1, step: 1, def: 1, options: ["Off", "On"] },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 1, fmt: pct },
    ],
  },
  filter: {
    label: "Filter",
    short: "Filter",
    cat: "tone",
    blurb: "Low-pass / high-pass / band-pass",
    params: [
      { key: "mode", label: "Mode", min: 0, max: 2, step: 1, def: 0, options: ["Low-pass", "High-pass", "Band-pass"] },
      { key: "freq", label: "Freq", min: 20, max: 20000, step: 1, def: 3000, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "q", label: "Reso", min: 0.1, max: 12, step: 0.1, def: 0.8, fmt: (v) => v.toFixed(1) },
    ],
  },
  chorus: {
    label: "Chorus",
    short: "Chorus",
    cat: "mod",
    blurb: "Thickens and widens",
    params: [
      { key: "rate", label: "Rate", min: 0.1, max: 8, step: 0.1, def: 1.2, fmt: (v) => `${v.toFixed(1)} Hz` },
      { key: "depth", label: "Depth", min: 0, max: 1, step: 0.01, def: 0.6, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.5, fmt: pct },
    ],
  },
  phaser: {
    label: "Phaser",
    short: "Phaser",
    cat: "mod",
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
    short: "Delay",
    cat: "time",
    blurb: "Echoes",
    params: [
      { key: "time", label: "Time", min: 0.03, max: 1, step: 0.01, def: 0.34, fmt: (v) => `${Math.round(v * 1000)} ms` },
      { key: "fb", label: "Feedback", min: 0, max: 0.9, step: 0.01, def: 0.35, fmt: pct },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.3, fmt: pct },
    ],
  },
  reverb: {
    label: "Reverb",
    short: "Reverb",
    cat: "time",
    blurb: "Room / hall space (Shimmer adds an octave-up halo)",
    params: [
      { key: "decay", label: "Decay", min: 0.3, max: 10, step: 0.1, def: 2.5, fmt: (v) => `${v.toFixed(1)} s` },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.3, fmt: pct },
      { key: "shimmer", label: "Shimmer", min: 0, max: 1, step: 0.01, def: 0, fmt: (v) => (v === 0 ? "off" : pct(v)) },
    ],
  },
  widen: {
    label: "Widener",
    short: "Wide",
    cat: "mod",
    blurb: "Stereo width (50% = unchanged)",
    params: [{ key: "width", label: "Width", min: 0, max: 1, step: 0.01, def: 0.75, fmt: pct }],
  },
  autofilter: {
    label: "Auto-filter",
    short: "Auto-flt",
    cat: "mod",
    blurb: "Filter swept by an LFO",
    params: [
      { key: "rate", label: "Rate", min: 0.1, max: 12, step: 0.1, def: 1.5, fmt: (v) => `${v.toFixed(1)} Hz` },
      { key: "oct", label: "Range", min: 0.5, max: 6, step: 0.1, def: 3.5, fmt: (v) => `${v.toFixed(1)} oct` },
      { key: "base", label: "Base", min: 50, max: 2000, step: 10, def: 250, log: true, fmt: (v) => `${hz(v)} Hz` },
      { key: "mix", label: "Mix", min: 0, max: 1, step: 0.01, def: 0.9, fmt: pct },
    ],
  },
  duck: {
    label: "Sidechain duck",
    short: "Duck",
    cat: "dyn",
    blurb: "Dips the volume on every kick of a drum track, then swells back (pumping / kick clarity)",
    params: [
      { key: "depth", label: "Depth", min: 0, max: 1, step: 0.01, def: 0.5, fmt: pct },
      { key: "release", label: "Release", min: 0.05, max: 1, step: 0.01, def: 0.25, fmt: (v) => `${Math.round(v * 1000)} ms` },
    ],
  },
};

export const FX_ORDER: FxType[] = ["eq", "filter", "comp", "duck", "amp", "drive", "cab", "chorus", "phaser", "autofilter", "widen", "delay", "reverb"];

export function newDevice(type: FxType, id: number = newId()): FxDevice {
  const p: Record<string, number> = {};
  for (const d of FX_DEFS[type].params) p[d.key] = d.def;
  return { id, type, on: true, p };
}

export const dev = (type: FxType, id: number, p: Record<string, number>): FxDevice => ({ ...newDevice(type, id), p: { ...newDevice(type, id).p, ...p } });

/**
 * The effects an instrument preset comes with, as devices (ids come from `mk`). The sources themselves are dry: this is what
 * used to be built into them (the guitar samples' chorus / delay / reverb and cabinet, the older synth presets' space, the
 * 808's grit). Delay times that were tempo-relative are fixed at their 120 BPM length.
 */
export function presetChain(kind: TrackKind, preset: string, mk: () => number): FxDevice[] {
  const d = (type: FxType, p: Record<string, number>): FxDevice => ({ ...dev(type, mk(), p), from: "preset" });
  const rev = (decay: number, mix: number) => d("reverb", { decay, mix });
  const dly = (mix: number, time = 0.25, fb = 0.3) => d("delay", { time, fb, mix });
  const cho = (rate: number, depth: number, mix = 0.8) => d("chorus", { rate, depth, mix });
  const cab = () => d("cab", {});
  if (kind === "guitar") {
    switch (preset) {
      case "Clean Electric":
      case "Jazz Clean":
        return [cho(1.6, 0.6, 0.45), dly(0.16, 0.375, 0.25), rev(1.8, 0.2)];
      case "Overdrive":
        return [cab(), rev(1, 0.1)];
      case "Distortion":
        return [d("drive", { type: 2, drive: 0.25, tight: 60, tone: 12000, mix: 0.3 }), cab(), rev(1, 0.1)];
      default:
        return [rev(1.4, 0.15)];
    }
  }
  switch (preset) {
    case "Trap Bell": return [rev(2.5, 0.3), dly(0.15)];
    case "Dark Pad": return [rev(3.5, 0.35)];
    case "Lush Pad": return [cho(2, 0.7), rev(4, 0.4)];
    case "Pop Lead": return [dly(0.2), rev(1.6, 0.15)];
    case "Supersaw": return [rev(2, 0.2)];
    case "Electric Piano": return [cho(1.2, 0.5), rev(1.8, 0.15)];
    case "Organ": return [rev(1.5, 0.12)];
    case "Arp Pluck": return [dly(0.25), rev(1.4, 0.15)];
    case "Glass Keys": return [cho(1.4, 0.5), rev(2.4, 0.28)];
    case "Warm Keys": return [cho(1.1, 0.6), rev(1.8, 0.2)];
    case "Retro Lead": return [dly(0.22), rev(1.2, 0.12)];
    case "Trap Pluck": return [dly(0.2), rev(1.4, 0.15)];
    case "808 Sub": return [d("drive", { type: 0, drive: 0.2, tight: 20, tone: 16000, mix: 1 })];
    default: return [];
  }
}

/** Starting-point chains for the rig's "Start from" menu. */
export const CHAIN_PRESETS = ["Empty", "Wide", "Space", "Tape", "Phaser", "Auto-filter", "Lo-fi"];

/** A starting-point chain (ids come from `mk`). Tape / Lo-fi lose their wobble, the rest are close to the old insert presets. */
export function presetDevices(name: string, mk: () => number): FxDevice[] {
  switch (name) {
    case "Empty":
      return [];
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
 * The chain a track plays. With no explicit chain it is derived from the instrument preset (`presetChain`) followed by an EQ, with
 * stable negative ids so nothing is rebuilt between calls.
 */
export function chainOf(t: Track): FxDevice[] {
  if (t.chain) return t.chain;
  let k = 0;
  const base = -(t.id * 100);
  return [...presetChain(t.kind, t.preset, () => base - ++k), dev("eq", base - 99, {})];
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

/** A node-shaped handle that only knows how to dispose a composite built from several nodes. */
const wrap = (dispose: () => void) => ({ dispose }) as unknown as Tone.ToneAudioNode;
const satType = (x: FxDevice) => SAT_TYPES[Math.round(v(x, "type"))]?.id ?? "soft";
const driveSat = (x: FxDevice): SatParams => ({ type: satType(x), drive: v(x, "drive"), tight: v(x, "tight"), tone: v(x, "tone"), bias: v(x, "bias"), level: v(x, "level"), mix: v(x, "mix"), auto: v(x, "auto") >= 0.5 });
const ampSat = (x: FxDevice): SatParams => ({ type: satType(x), drive: v(x, "drive"), tight: v(x, "tight"), tone: v(x, "tone"), bias: v(x, "bias"), level: 0, mix: 1, auto: true });
const ampOf = (x: FxDevice): AmpParams => ({ gate: v(x, "gate"), push: v(x, "push"), stage2: v(x, "stage2"), stage2Hard: v(x, "hard2") >= 0.5, bass: v(x, "bass"), mid: v(x, "mid"), midFreq: v(x, "midf"), treble: v(x, "treble"), presence: v(x, "pres"), out: v(x, "out") });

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
      const n = createSaturator(driveSat(d));
      return { ...base, nodes: [wrap(() => n.dispose())], input: n.input, output: n.output, set: (x) => n.set(driveSat(x)) };
    }
    case "amp": {
      const input = new Tone.Gain(1);
      const output = new Tone.Gain(1);
      const a = createAmp(ampSat(d));
      input.connect(a.input);
      const nodes: Tone.ToneAudioNode[] = [input, output, wrap(() => a.dispose())];
      let cabId: CabId | "" = "";
      let cab: Tone.ToneAudioNode[] = [];
      const setCab = (id: CabId) => {
        if (id === cabId) return;
        cabId = id;
        a.output.disconnect();
        for (const n of cab) {
          nodes.splice(nodes.indexOf(n), 1);
          n.dispose();
        }
        cab = buildCab(id);
        nodes.push(...cab);
        a.output.chain(...cab, output);
      };
      const set = (x: FxDevice) => {
        a.set(ampSat(x), ampOf(x));
        setCab(CABS[Math.round(v(x, "cab"))]?.id ?? "none");
      };
      set(d);
      return { ...base, nodes, input, output, set };
    }
    case "cab": {
      const input = new Tone.Gain(1);
      const output = new Tone.Gain(1);
      const nodes: Tone.ToneAudioNode[] = [input, output];
      let cabId: CabId | "" = "";
      let cab: Tone.ToneAudioNode[] = [];
      const set = (x: FxDevice) => {
        output.gain.value = Tone.dbToGain(v(x, "level"));
        const id = CABS[Math.round(v(x, "cab"))]?.id ?? "none";
        if (id === cabId) return;
        cabId = id;
        input.disconnect();
        for (const n of cab) {
          nodes.splice(nodes.indexOf(n), 1);
          n.dispose();
        }
        cab = buildCab(id);
        nodes.push(...cab);
        input.chain(...cab, output);
      };
      set(d);
      return { ...base, nodes, input, output, set };
    }
    case "duck": {
      // the engine schedules the dips on this gain (see Engine.range); the device itself only passes the sound
      const n = new Tone.Gain(1);
      return { ...base, nodes: [n], input: n, output: n, set: () => {} };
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
      const output = new Tone.Gain(1);
      n.connect(output);
      const nodes: Tone.ToneAudioNode[] = [n, output];
      let decay = v(d, "decay");
      // shimmer: the reverb's output pitched up an octave and fed back in beside it; built the first time it is turned up
      let shimmer: Tone.Gain | null = null;
      const set = (x: FxDevice) => {
        n.wet.value = v(x, "mix");
        if (Math.abs(v(x, "decay") - decay) > 0.05) n.decay = decay = v(x, "decay");
        const sh = v(x, "shimmer");
        if (sh > 0 && !shimmer) {
          const ps = new Tone.PitchShift({ pitch: 12, windowSize: 0.1, wet: 1 });
          shimmer = new Tone.Gain(0);
          n.connect(ps);
          ps.connect(shimmer);
          shimmer.connect(output);
          nodes.push(ps, shimmer);
        }
        if (shimmer) shimmer.gain.value = sh;
      };
      return { ...base, nodes, input: n, output, set };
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
