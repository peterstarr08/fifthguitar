import * as Tone from "tone";

/**
 * A polyphonic subtractive synth built straight on Web Audio nodes (one small graph per note) so it can do what Tone's
 * PolySynth can't cheaply: stacked, detuned and panned unison layers (the supersaw), pitch-ratio layers (octave / bell
 * partials), filter envelope with key tracking, a patch LFO and a proper modern FX tail (drive, chorus, width, delay, reverb,
 * shimmer). A patch is plain data (`Patch`), so the editor, the preset library and the save file all share one shape.
 */

export type Wave = "sawtooth" | "square" | "triangle" | "sine";

export interface Layer {
  wave: Wave;
  voices: number; // unison oscillators in this layer (1-9)
  spread: number; // cents between the outermost unison voices (they fan out symmetrically, and across the stereo field)
  ratio: number; // pitch multiplier: 0.5 = octave down, 2 = octave up, 2.76 = inharmonic (bells)
  level: number; // 0..1
}
export interface Env {
  a: number;
  d: number;
  s: number;
  r: number;
}
export interface Patch {
  layers: Layer[];
  noise: number; // 0..1 breath / air
  filter: { type: "lowpass" | "highpass" | "bandpass"; cutoff: number; res: number; env: number; keytrack: number }; // env = octaves the filter envelope opens
  amp: Env;
  fenv: Env; // s is the fraction of the envelope amount that is held
  lfo: { rate: number; pitch: number; filter: number }; // pitch / filter depth in cents
  fx: { drive: number; chorus: number; width: number; delay: number; delayTime: number; reverb: number; decay: number; shimmer: number };
  fxOff?: ("drive" | "chorus" | "delay" | "reverb" | "shimmer")[]; // effects switched off (their amount is kept)
  vol: number; // dB trim
}

const L = (wave: Wave, voices: number, spread: number, level = 1, ratio = 1): Layer => ({ wave, voices, spread, ratio, level });
/** Every factory patch starts with its own effects OFF (0 / neutral width): reverb, delay and the rest are added from the mixer's sends. */
const FX0 = { drive: 0, chorus: 0, width: 0.5, delay: 0, delayTime: 0.28, reverb: 0, decay: 2.5, shimmer: 0 };

function patch(p: Partial<Patch> & { layers: Layer[] }): Patch {
  return {
    noise: 0,
    filter: { type: "lowpass", cutoff: 4000, res: 0.7, env: 0, keytrack: 0.5 },
    amp: { a: 0.01, d: 0.3, s: 0.8, r: 0.3 },
    fenv: { a: 0.01, d: 0.4, s: 0.3, r: 0.3 },
    lfo: { rate: 5, pitch: 0, filter: 0 },
    vol: 0,
    ...p,
    fx: { ...FX0, ...p.fx },
  };
}

