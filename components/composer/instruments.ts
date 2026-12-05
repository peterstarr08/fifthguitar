import * as Tone from "tone";
import { DRUM_CANON, GM_PADS, padFor, type DrumTweak, type Pad, type TrackKind } from "./model";
import { loadPitchVoice, type Articulation } from "./sampler";
import { SAMPLE_KIT_NAMES, isSampleKit, loadDrumKit, type DrumSampleRef } from "./drumsampler";
import { PATCHES, PATCH_NAMES, createPatchVoice, type Patch } from "./synth";

export interface Voice {
  /** Play a note at an absolute AudioContext time (seconds). `art` (bend / slide / vibrato) is honoured only when `bendable`. */
  trigger(pitch: number, dur: number, vel: number, time: number, art?: Articulation): void;
  /** Start a note now and keep it sounding until the returned function is called (the keyboard player). */
  hold?(pitch: number, vel: number): () => void;
  /** A dead (muted, x) note: a percussive sound with no sustained pitch. Voices without it fall back to a very short tick. */
  dead?(pitch: number, vel: number, time: number): void;
  /** True when the voice can change pitch within a note (the sampled guitars and basses). */
  bendable?: boolean;
  /** Synth-engine voices: apply an edited patch live. */
  setPatch?(p: Patch): void;
  /** Drop the sound's own time-based effects (reverb / delay / chorus) so it plays dry; tone-shaping (cabinet, drive) stays. */
  setDry?(dry: boolean): void;
  /** Drum voices: per-drum tune / decay / level / cymbal layers, applied from the next hit. */
  setDrums?(d: Record<number, DrumTweak>): void;
  /** Drum voices: the rack's note -> sound pads. */
  setPads?(pads: Pad[]): void;
  /** Sampled drum kits: replace single drums with the user's own files (key = drum pitch). */
  setDrumSamples?(m: Record<number, DrumSampleRef>): void | Promise<unknown>;
  /** Cut anything still sounding (used on stop). */
  silence(): void;
  dispose(): void;
}

/** Sampled General MIDI instruments offered on synth tracks (preset name -> MusyngKite soundfont name). */
const SF_KEYS: Record<string, string> = {
  "Grand Piano": "acoustic_grand_piano",
  "Bright Piano": "bright_acoustic_piano",
  "Rhodes (sampled)": "electric_piano_1",
  "Strings": "string_ensemble_1",
  "Slow Strings": "string_ensemble_2",
  "Pizzicato": "pizzicato_strings",
  "Cello": "cello",
  "Violin": "violin",
  "Harp": "orchestral_harp",
  "Brass": "brass_section",
  "Trumpet": "trumpet",
  "Trombone": "trombone",
  "French Horn": "french_horn",
  "Sax": "alto_sax",
  "Flute": "flute",
  "Clarinet": "clarinet",
  "Choir": "choir_aahs",
  "Vibraphone": "vibraphone",
  "Marimba": "marimba",
  "Church Organ": "church_organ",
  "Accordion": "accordion",
  "Harmonica": "harmonica",
  // pads / textures / leads from the same soundfont (dated next to a real wavetable synth, but free and instant)
  "New Age Pad": "pad_1_new_age",
  "Warm Pad (GM)": "pad_2_warm",
  "Polysynth Pad": "pad_3_polysynth",
  "Choir Pad": "pad_4_choir",
  "Bowed Pad": "pad_5_bowed",
  "Halo Pad": "pad_7_halo",
  "Sweep Pad": "pad_8_sweep",
  "Atmosphere": "fx_4_atmosphere",
  "Crystal": "fx_3_crystal",
  "Echoes": "fx_7_echoes",
  "Brightness": "fx_5_brightness",
  "Synth Strings": "synth_strings_1",
  "Synth Brass": "synth_brass_1",
  "Saw Lead (GM)": "lead_2_sawtooth",
  "Charang Lead": "lead_5_charang",
  "Voice Lead": "lead_6_voice",
};

