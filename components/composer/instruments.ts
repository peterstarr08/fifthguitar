import * as Tone from "tone";
import { DRUM_CANON, GM_PADS, padFor, type DrumTweak, type Pad, type TrackKind } from "./model";
import { loadPitchVoice, type Articulation, type Attack } from "./sampler";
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
  /** Drum voices: per-drum tune / decay / level / cymbal layers, applied from the next hit. */
  setDrums?(d: Record<number, DrumTweak>): void;
  /** Drum voices: the rack's note -> sound pads. */
  setPads?(pads: Pad[]): void;
  /** Sampled drum kits: replace single drums with the user's own files (key = drum pitch). */
  setDrumSamples?(m: Record<number, DrumSampleRef>): void | Promise<unknown>;
  /** Sampled guitars / basses: how notes start (pick spike, legato, speed, variation). */
  setAttack?(a: Attack): void;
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
  synth: [...PATCH_NAMES.filter((n) => n !== "808 Sub"), ...Object.keys(SF_KEYS)],
  bass: ["808 Sub", "Sub Bass", "Reese Bass", "Finger", "Pick", "Synth Bass", "Slap"],
  drums: ["Trap Kit", "Boom Bap Kit", ...SAMPLE_KIT_NAMES],
  none: [],
};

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
export const usesSamples = (kind: TrackKind, preset: string) => kind !== "drums" && kind !== "none" && !!SF[preset] && !PATCHES[preset];

/** A soundfont instrument, dry (the cabinet / chorus / reverb it comes with are devices in the rig, see `presetChain`). */
async function sampled(preset: string, out: Tone.ToneAudioNode, kit?: string): Promise<Voice> {
  const head = new Tone.Gain(1).connect(out);
  // keep downloaded samples in the browser cache so the second visit (and offline use) is instant
  // a kit that fails to download falls back to the default one before the plain-synth fallback kicks in
  const sf = await loadPitchVoice(SF[preset], head, "fifthguitar-samples", kit).catch(() => loadPitchVoice(SF[preset], head, "fifthguitar-samples"));
  return {
    bendable: true,
    trigger: (pitch, dur, vel, time, art) => void sf.play(pitch, dur, vel, time, art),
    hold: (pitch, vel) => sf.play(pitch, 600, vel, Tone.getContext().currentTime),
    dead: (pitch, vel, time) => sf.dead(pitch, vel, time),
    setAttack: (a) => sf.setAttack(a),
    silence: () => sf.stop(),
    dispose: () => {
      sf.dispose();
      head.dispose();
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

// ---- factory --------------------------------------------------------------------------------

async function patchVoice(p: Patch, out: Tone.ToneAudioNode): Promise<Voice> {
  const v = await createPatchVoice(p, out);
  return { trigger: (pitch, dur, vel, time) => v.trigger(pitch, dur, vel, time), hold: v.hold, silence: v.silence, dispose: v.dispose, setPatch: v.setPatch };
}

/** Build the (dry) voice for a track. Sampled instruments fall back to a synth patch if samples can't load. */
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
  const fallback = PATCHES[kind === "bass" ? "808 Sub" : kind === "synth" ? "Warm Keys" : "Arp Pluck"];
  const base = PATCHES[preset];
  if (base) return patchVoice(patch ?? base, out);
  if (!SF[preset]) return patchVoice(fallback, out); // an unknown name (a preset that no longer exists)
  try {
    return await sampled(preset, out, kit);
  } catch {
    return patchVoice(fallback, out);
  }
}