/** The factory library: modern pop / guitarist-producer sounds. Names are what the preset menu shows. */
export const PATCHES: Record<string, Patch> = {
  // -- saws & leads
  "Supersaw Chords": patch({
    layers: [L("sawtooth", 7, 26), L("sawtooth", 1, 0, 0.45, 0.5)],
    filter: { type: "lowpass", cutoff: 3200, res: 0.9, env: 1.3, keytrack: 0.6 },
    amp: { a: 0.012, d: 0.5, s: 0.8, r: 0.5 }, fenv: { a: 0.01, d: 0.55, s: 0.35, r: 0.4 }, vol: -3,
  }),
  "Supersaw Lead": patch({
    layers: [L("sawtooth", 5, 16), L("square", 1, 0, 0.22)],
    filter: { type: "lowpass", cutoff: 4800, res: 1.2, env: 1, keytrack: 0.7 },
    amp: { a: 0.006, d: 0.2, s: 0.85, r: 0.22 }, lfo: { rate: 5.6, pitch: 14, filter: 0 }, vol: -3,
  }),
  "Modern Lead": patch({
    layers: [L("sawtooth", 3, 9), L("square", 2, 5, 0.3)],
    filter: { type: "lowpass", cutoff: 5600, res: 0.9, env: 0.8, keytrack: 0.8 },
    amp: { a: 0.01, d: 0.25, s: 0.8, r: 0.25 }, lfo: { rate: 5.8, pitch: 20, filter: 0 },
  }),
  "Pop Saw Pluck": patch({
    layers: [L("sawtooth", 3, 11), L("square", 1, 0, 0.3, 2)],
    filter: { type: "lowpass", cutoff: 1500, res: 1.1, env: 3, keytrack: 0.7 },
    amp: { a: 0.003, d: 0.38, s: 0, r: 0.25 }, fenv: { a: 0.003, d: 0.28, s: 0, r: 0.2 },
  }),
  "Arp Square": patch({
    layers: [L("square", 2, 6), L("sawtooth", 1, 0, 0.2, 2)],
    filter: { type: "lowpass", cutoff: 2200, res: 1, env: 2.4, keytrack: 0.6 },
    amp: { a: 0.002, d: 0.22, s: 0, r: 0.12 }, fenv: { a: 0.002, d: 0.2, s: 0, r: 0.1 },
  }),
  // -- riff leads: dry, fast, punchy, built to cut through a mix (no FX; add space in the mixer if wanted)
  // Fitted to the keyboard part of the "How To Make A Riff" clip (spectrum / envelope measurements of its first 25 s; approximate, by numbers not by ear):
  // chords = dark, odd-harmonic-only (3rd harmonic ~ -27 dB), 16th-note stabs that decay to ~50% in 100 ms, with a resonant ~1.1 kHz peak on each hit;
  // melody = two square voices ~30 cents apart, odd harmonics strong (3rd -10 dB, 5th -7 dB), clean and dry.
  "Goose Chords": patch({
    layers: [L("square", 2, 10), L("triangle", 1, 0, 0.35), L("sawtooth", 1, 0, 0.12)],
    filter: { type: "lowpass", cutoff: 560, res: 2.4, env: 1.7, keytrack: 0.25 },
    amp: { a: 0.006, d: 0.16, s: 0.4, r: 0.1 }, fenv: { a: 0.004, d: 0.1, s: 0.08, r: 0.08 }, vol: -2,
  }),
  "Goose Lead": patch({
    layers: [L("square", 2, 18), L("triangle", 1, 0, 0.5)],
    filter: { type: "lowpass", cutoff: 2100, res: 1.2, env: 0.9, keytrack: 0.65 },
    amp: { a: 0.006, d: 0.2, s: 0.85, r: 0.08 }, fenv: { a: 0.005, d: 0.16, s: 0.35, r: 0.1 }, vol: -2,
  }),
  "Honk Lead": patch({ // nasal, vowel-like "wah" on every note: the filter snaps open then settles on a resonant peak
    layers: [L("square", 2, 5), L("sawtooth", 1, 0, 0.45)],
    filter: { type: "lowpass", cutoff: 900, res: 2.6, env: 2.6, keytrack: 0.75 },
    amp: { a: 0.003, d: 0.15, s: 0.9, r: 0.05 }, fenv: { a: 0.012, d: 0.16, s: 0.3, r: 0.1 }, vol: -2,
  }),
  "Buzz Honk": patch({ // narrower, buzzier and more throaty: band-passed saws with a fast wobble
    layers: [L("sawtooth", 2, 7), L("square", 1, 0, 0.5, 0.5)],
    filter: { type: "bandpass", cutoff: 1100, res: 0.85, env: 1.4, keytrack: 0.8 },
    amp: { a: 0.002, d: 0.12, s: 0.92, r: 0.04 }, fenv: { a: 0.01, d: 0.12, s: 0.45, r: 0.08 },
    lfo: { rate: 6.5, pitch: 0, filter: 380 }, vol: 1,
  }),
  "Riff Square": patch({ // plain hard square: tight, bright, almost no release
    layers: [L("square", 2, 4)],
    filter: { type: "lowpass", cutoff: 3200, res: 1.2, env: 1.6, keytrack: 0.8 },
    amp: { a: 0.002, d: 0.1, s: 0.95, r: 0.035 }, fenv: { a: 0.002, d: 0.12, s: 0.35, r: 0.06 }, vol: -2,
  }),
  "Zap Pluck": patch({ // very short filter "pew": good for fast tapped runs
    layers: [L("sawtooth", 2, 8), L("square", 1, 0, 0.35, 2)],
    filter: { type: "lowpass", cutoff: 500, res: 1.8, env: 4, keytrack: 0.8 },
    amp: { a: 0.002, d: 0.22, s: 0.15, r: 0.06 }, fenv: { a: 0.002, d: 0.11, s: 0, r: 0.05 },
  }),
  "Screech Lead": patch({ // saw + a fifth above, hard resonance: sync-lead style, cuts through anything
    layers: [L("sawtooth", 2, 10), L("sawtooth", 1, 0, 0.5, 1.5)],
    filter: { type: "lowpass", cutoff: 2600, res: 2, env: 1.8, keytrack: 0.9 },
    amp: { a: 0.003, d: 0.14, s: 0.9, r: 0.05 }, fenv: { a: 0.004, d: 0.2, s: 0.4, r: 0.08 },
    lfo: { rate: 6, pitch: 12, filter: 0 }, vol: -3,
  }),
  "Talk Lead": patch({ // slow-ish vowel sweep (talk-box feel): the band-pass breathes with the LFO
    layers: [L("sawtooth", 3, 9)],
    filter: { type: "bandpass", cutoff: 1400, res: 0.7, env: 0.6, keytrack: 0.7 },
    amp: { a: 0.004, d: 0.2, s: 0.9, r: 0.07 }, lfo: { rate: 3.2, pitch: 0, filter: 700 }, vol: 1,
  }),
  "Mono Fat": patch({ // thick saw lead, a bit of pitch wobble, no frills
    layers: [L("sawtooth", 3, 12), L("sawtooth", 1, 0, 0.5, 0.5)],
    filter: { type: "lowpass", cutoff: 3800, res: 0.9, env: 1.2, keytrack: 0.85 },
    amp: { a: 0.003, d: 0.15, s: 0.9, r: 0.06 }, lfo: { rate: 5.5, pitch: 8, filter: 0 }, vol: -3,
  }),
  // -- pads & textures
  "Glass Pad": patch({
    layers: [L("triangle", 4, 9), L("sine", 1, 0, 0.3, 2), L("sine", 1, 0, 0.12, 4)],
    filter: { type: "lowpass", cutoff: 7500, res: 0.4, env: 0.4, keytrack: 0.5 },
    amp: { a: 0.7, d: 1, s: 0.85, r: 1.7 }, fenv: { a: 0.6, d: 1, s: 0.6, r: 1 },
  }),
  "Shimmer Pad": patch({
    layers: [L("sawtooth", 5, 14), L("triangle", 1, 0, 0.35, 2)],
    filter: { type: "lowpass", cutoff: 2300, res: 0.5, env: 0.7, keytrack: 0.5 },
    amp: { a: 1.1, d: 1, s: 0.85, r: 2.4 }, fenv: { a: 1.2, d: 1.2, s: 0.6, r: 1.5 }, vol: -2,
  }),
  "Warm Analog Pad": patch({
    layers: [L("sawtooth", 4, 12), L("square", 2, 6, 0.35)],
    filter: { type: "lowpass", cutoff: 1500, res: 0.6, env: 0.5, keytrack: 0.5 },
    amp: { a: 0.9, d: 1, s: 0.85, r: 1.8 }, lfo: { rate: 0.25, pitch: 0, filter: 160 },
  }),
  "Cloud Pad": patch({
    layers: [L("triangle", 5, 18), L("sine", 1, 0, 0.35, 0.5)],
    filter: { type: "lowpass", cutoff: 3000, res: 0.3, env: 0.2, keytrack: 0.4 },
    amp: { a: 1.6, d: 1.2, s: 0.9, r: 3 }, lfo: { rate: 0.18, pitch: 6, filter: 250 },
  }),
  "Dark Drone": patch({
    layers: [L("sawtooth", 4, 18), L("sawtooth", 2, 8, 0.8, 0.5)],
    filter: { type: "lowpass", cutoff: 650, res: 1, env: 0.4, keytrack: 0.3 },
    amp: { a: 2, d: 1, s: 0.9, r: 3 }, lfo: { rate: 0.12, pitch: 0, filter: 500 },
  }),
  "Cinematic Swell": patch({
    layers: [L("sawtooth", 6, 25), L("triangle", 1, 0, 0.4, 0.5)],
    filter: { type: "lowpass", cutoff: 800, res: 0.8, env: 3, keytrack: 0.4 },
    amp: { a: 3, d: 1.5, s: 0.85, r: 2.5 }, fenv: { a: 3.5, d: 2, s: 0.6, r: 2 },
  }),
  "Ambient Texture": patch({
    layers: [L("triangle", 3, 20), L("sine", 1, 0, 0.2, 3)],
    noise: 0.04,
    filter: { type: "lowpass", cutoff: 2600, res: 0.5, env: 0.3, keytrack: 0.4 },
    amp: { a: 2, d: 1, s: 0.9, r: 3 }, lfo: { rate: 0.18, pitch: 8, filter: 400 },
  }),
  "Vox Pad": patch({
    layers: [L("sawtooth", 4, 10)],
    noise: 0.02,
    filter: { type: "bandpass", cutoff: 1100, res: 1.4, env: 0.3, keytrack: 0.5 },
    amp: { a: 0.6, d: 0.8, s: 0.9, r: 1.2 }, lfo: { rate: 4.8, pitch: 10, filter: 120 }, vol: 2,
  }),
  "Soft Strings": patch({
    layers: [L("sawtooth", 6, 15)],
    filter: { type: "lowpass", cutoff: 3000, res: 0.4, env: 0.3, keytrack: 0.6 },
    amp: { a: 0.5, d: 0.6, s: 0.9, r: 0.8 }, lfo: { rate: 5.2, pitch: 6, filter: 0 },
  }),
  "Analog Brass": patch({
    layers: [L("sawtooth", 3, 8)],
    filter: { type: "lowpass", cutoff: 1600, res: 0.8, env: 2, keytrack: 0.7 },
    amp: { a: 0.05, d: 0.3, s: 0.85, r: 0.2 }, fenv: { a: 0.08, d: 0.3, s: 0.6, r: 0.2 },
  }),
  // -- keys & bells
  "Soft Rhodes": patch({
    layers: [L("sine", 1, 0, 1), L("sine", 1, 0, 0.22, 2), L("triangle", 2, 3, 0.25)],
    filter: { type: "lowpass", cutoff: 3200, res: 0.6, env: 1.4, keytrack: 0.7 },
    amp: { a: 0.004, d: 1.4, s: 0.25, r: 0.5 }, fenv: { a: 0.004, d: 0.5, s: 0.2, r: 0.4 },
  }),
  "Wurli Drive": patch({
    layers: [L("square", 2, 3, 0.55), L("triangle", 1, 0, 0.6)],
    filter: { type: "lowpass", cutoff: 2600, res: 0.9, env: 1.2, keytrack: 0.7 },
    amp: { a: 0.004, d: 0.9, s: 0.3, r: 0.35 },
  }),
  "Lofi Keys": patch({
    layers: [L("triangle", 2, 6), L("sine", 1, 0, 0.3, 2)],
    noise: 0.015,
    filter: { type: "lowpass", cutoff: 1800, res: 0.5, env: 0.8, keytrack: 0.5 },
    amp: { a: 0.01, d: 1, s: 0.35, r: 0.5 }, lfo: { rate: 0.7, pitch: 14, filter: 0 },
  }),
  "Glass Bell": patch({
    layers: [L("sine", 1, 0, 1), L("sine", 1, 0, 0.35, 2.76), L("sine", 1, 0, 0.18, 5.4)],
    filter: { type: "lowpass", cutoff: 9000, res: 0.3, env: 0, keytrack: 0.8 },
    amp: { a: 0.002, d: 2.2, s: 0, r: 1.2 },
  }),
  // -- bass
  "Sub Bass": patch({
    layers: [L("sine", 1, 0, 1), L("triangle", 1, 0, 0.35)],
    filter: { type: "lowpass", cutoff: 420, res: 0.5, env: 0.5, keytrack: 0.3 },
    amp: { a: 0.006, d: 0.3, s: 0.9, r: 0.14 }, vol: 1,
  }),
  "Reese Bass": patch({
    layers: [L("sawtooth", 2, 20), L("sine", 1, 0, 0.7, 0.5)],
    filter: { type: "lowpass", cutoff: 700, res: 1.5, env: 0.8, keytrack: 0.4 },
    amp: { a: 0.01, d: 0.3, s: 0.9, r: 0.18 }, lfo: { rate: 0.4, pitch: 0, filter: 400 },
  }),
};