export const PRESETS: Record<TrackKind, string[]> = {
  guitar: ["Clean Electric", "Nylon", "Steel", "Jazz Clean", "Overdrive", "Distortion", "Muted"],
  synth: [...PATCH_NAMES, "Trap Pluck", "Trap Bell", "Glass Keys", "Warm Keys", "Retro Lead", "Dark Pad", "Lush Pad", "Pop Lead", "Supersaw", "Electric Piano", "Organ", "Arp Pluck", ...Object.keys(SF_KEYS)],
  bass: ["808 Sub", "Sub Bass", "Reese Bass", "Finger", "Pick", "Synth Bass", "Slap"],
  drums: ["Trap Kit", "Boom Bap Kit", ...SAMPLE_KIT_NAMES],
  none: [],
};

/** Reverb / delay / chorus: the "space" a preset adds on its own (what the Built-in FX switch removes). */
export const isSpace = (n: Tone.ToneAudioNode) => n instanceof Tone.Reverb || n instanceof Tone.FeedbackDelay || n instanceof Tone.Chorus;

/** (Re)connect head -> fx -> out, leaving the space effects out when `dry`. */
function wireFx(head: Tone.ToneAudioNode, fx: Tone.ToneAudioNode[], out: Tone.ToneAudioNode, dry: boolean) {
  head.disconnect();
  fx.forEach((n) => n.disconnect());
  head.chain(...(dry ? fx.filter((n) => !isSpace(n)) : fx), out);
}

const midiToHz = (p: number) => 440 * Math.pow(2, (p - 69) / 12);

// ---- sampled (General MIDI soundfont) instruments -------------------------------------------

const SF: Record<string, string> = {
  "Clean Electric": "electric_guitar_clean",
  Nylon: "acoustic_guitar_nylon",
  Steel: "acoustic_guitar_steel",
  "Jazz Clean": "electric_guitar_jazz",
  Overdrive: "overdriven_guitar",
  Distortion: "distortion_guitar",
  Muted: "electric_guitar_muted",
  Finger: "electric_bass_finger",
  Pick: "electric_bass_pick",
  "Synth Bass": "synth_bass_1",
  Slap: "slap_bass_1",
  ...SF_KEYS,
};

/** The General MIDI soundfonts a sampled sound can come from (same instrument names in each; the first is the default). */
export const SOUND_KITS: { id: string; label: string }[] = [
  { id: "MusyngKite", label: "Musyng" },
  { id: "FluidR3_GM", label: "Fluid" },
  { id: "FatBoy", label: "FatBoy" },
];
/** True when the preset plays soundfont samples (so the kit choice means something). */
export const usesSamples = (kind: TrackKind, preset: string) => kind !== "drums" && kind !== "none" && !!SF[preset] && !PATCHES[preset] && preset !== "808 Sub";

/** Insert FX per guitar preset: the chorus + short delay + plate is the glassy Polyphia-style clean. */
async function guitarFx(preset: string): Promise<Tone.ToneAudioNode[]> {
  const rev = (decay: number, wet: number) => new Tone.Reverb({ decay, wet });
  let fx: (Tone.ToneAudioNode & { ready?: Promise<unknown> })[];
  switch (preset) {
    case "Clean Electric":
    case "Jazz Clean":
      fx = [
        new Tone.Chorus({ frequency: 1.6, delayTime: 3.5, depth: 0.6, wet: 0.45 }).start(),
        new Tone.FeedbackDelay({ delayTime: "8n.", feedback: 0.25, wet: 0.16 }),
        rev(1.8, 0.2),
      ];
      break;
    case "Overdrive":
    case "Distortion":
      // The GM samples are already distorted, so this is the cabinet, not more gain: a speaker has no output above
      // ~5 kHz or below ~80 Hz, and that roll-off is what removes the fizz and makes it sound miked rather than raw.
      fx = [
        ...(preset === "Distortion" ? [new Tone.Distortion({ distortion: 0.25, wet: 0.3 })] : []),
        new Tone.Filter({ type: "highpass", frequency: 85, rolloff: -12 }),
        new Tone.Filter({ type: "peaking", frequency: 115, Q: 1, gain: 2.5 }), // open-back cabinet thump
        new Tone.Filter({ type: "peaking", frequency: 900, Q: 0.8, gain: 2.5 }),
        new Tone.Filter({ type: "peaking", frequency: 2600, Q: 1.3, gain: 2.5 }), // speaker presence peak
        new Tone.Filter({ type: "lowpass", frequency: 5000, rolloff: -24 }),
        rev(1.0, 0.1),
      ];
      break;
    default:
      fx = [rev(1.4, 0.15)];
  }
  await Promise.all(fx.map((n) => (n as { ready?: Promise<unknown> }).ready));
  return fx;
}

