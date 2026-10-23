import * as Tone from "tone";
import { CacheStorage, Soundfont } from "smplr";
import type { TrackKind } from "./model";

export interface Voice {
  /** Play a note at an absolute AudioContext time (seconds). */
  trigger(pitch: number, dur: number, vel: number, time: number): void;
  /** Cut anything still sounding (used on stop). */
  silence(): void;
  dispose(): void;
}

export const PRESETS: Record<TrackKind, string[]> = {
  guitar: ["Clean Electric", "Nylon", "Steel", "Jazz Clean", "Overdrive", "Distortion", "Muted"],
  synth: ["Trap Pluck", "Trap Bell", "Glass Keys", "Warm Keys", "Retro Lead", "Dark Pad", "Lush Pad", "Pop Lead", "Supersaw", "Electric Piano", "Organ", "Arp Pluck"],
  bass: ["808 Sub", "Finger", "Pick", "Synth Bass", "Slap"],
  drums: ["Trap Kit", "Boom Bap Kit"],
  audio: [],
};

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
};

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
      fx = [new Tone.EQ3({ low: 0, mid: -3, high: -4 }), rev(1.2, 0.12)];
      break;
    default:
      fx = [rev(1.4, 0.15)];
  }
  await Promise.all(fx.map((n) => (n as { ready?: Promise<unknown> }).ready));
  return fx;
}

async function sampled(preset: string, kind: TrackKind, out: Tone.ToneAudioNode): Promise<Voice> {
  const head = new Tone.Gain(1);
  const fx = kind === "guitar" ? await guitarFx(preset) : [];
  head.chain(...fx, out);

  const ctx = Tone.getContext().rawContext as unknown as BaseAudioContext;
  const sf = Soundfont(ctx, {
    instrument: SF[preset],
    destination: head.input as unknown as AudioNode,
    // keep downloaded samples in the browser cache so the second visit (and offline use) is instant
    storage: typeof caches !== "undefined" ? new CacheStorage("fifthguitar-samples") : undefined,
  });
  await sf.ready;
  return {
    trigger: (pitch, dur, vel, time) => void sf.start({ note: pitch, time, duration: dur, velocity: vel }),
    silence: () => sf.stop(),
    dispose: () => {
      sf.stop();
      head.dispose();
      fx.forEach((n) => n.dispose());
    },
  };
}

// ---- Tone-built synths ----------------------------------------------------------------------

interface PolyLike {
  triggerAttackRelease(n: number, d: number, t: number, v: number): void;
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
  (synth as unknown as Tone.ToneAudioNode).chain(...fx, out);
  return {
    trigger: (pitch, dur, vel, time) => synth.triggerAttackRelease(midiToHz(pitch), Math.max(dur, 0.03), time, vel / 127),
    silence: () => synth.releaseAll(),
    dispose: () => {
      synth.dispose();
      nodes.forEach((n) => n.dispose());
    },
  };
}

// ---- synthesised drum kits (no downloads, instant) ------------------------------------------

function drumVoice(preset: string, out: Tone.ToneAudioNode): Voice {
  const trap = preset === "Trap Kit";
  const bus = new Tone.Gain(1).connect(out);
  const nodes: Tone.ToneAudioNode[] = [bus];
  const last = new Map<string, number>();
  const add = <T extends Tone.ToneAudioNode>(n: T) => (nodes.push(n), n);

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
  const hat = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.045, sustain: 0 } }).connect(hatHp));
  const ohat = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.3, sustain: 0 } }).connect(hatHp));
  const crashHp = noiseFx(5000, "highpass");
  const crash = add(new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 1.4, sustain: 0 } }).connect(crashHp));
  const rim = add(new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 } }).connect(bus));
  const tom = add(new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 3, envelope: { attack: 0.001, decay: 0.35, sustain: 0, release: 0.1 } }).connect(bus));

  // Mono Tone voices throw on a second trigger at the same instant; nudge by a hair.
  const at = (key: string, t: number) => {
    const prev = last.get(key) ?? -1;
    const out = t <= prev ? prev + 0.001 : t;
    last.set(key, out);
    return out;
  };
  const noise = (s: Tone.NoiseSynth, key: string, dur: number, t: number, v: number) => s.triggerAttackRelease(dur, at(key, t), v);

  return {
    trigger(pitch, _dur, vel, time) {
      const v = vel / 127;
      try {
        switch (pitch) {
          case 36: kick.triggerAttackRelease(trap ? "A0" : "C1", 0.5, at("k", time), v); break;
          case 38: snareBody.triggerAttackRelease(190, 0.08, at("sb", time), v * 0.7); noise(snareNoise, "sn", 0.1, time, v); break;
          case 39: noise(clap, "cl", 0.12, time, v); break;
          case 42: noise(hat, "h", 0.03, time, v * 0.8); break;
          case 46: noise(ohat, "oh", 0.25, time, v * 0.8); break;
          case 49: noise(crash, "cr", 1.2, time, v * 0.7); break;
          case 37: rim.triggerAttackRelease(1700, 0.02, at("r", time), v * 0.6); break;
          case 45: tom.triggerAttackRelease("G2", 0.3, at("t", time), v); break;
        }
      } catch {
        /* a dropped hit beats a thrown scheduler */
      }
    },
    silence: () => {},
    dispose: () => nodes.forEach((n) => n.dispose()),
  };
}

// ---- per-track insert effects ----------------------------------------------------------------

export const FX_PRESETS = ["None", "Wide", "Space", "Tape", "Phaser", "Auto-filter", "Lo-fi"];

/** Insert-effect chains applied after a track's sound (and its sidechain duck). */
export async function makeFx(name: string): Promise<Tone.ToneAudioNode[]> {
  switch (name) {
    case "Wide":
      return [new Tone.Chorus({ frequency: 0.9, delayTime: 3, depth: 0.6, wet: 0.7 }).start(), new Tone.StereoWidener(0.9)];
    case "Space": {
      const rev = new Tone.Reverb({ decay: 5, wet: 0.4 });
      await rev.ready;
      return [new Tone.FeedbackDelay({ delayTime: "8n.", feedback: 0.38, wet: 0.28 }), rev];
    }
    case "Tape":
      return [new Tone.Vibrato({ frequency: 5.2, depth: 0.07, wet: 1 }), new Tone.Distortion({ distortion: 0.12, wet: 0.6 }), new Tone.Filter(8500, "lowpass")];
    case "Phaser":
      return [new Tone.Phaser({ frequency: 0.5, octaves: 3, baseFrequency: 500, wet: 0.6 })];
    case "Auto-filter":
      return [new Tone.AutoFilter({ frequency: "4n", baseFrequency: 250, octaves: 3.5, wet: 0.9 }).start()];
    case "Lo-fi":
      return [new Tone.Filter(3800, "lowpass"), new Tone.Distortion({ distortion: 0.2, wet: 0.5 }), new Tone.Vibrato({ frequency: 0.8, depth: 0.25, wet: 1 })];
    default:
      return [];
  }
}

// ---- factory --------------------------------------------------------------------------------

/** Build the voice for a track. Sampled instruments fall back to a plain synth if samples can't load. */
export async function createVoice(kind: TrackKind, preset: string, out: Tone.ToneAudioNode): Promise<Voice> {
  if (kind === "audio") throw new Error("audio tracks have no voice");
  if (kind === "drums") return drumVoice(preset, out);
  if (kind === "synth" || preset === "808 Sub") return synthVoice(preset, out);
  try {
    return await sampled(preset, kind, out);
  } catch {
    return synthVoice(kind === "bass" ? "808 Sub" : "Arp Pluck", out);
  }
}