export const PATCH_NAMES = Object.keys(PATCHES);

/** The preset browser's categories (every factory patch is in exactly one). */
export const PATCH_GROUPS: [string, string[]][] = [
  ["Riff leads", ["Goose Chords", "Goose Lead", "Buzz Honk", "Honk Lead", "Riff Square", "Zap Pluck", "Screech Lead", "Talk Lead", "Mono Fat"]],
  ["Leads", ["Supersaw Lead", "Modern Lead", "Arp Square"]],
  ["Chords & plucks", ["Supersaw Chords", "Pop Saw Pluck"]],
  ["Pads", ["Glass Pad", "Shimmer Pad", "Warm Analog Pad", "Cloud Pad", "Vox Pad"]],
  ["Textures", ["Dark Drone", "Cinematic Swell", "Ambient Texture"]],
  ["Keys & bells", ["Soft Rhodes", "Wurli Drive", "Lofi Keys", "Glass Bell"]],
  ["Strings & brass", ["Soft Strings", "Analog Brass"]],
  ["Bass", ["Sub Bass", "Reese Bass"]],
];

export const clonePatch = (p: Patch): Patch => JSON.parse(JSON.stringify(p));

// ---- voice ------------------------------------------------------------------------------------

export interface SynthVoice {
  trigger(pitch: number, dur: number, vel: number, time: number): void;
  /** Start a note now and keep it sounding until the returned function is called (the keyboard player). */
  hold(pitch: number, vel: number): () => void;
  silence(): void;
  dispose(): void;
  /** Apply an edited patch live (FX amounts and oscillator / filter / envelope values take effect on the next note). */
  setPatch(p: Patch): void;
  /** Play without chorus / delay / reverb (and shimmer, which hangs off the reverb). */
  setDry(dry: boolean): void;
}