async function sampled(preset: string, kind: TrackKind, out: Tone.ToneAudioNode, kit?: string): Promise<Voice> {
  const head = new Tone.Gain(1);
  const fx = kind === "guitar" ? await guitarFx(preset) : [];
  head.chain(...fx, out);
  let dry = false;

  // keep downloaded samples in the browser cache so the second visit (and offline use) is instant
  // a kit that fails to download falls back to the default one before the plain-synth fallback kicks in
  const sf = await loadPitchVoice(SF[preset], head, "fifthguitar-samples", kit).catch(() => loadPitchVoice(SF[preset], head, "fifthguitar-samples"));
  return {
    bendable: true,
    setDry: (d) => {
      if (d === dry) return;
      dry = d;
      wireFx(head, fx, out, dry);
    },
    trigger: (pitch, dur, vel, time, art) => void sf.play(pitch, dur, vel, time, art),
    hold: (pitch, vel) => sf.play(pitch, 600, vel, Tone.getContext().currentTime),
    dead: (pitch, vel, time) => sf.dead(pitch, vel, time),
    silence: () => sf.stop(),
    dispose: () => {
      sf.dispose();
      head.dispose();
      fx.forEach((n) => n.dispose());
    },
  };
}

// ---- Tone-built synths ----------------------------------------------------------------------

interface PolyLike {
  triggerAttackRelease(n: number, d: number, t: number, v: number): void;
  triggerAttack(n: number, t: number, v: number): void;
  triggerRelease(n: number, t: number): void;
  releaseAll(): void;
  dispose(): void;
}