interface Playing {
  stop: (at: number) => void;
  /** Let go: the amp / filter envelopes enter their release stage at `at`. */
  release: (at: number) => void;
}

let noiseBuf: AudioBuffer | null = null;
const noiseBuffer = (ctx: BaseAudioContext) => {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return (noiseBuf = b);
};

const MAX_VOICES = 36;

export async function createPatchVoice(initial: Patch, out: Tone.ToneAudioNode): Promise<SynthVoice> {
  const ctx = Tone.getContext().rawContext as AudioContext;
  let cfg = clonePatch(initial);

  // ---- FX tail: drive -> chorus -> width -> delay -> reverb (+ shimmer send) -> out ----
  const head = new Tone.Gain(1);
  const drive = new Tone.Distortion({ distortion: 0.4, wet: cfg.fx.drive });
  const chorus = new Tone.Chorus({ frequency: 0.9, delayTime: 3.5, depth: 0.6, wet: cfg.fx.chorus }).start();
  const widener = new Tone.StereoWidener(cfg.fx.width);
  const delay = new Tone.FeedbackDelay({ delayTime: cfg.fx.delayTime, feedback: 0.38, wet: cfg.fx.delay });
  const reverb = new Tone.Reverb({ decay: cfg.fx.decay, wet: cfg.fx.reverb });
  const trim = new Tone.Gain(Math.pow(10, cfg.vol / 20));
  head.chain(drive, chorus, widener, delay, reverb, trim, out);
  await reverb.ready;
  let dry = false;
  const on = (k: NonNullable<Patch["fxOff"]>[number]) => !cfg.fxOff?.includes(k);
  const rewire = () => {
    head.disconnect();
    [drive, chorus, widener, delay, reverb].forEach((n) => n.disconnect());
    if (dry) head.chain(drive, widener, trim, out);
    else head.chain(drive, chorus, widener, delay, reverb, trim, out);
    if (shimmer) reverb.connect(shimmer.ps);
  };
  const applyFx = () => {
    drive.wet.value = on("drive") ? cfg.fx.drive : 0;
    chorus.wet.value = on("chorus") ? cfg.fx.chorus : 0;
    delay.wet.value = on("delay") ? cfg.fx.delay : 0;
    reverb.wet.value = on("reverb") ? cfg.fx.reverb : 0;
    if (shimmer) shimmer.g.gain.value = on("shimmer") ? cfg.fx.shimmer : 0;
  };
  let shimmer: { ps: Tone.PitchShift; g: Tone.Gain } | null = null;
  const ensureShimmer = () => {
    if (shimmer || cfg.fx.shimmer <= 0) return;
    const ps = new Tone.PitchShift({ pitch: 12, windowSize: 0.1, wet: 1 });
    const g = new Tone.Gain(cfg.fx.shimmer);
    reverb.connect(ps);
    ps.connect(g);
    g.connect(out);
    shimmer = { ps, g };
    applyFx();
  };
  ensureShimmer();
  applyFx();

  // one patch-wide LFO; each note taps it into its oscillators' / filter's detune
  const lfo = ctx.createOscillator();
  lfo.type = "sine";
  lfo.frequency.value = cfg.lfo.rate;
  const lfoPitch = ctx.createGain();
  const lfoFilt = ctx.createGain();
  lfoPitch.gain.value = cfg.lfo.pitch;
  lfoFilt.gain.value = cfg.lfo.filter;
  lfo.connect(lfoPitch);
  lfo.connect(lfoFilt);
  lfo.start();

  const active: Playing[] = [];

  const trigger = (pitch: number, dur: number, vel: number, time: number): Playing => {
    const p = cfg;
    const now = ctx.currentTime;
    const t0 = Math.max(time, now);
    const f0 = 440 * Math.pow(2, (pitch - 69) / 12);
    const v = Math.max(0.05, vel / 127);
    const tEnd = t0 + Math.max(dur, p.amp.a + 0.005, 0.03);
    const tStop = tEnd + p.amp.r * 2 + 0.1;

    // steal the oldest voice if the polyphony budget is exhausted
    while (active.length >= MAX_VOICES) active.shift()?.stop(t0);

    const amp = ctx.createGain();
    const filt = ctx.createBiquadFilter();
    filt.type = p.filter.type;
    filt.Q.value = p.filter.res * 4;
    const peak = 0.4 * (0.35 + 0.65 * v);
    amp.gain.setValueAtTime(0, t0);
    amp.gain.linearRampToValueAtTime(peak, t0 + Math.max(0.002, p.amp.a));
    amp.gain.setTargetAtTime(peak * p.amp.s, t0 + p.amp.a, Math.max(0.01, p.amp.d / 3));
    amp.gain.setTargetAtTime(0, tEnd, Math.max(0.01, p.amp.r / 3));

    const base = Math.min(18000, Math.max(30, p.filter.cutoff * Math.pow(f0 / 261.63, p.filter.keytrack)));
    const open = Math.min(18000, base * Math.pow(2, p.filter.env * (0.5 + 0.5 * v)));
    const hold = Math.min(18000, base * Math.pow(2, p.filter.env * (0.5 + 0.5 * v) * p.fenv.s));
    filt.frequency.setValueAtTime(base, t0);
    if (p.filter.env > 0) {
      filt.frequency.exponentialRampToValueAtTime(open, t0 + Math.max(0.003, p.fenv.a));
      filt.frequency.setTargetAtTime(hold, t0 + p.fenv.a, Math.max(0.01, p.fenv.d / 3));
      filt.frequency.setTargetAtTime(base, tEnd, Math.max(0.01, p.fenv.r / 3));
    }
    filt.connect(amp);
    Tone.connect(amp, head);

    const oscs: (OscillatorNode | AudioBufferSourceNode)[] = [];
    const nodes: AudioNode[] = [filt, amp];
    for (const layer of p.layers) {
      const n = Math.max(1, Math.min(9, Math.round(layer.voices)));
      const g = layer.level / Math.sqrt(n);
      for (let k = 0; k < n; k++) {
        const o = ctx.createOscillator();
        o.type = layer.wave;
        const off = n === 1 ? 0 : (k / (n - 1) - 0.5) * 2; // -1..1 across the unison stack
        o.frequency.value = f0 * layer.ratio * Math.pow(2, (off * layer.spread) / 1200);
        o.detune.value = 0;
        // each voice starts at a different phase offset in time, which stops the stack from phasing in unison
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = g;
        o.connect(voiceGain);
        if (n > 1 && "createStereoPanner" in ctx) {
          const pan = ctx.createStereoPanner();
          pan.pan.value = off * 0.8;
          voiceGain.connect(pan);
          pan.connect(filt);
          nodes.push(pan);
        } else voiceGain.connect(filt);
        if (p.lfo.pitch > 0) lfoPitch.connect(o.detune);
        o.start(t0);
        o.stop(tStop);
        oscs.push(o);
        nodes.push(voiceGain);
      }
    }
    if (p.noise > 0) {
      const ns = ctx.createBufferSource();
      ns.buffer = noiseBuffer(ctx);
      ns.loop = true;
      const ng = ctx.createGain();
      ng.gain.value = p.noise * 0.5;
      ns.connect(ng);
      ng.connect(filt);
      ns.start(t0);
      ns.stop(tStop);
      oscs.push(ns);
      nodes.push(ng);
    }
    if (p.lfo.filter > 0) lfoFilt.connect(filt.detune);

    const me: Playing = {
      release: (at) => {
        try {
          const a = Math.max(at, ctx.currentTime);
          const cur = amp.gain.value;
          amp.gain.cancelScheduledValues(a);
          amp.gain.setValueAtTime(cur, a);
          amp.gain.setTargetAtTime(0, a, Math.max(0.01, p.amp.r / 3));
          if (p.filter.env > 0) {
            const fc = filt.frequency.value;
            filt.frequency.cancelScheduledValues(a);
            filt.frequency.setValueAtTime(fc, a);
            filt.frequency.setTargetAtTime(base, a, Math.max(0.01, p.fenv.r / 3));
          }
          oscs.forEach((o) => o.stop(a + p.amp.r * 2 + 0.1));
        } catch {
          /* already stopped */
        }
      },
      stop: (at) => {
        try {
          amp.gain.cancelScheduledValues(at);
          amp.gain.setTargetAtTime(0, at, 0.02);
          oscs.forEach((o) => o.stop(at + 0.15));
        } catch {
          /* already stopped */
        }
      },
    };
    active.push(me);
    oscs[0].onended = () => {
      const i = active.indexOf(me);
      if (i >= 0) active.splice(i, 1);
      try {
        if (p.lfo.filter > 0) lfoFilt.disconnect(filt.detune);
      } catch {
        /* not connected */
      }
      for (const o of oscs) {
        try {
          if (o instanceof OscillatorNode && p.lfo.pitch > 0) lfoPitch.disconnect(o.detune);
          o.disconnect();
        } catch {
          /* gone */
        }
      }
      nodes.forEach((n) => {
        try {
          n.disconnect();
        } catch {
          /* gone */
        }
      });
    };
    return me;
  };

  return {
    trigger: (pitch, dur, vel, time) => void trigger(pitch, dur, vel, time),
    hold: (pitch, vel) => {
      const me = trigger(pitch, 3600, vel, ctx.currentTime);
      return () => me.release(ctx.currentTime);
    },
    silence: () => {
      const t = ctx.currentTime;
      active.splice(0).forEach((a) => a.stop(t));
    },
    setPatch: (p) => {
      const prev = cfg;
      cfg = clonePatch(p);
      widener.width.value = cfg.fx.width;
      delay.delayTime.value = cfg.fx.delayTime;
      if (cfg.fx.decay !== prev.fx.decay) reverb.decay = cfg.fx.decay;
      trim.gain.value = Math.pow(10, cfg.vol / 20);
      lfo.frequency.value = cfg.lfo.rate;
      lfoPitch.gain.value = cfg.lfo.pitch;
      lfoFilt.gain.value = cfg.lfo.filter;
      ensureShimmer();
      applyFx();
    },
    setDry: (d) => {
      if (d === dry) return;
      dry = d;
      rewire();
    },
    dispose: () => {
      active.splice(0).forEach((a) => a.stop(ctx.currentTime));
      try {
        lfo.stop();
        lfo.disconnect();
        lfoPitch.disconnect();
        lfoFilt.disconnect();
      } catch {
        /* already stopped */
      }
      [head, drive, chorus, widener, delay, reverb, trim].forEach((n) => n.dispose());
      if (shimmer) {
        shimmer.ps.dispose();
        shimmer.g.dispose();
      }
    },
  };
}