async function synthVoice(preset: string, out: Tone.ToneAudioNode): Promise<Voice> {
  const nodes: Tone.ToneAudioNode[] = [];
  const add = <T extends Tone.ToneAudioNode>(n: T) => (nodes.push(n), n);
  let synth: PolyLike;
  let fx: Tone.ToneAudioNode[] = [];
  const delay = (wet: number) => add(new Tone.FeedbackDelay({ delayTime: "8n", feedback: 0.3, wet }));
  const reverb = (decay: number, wet: number) => add(new Tone.Reverb({ decay, wet }));

  switch (preset) {
    case "Trap Bell":
      synth = new Tone.PolySynth(Tone.FMSynth, {
        harmonicity: 8, modulationIndex: 2,
        envelope: { attack: 0.002, decay: 1.2, sustain: 0, release: 0.8 },
        modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0, release: 0.5 },
      }) as unknown as PolyLike;
      fx = [reverb(2.5, 0.3), delay(0.15)];
      break;
    case "Dark Pad":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "fatsawtooth", count: 3, spread: 25 },
        envelope: { attack: 0.5, decay: 0.4, sustain: 0.8, release: 1.6 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(900, "lowpass")), reverb(3.5, 0.35)];
      break;
    case "Lush Pad":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "fatsawtooth", count: 3, spread: 35 },
        envelope: { attack: 0.8, decay: 0.5, sustain: 0.8, release: 2 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(2600, "lowpass")), add(new Tone.Chorus(2, 3, 0.7).start()), reverb(4, 0.4)];
      break;
    case "Pop Lead":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "sawtooth" },
        envelope: { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.25 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(4500, "lowpass")), delay(0.2), reverb(1.6, 0.15)];
      break;
    case "Supersaw":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "fatsawtooth", count: 5, spread: 40 },
        envelope: { attack: 0.02, decay: 0.3, sustain: 0.7, release: 0.5 },
      }) as unknown as PolyLike;
      fx = [reverb(2, 0.2)];
      break;
    case "Electric Piano":
      synth = new Tone.PolySynth(Tone.FMSynth, {
        harmonicity: 3, modulationIndex: 1.4,
        envelope: { attack: 0.005, decay: 1, sustain: 0.2, release: 0.6 },
        modulationEnvelope: { attack: 0.005, decay: 0.5, sustain: 0.1, release: 0.4 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Chorus(1.2, 2.5, 0.5).start()), reverb(1.8, 0.15)];
      break;
    case "Organ":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "custom", partials: [1, 0.8, 0.5, 0.4, 0.2, 0.1] },
        envelope: { attack: 0.01, decay: 0.05, sustain: 1, release: 0.08 },
      }) as unknown as PolyLike;
      fx = [reverb(1.5, 0.12)];
      break;
    case "Arp Pluck":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "triangle" },
        envelope: { attack: 0.002, decay: 0.2, sustain: 0, release: 0.1 },
      }) as unknown as PolyLike;
      fx = [delay(0.25), reverb(1.4, 0.15)];
      break;
    case "Glass Keys":
      synth = new Tone.PolySynth(Tone.FMSynth, {
        harmonicity: 3.5, modulationIndex: 6,
        envelope: { attack: 0.002, decay: 0.9, sustain: 0.05, release: 0.6 },
        modulationEnvelope: { attack: 0.002, decay: 0.3, sustain: 0, release: 0.4 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Chorus(1.4, 2.5, 0.5).start()), reverb(2.4, 0.28)];
      break;
    case "Warm Keys":
      synth = new Tone.PolySynth(Tone.AMSynth, {
        harmonicity: 2,
        envelope: { attack: 0.01, decay: 0.6, sustain: 0.25, release: 0.5 },
        modulation: { type: "sine" },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(3500, "lowpass")), add(new Tone.Chorus(1.1, 3, 0.6).start()), reverb(1.8, 0.2)];
      break;
    case "Retro Lead":
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "pulse", width: 0.3 },
        envelope: { attack: 0.01, decay: 0.15, sustain: 0.5, release: 0.2 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(5200, "lowpass")), delay(0.22), reverb(1.2, 0.12)];
      break;
    case "808 Sub":
      synth = new Tone.PolySynth(Tone.MembraneSynth, {
        pitchDecay: 0.025, octaves: 2,
        envelope: { attack: 0.003, decay: 1.1, sustain: 0.35, release: 0.35 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Distortion(0.2))];
      break;
    default: // Trap Pluck
      synth = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: "square" },
        envelope: { attack: 0.003, decay: 0.25, sustain: 0, release: 0.1 },
      }) as unknown as PolyLike;
      fx = [add(new Tone.Filter(3200, "lowpass")), delay(0.2), reverb(1.4, 0.15)];
  }
  await Promise.all(nodes.map((n) => (n as { ready?: Promise<unknown> }).ready));
  const head = synth as unknown as Tone.ToneAudioNode;
  head.chain(...fx, out);
  let dry = false;
  // dead note on a synth: a short band-passed noise tick centred on the note, like a muted key click
  const tickBp = new Tone.Filter({ type: "bandpass", frequency: 1500, Q: 1.5 }).connect(out);
  const tick = new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.001, decay: 0.05, sustain: 0 } }).connect(tickBp);
  nodes.push(tickBp, tick);
  let lastTick = -1;
  return {
    setDry: (d) => {
      if (d === dry) return;
      dry = d;
      wireFx(head, fx, out, dry);
    },
    dead(pitch, vel, time) {
      const t = time <= lastTick ? lastTick + 0.001 : time;
      lastTick = t;
      tickBp.frequency.setValueAtTime(Math.min(5000, Math.max(300, midiToHz(pitch) * 2)), t);
      try {
        tick.triggerAttackRelease(0.05, t, (vel / 127) * 0.8);
      } catch {
        /* a dropped tick beats a thrown scheduler */
      }
    },
    trigger: (pitch, dur, vel, time) => synth.triggerAttackRelease(midiToHz(pitch), Math.max(dur, 0.03), time, vel / 127),
    hold: (pitch, vel) => {
      const hz = midiToHz(pitch);
      synth.triggerAttack(hz, Tone.getContext().currentTime + 0.005, vel / 127);
      return () => synth.triggerRelease(hz, Tone.getContext().currentTime);
    },
    silence: () => synth.releaseAll(),
    dispose: () => {
      synth.dispose();
      nodes.forEach((n) => n.dispose());
    },
  };
}

// ---- synthesised drum kits (no downloads, instant) ------------------------------------------

/** Where each cymbal's metallic stack starts (Hz) and how many layers a kit plays by default; `spread` is the frequency ratio between layers. */
const CYMBALS: Record<number, { base: number; trapBase: number; layers: number; trapLayers: number; decay: number; vol: number }> = {
  42: { base: 330, trapBase: 210, layers: 1, trapLayers: 3, decay: 0.05, vol: -24 },
  46: { base: 300, trapBase: 190, layers: 1, trapLayers: 3, decay: 0.3, vol: -24 },
  49: { base: 260, trapBase: 150, layers: 2, trapLayers: 4, decay: 1.3, vol: -22 },
};
export const DEFAULT_SPREAD = 1.6;
/** The defaults the Drum sound editor starts from for one drum of a kit. */
export function drumDefaults(preset: string, pitch: number): Required<DrumTweak> {
  const c = CYMBALS[pitch];
  const trap = preset === "Trap Kit";
  const sampled = isSampleKit(preset);
  return { tune: 0, decay: 1, level: 0, layers: c && !sampled ? (trap ? c.trapLayers : c.layers) : 1, spread: DEFAULT_SPREAD };
}

function drumVoice(preset: string, out: Tone.ToneAudioNode): Voice {
  const trap = preset === "Trap Kit";
  const bus = new Tone.Gain(1).connect(out);
  const nodes: Tone.ToneAudioNode[] = [bus];
  const last = new Map<string, number>();
  const add = <T extends Tone.ToneAudioNode>(n: T) => (nodes.push(n), n);
  let tw: Record<number, DrumTweak> = {};
  let pads: Pad[] = GM_PADS;
  /** What a pad actually plays with: the kit's defaults, the user's tweaks for that pad, and the pad's own offsets (a tom pad's tune). */
  const eff = (pad: Pad): Required<DrumTweak> => {
    const d = drumDefaults(preset, DRUM_CANON[pad.sound]);
    const u = tw[pad.note] ?? {};
    return { tune: (u.tune ?? 0) + (pad.tune ?? 0), decay: (u.decay ?? 1) * (pad.decay ?? 1), level: (u.level ?? 0) + (pad.level ?? 0), layers: u.layers ?? d.layers, spread: u.spread ?? d.spread };
  };
  const st = (semis: number) => Math.pow(2, semis / 12);

  const kick = add(new Tone.MembraneSynth({
    pitchDecay: trap ? 0.06 : 0.035, octaves: trap ? 5 : 7,
    envelope: { attack: 0.001, decay: trap ? 0.7 : 0.3, sustain: 0, release: 0.2 },
  }).connect(bus));
  const snareBody = add(new Tone.MembraneSynth({
    pitchDecay: 0.01, octaves: 2, envelope: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.05 },
  }).connect(bus));
  const noiseFx = (freq: number, type: BiquadFilterType) => add(new Tone.Filter(freq, type).connect(bus));
  const snareHp = noiseFx(1200, "highpass");
  const snareNoise = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: trap ? 0.14 : 0.2, sustain: 0 } }).connect(snareHp));
  const clapBp = noiseFx(1700, "bandpass");
  const clap = add(new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.002, decay: 0.2, sustain: 0 } }).connect(clapBp));
  const hatHp = noiseFx(7500, "highpass");
  const ohatHp = noiseFx(7500, "highpass");
  const crashHp = noiseFx(5000, "highpass");
  const hat = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.045, sustain: 0 } }).connect(hatHp));
  const ohat = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.3, sustain: 0 } }).connect(ohatHp));
  const crash = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 1.4, sustain: 0 } }).connect(crashHp));
  // Cymbal stacks: trap producers layer several metallic partials at different base frequencies and play them together
  // (a bright sizzle over a lower body). Each layer is a short buffer of six inharmonic square partials with a baked-in decay,
  // rendered once per (frequency, decay) and cached, so a hit costs one buffer source: Tone's MetalSynth (6 oscillators + filters
  // per layer, 3-4 layers per hit) made fast hat rolls choppy.
  const rawCtx = Tone.getContext().rawContext as unknown as AudioContext;
  const metalCache = new Map<string, AudioBuffer>();
  const METAL_RATIOS = [1, 1.4471, 1.617, 1.9265, 2.5028, 2.6637];
  const metalBuf = (freq: number, decay: number) => {
    const key = `${Math.round(freq)}/${decay.toFixed(2)}`;
    const hit = metalCache.get(key);
    if (hit) return hit;
    if (metalCache.size > 80) metalCache.clear();
    const sr = rawCtx.sampleRate;
    const n = Math.max(64, Math.floor(sr * Math.min(3, decay * 1.6 + 0.04)));
    const buf = rawCtx.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    for (const r of METAL_RATIOS) {
      const w = (freq * 3 * r) / sr;
      let ph = 0;
      for (let i = 0; i < n; i++) {
        ph += w;
        if (ph >= 1) ph -= 1;
        d[i] += (ph < 0.5 ? 1 : -1) / METAL_RATIOS.length;
      }
    }
    const k = 6.9 / Math.max(0.02, decay); // -60 dB after `decay`
    for (let i = 0; i < n; i++) d[i] *= Math.exp((-k * i) / sr);
    metalCache.set(key, buf);
    return buf;
  };
  const metalHit = (hp: Tone.Filter, freq: number, decay: number, gain: number, time: number) => {
    const src = rawCtx.createBufferSource();
    src.buffer = metalBuf(freq, decay);
    const g = rawCtx.createGain();
    g.gain.value = gain;
    src.connect(g);
    Tone.connect(g, hp);
    src.onended = () => {
      src.disconnect();
      g.disconnect();
    };
    src.start(Math.max(time, rawCtx.currentTime));
  };

  // Mono Tone voices throw on a second trigger at the same instant; nudge by a hair.
  const at = (key: string, t: number) => {
    const prev = last.get(key) ?? -1;
    const out = t <= prev ? prev + 0.001 : t;
    last.set(key, out);
    return out;
  };
  const noise = (s: Tone.NoiseSynth, key: string, dur: number, t: number, v: number) => s.triggerAttackRelease(dur, at(key, t), v);

  const cymbal = (pitch: number, w: Required<DrumTweak>, noiseSyn: Tone.NoiseSynth, key: string, dur: number, time: number, v: number) => {
    const c = CYMBALS[pitch];
    const lin = Math.pow(10, w.level / 20);
    const hp = pitch === 42 ? hatHp : pitch === 46 ? ohatHp : crashHp;
    hp.frequency.value = (pitch === 49 ? 5000 : 7500) * st(w.tune);
    noiseSyn.envelope.decay = (pitch === 42 ? 0.045 : pitch === 46 ? 0.3 : 1.4) * w.decay;
    noise(noiseSyn, key, dur * w.decay, time, v * (pitch === 49 ? 0.7 : 0.8) * lin);
    const base = (trap ? c.trapBase : c.base) * st(w.tune);
    for (let i = 0; i < Math.min(4, Math.max(1, Math.round(w.layers))); i++) {
      metalHit(hp, base * Math.pow(w.spread, i), c.decay * w.decay, v * lin * Math.pow(10, c.vol / 20) * 3, time);
    }
  };

  const rim = add(new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 } }).connect(bus));
  const tom = add(new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 3, envelope: { attack: 0.001, decay: 0.35, sustain: 0, release: 0.1 } }).connect(bus));

  return {
    trigger(pitch, _dur, vel, time) {
      const v = vel / 127;
      const pad = padFor(pads, pitch);
      if (!pad) return; // a note with no pad is silent
      const w = eff(pad);
      const lin = Math.pow(10, w.level / 20);
      try {
        switch (DRUM_CANON[pad.sound]) {
          case 36:
            kick.envelope.decay = (trap ? 0.7 : 0.3) * w.decay;
            kick.triggerAttackRelease((trap ? 27.5 : 32.7) * st(w.tune), 0.5, at("k", time), v * lin);
            break;
          case 38:
            snareNoise.envelope.decay = (trap ? 0.14 : 0.2) * w.decay;
            snareBody.envelope.decay = 0.12 * w.decay;
            snareHp.frequency.value = 1200 * st(w.tune);
            snareBody.triggerAttackRelease(190 * st(w.tune), 0.08, at("sb", time), v * 0.7 * lin);
            noise(snareNoise, "sn", 0.1, time, v * lin);
            break;
          case 39:
            clap.envelope.decay = 0.2 * w.decay;
            clapBp.frequency.value = 1700 * st(w.tune);
            noise(clap, "cl", 0.12, time, v * lin);
            break;
          case 42: cymbal(42, w, hat, "h", 0.03, time, v); break;
          case 46: cymbal(46, w, ohat, "oh", 0.25, time, v); break;
          case 49: cymbal(49, w, crash, "cr", 1.2, time, v); break;
          case 37:
            rim.envelope.decay = 0.03 * w.decay;
            rim.triggerAttackRelease(1700 * st(w.tune), 0.02, at("r", time), v * 0.6 * lin);
            break;
          case 45:
            tom.envelope.decay = 0.35 * w.decay;
            tom.triggerAttackRelease(98 * st(w.tune), 0.3, at("t", time), v * lin);
            break;
        }
      } catch {
        /* a dropped hit beats a thrown scheduler */
      }
    },
    hold(pitch, vel) {
      this.trigger(pitch, 0.1, vel, Tone.getContext().currentTime + 0.005);
      return () => {};
    },
    setDrums: (d) => {
      tw = d;
    },
    setPads: (p) => {
      pads = p;
    },
    silence: () => {},
    dispose: () => nodes.forEach((n) => n.dispose()),
  };
}

// ---- per-track insert effects ----------------------------------------------------------------

export const FX_PRESETS = ["None", "Wide", "Space", "Tape", "Phaser", "Auto-filter", "Lo-fi"];

// ---- factory --------------------------------------------------------------------------------

/** Build the voice for a track. Sampled instruments fall back to a plain synth if samples can't load. */
export async function createVoice(kind: TrackKind, preset: string, out: Tone.ToneAudioNode, patch?: Patch, kit?: string): Promise<Voice> {
  if (kind === "none") throw new Error("a track with no instrument has no voice");
  if (kind === "drums") {
    if (isSampleKit(preset)) {
      try {
        return await loadDrumKit(preset, out);
      } catch {
        return drumVoice("Trap Kit", out); // offline / blocked: the synthesised kit instead
      }
    }
    return drumVoice(preset, out);
  }
  const base = PATCHES[preset];
  if (base) {
    const v = await createPatchVoice(patch ?? base, out);
    return { trigger: (pitch, dur, vel, time) => v.trigger(pitch, dur, vel, time), hold: v.hold, silence: v.silence, dispose: v.dispose, setPatch: v.setPatch, setDry: v.setDry };
  }
  if ((kind === "synth" && !SF_KEYS[preset]) || preset === "808 Sub") return synthVoice(preset, out);
  try {
    return await sampled(preset, kind, out, kit);
  } catch {
    return synthVoice(kind === "bass" ? "808 Sub" : kind === "synth" ? "Warm Keys" : "Arp Pluck", out);
  }
}
