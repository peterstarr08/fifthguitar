import * as Tone from "tone";
import { createSaturator, type SatParams, type Saturator } from "./saturator";

/*
 * Amp device:
 *
 *   gate -> push (mid boost, like a pedal in front) -> preamp stage 1 -> [stage 2] -> bass / mid / treble / presence
 *
 * The cabinet is separate (see CABS / LabAudio) so it can also be used with the other effects.
 */

export interface AmpParams {
  gate: number; // dB threshold of the noise gate in front, -80 = off
  push: number; // 0..1, mid boost before the preamp (tightens and focuses the distortion)
  stage2: number; // 0..1 drive of a second preamp stage, 0 = off
  stage2Hard: boolean; // second stage clips hard (high-gain) instead of soft
  bass: number; // dB, +-12
  mid: number; // dB
  midFreq: number; // Hz
  treble: number; // dB
  presence: number; // dB
  out: number; // dB, output trim of the whole amp (levels the rigs against each other)
}

export const AMP_FLAT: AmpParams = { gate: -80, push: 0, stage2: 0, stage2Hard: false, bass: 0, mid: 0, midFreq: 700, treble: 0, presence: 0, out: 0 };

// ---- cabinets: a speaker is a band-pass with a few resonances, which is most of what makes an amp sound "miked" ----

export type CabId = "none" | "open1x12" | "bright2x12" | "jazz1x12" | "tweed1x12" | "classic4x12" | "modern4x12" | "smooth4x12";

interface CabFilter {
  type: BiquadFilterType;
  freq: number;
  Q?: number;
  gain?: number;
  rolloff?: -12 | -24 | -48 | -96;
}

export const CABS: { id: CabId; label: string; filters: CabFilter[] }[] = [
  { id: "none", label: "No cabinet", filters: [] },
  {
    id: "open1x12",
    label: "1x12 open back (combo)",
    filters: [
      { type: "highpass", freq: 90, rolloff: -12 },
      { type: "peaking", freq: 180, Q: 1, gain: 2 },
      { type: "peaking", freq: 2500, Q: 1.2, gain: 2.5 },
      { type: "lowpass", freq: 6500, rolloff: -24 },
    ],
  },
  {
    id: "bright2x12",
    label: "2x12 bright",
    filters: [
      { type: "highpass", freq: 80, rolloff: -12 },
      { type: "peaking", freq: 140, Q: 1, gain: 1.5 },
      { type: "peaking", freq: 2800, Q: 1, gain: 3 },
      { type: "peaking", freq: 5000, Q: 1.5, gain: 2 },
      { type: "lowpass", freq: 8000, rolloff: -24 },
    ],
  },
  {
    id: "jazz1x12",
    label: "Jazz 1x12 (dark, warm)",
    filters: [
      { type: "highpass", freq: 70, rolloff: -12 },
      { type: "lowshelf", freq: 200, gain: 2.5 },
      { type: "peaking", freq: 800, Q: 0.8, gain: 1 },
      { type: "highshelf", freq: 3500, gain: -6 },
      { type: "lowpass", freq: 4500, rolloff: -24 },
    ],
  },
  {
    id: "tweed1x12",
    label: "Vintage 1x12 (honky, blues)",
    filters: [
      { type: "highpass", freq: 100, rolloff: -12 },
      { type: "peaking", freq: 160, Q: 1, gain: 2 },
      { type: "peaking", freq: 700, Q: 0.7, gain: 2.5 },
      { type: "peaking", freq: 2200, Q: 1, gain: 1.5 },
      { type: "lowpass", freq: 4800, rolloff: -24 },
    ],
  },
  {
    id: "classic4x12",
    label: "4x12 classic (rock)",
    filters: [
      { type: "highpass", freq: 75, rolloff: -12 },
      { type: "peaking", freq: 120, Q: 1, gain: 3 },
      { type: "peaking", freq: 400, Q: 1, gain: -2 },
      { type: "peaking", freq: 1800, Q: 1, gain: 3 },
      { type: "peaking", freq: 3500, Q: 1.2, gain: 2.5 },
      { type: "lowpass", freq: 5500, rolloff: -24 },
    ],
  },
  {
    id: "modern4x12",
    label: "4x12 modern (tight, high gain)",
    filters: [
      { type: "highpass", freq: 90, rolloff: -24 },
      { type: "peaking", freq: 110, Q: 1, gain: 2.5 },
      { type: "peaking", freq: 300, Q: 1, gain: -3 }, // cut the mud
      { type: "peaking", freq: 750, Q: 0.8, gain: -2.5 },
      { type: "peaking", freq: 3200, Q: 1.2, gain: 3.5 },
      { type: "lowpass", freq: 7500, rolloff: -24 },
    ],
  },
  // appended (devices store the cabinet as an index): the cabinet the Overdrive / Distortion guitar samples used to carry built in
  {
    id: "smooth4x12",
    label: "4x12 smooth (miked, no fizz)",
    filters: [
      { type: "highpass", freq: 85, rolloff: -12 },
      { type: "peaking", freq: 115, Q: 1, gain: 2.5 }, // open-back cabinet thump
      { type: "peaking", freq: 900, Q: 0.8, gain: 2.5 },
      { type: "peaking", freq: 2600, Q: 1.3, gain: 2.5 }, // speaker presence peak
      { type: "lowpass", freq: 5000, rolloff: -24 },
    ],
  },
];

export interface Amp {
  input: Tone.ToneAudioNode;
  output: Tone.ToneAudioNode;
  set(sat: SatParams, amp: AmpParams): void;
  dispose(): void;
}

export function createAmp(init: SatParams): Amp {
  const input = new Tone.Gain(1);
  const output = new Tone.Gain(1);
  const gate = new Tone.Gate(-100, 0.03);
  const push = new Tone.Filter({ type: "peaking", frequency: 720, Q: 0.9, gain: 0 });
  const s1: Saturator = createSaturator(init);
  const s2: Saturator = createSaturator({ ...init, drive: 0.4, type: "soft", tight: 90, tone: 9000, bias: 0, mix: 1, level: 0, auto: true });
  const s2on = new Tone.Gain(0);
  const s2off = new Tone.Gain(1);
  const bass = new Tone.Filter({ type: "lowshelf", frequency: 110, gain: 0 });
  const mid = new Tone.Filter({ type: "peaking", frequency: 700, Q: 0.8, gain: 0 });
  const treble = new Tone.Filter({ type: "highshelf", frequency: 2800, gain: 0 });
  const pres = new Tone.Filter({ type: "highshelf", frequency: 5200, gain: 0 });
  const trim = new Tone.Gain(1);

  input.chain(gate, push, s1.input);
  s2.output.connect(s2on);
  s1.output.connect(s2off);
  [s2on, s2off].forEach((g) => g.connect(bass));
  bass.chain(mid, treble, pres, trim, output);

  let linked = false; // stage 2 only receives audio (and so only costs CPU) while it is on
  const set = (sat: SatParams, a: AmpParams) => {
    if ((a.stage2 > 0) !== linked) {
      linked = a.stage2 > 0;
      if (linked) s1.output.connect(s2.input);
      else s1.output.disconnect(s2.input);
    }
    gate.threshold = a.gate <= -79 ? -100 : a.gate;
    push.gain.rampTo(a.push * 9, 0.02);
    s1.set(sat);
    s2.set({ type: a.stage2Hard ? "hard" : "soft", drive: a.stage2, tight: 90, tone: 9000, bias: 0, level: 0, mix: 1, auto: true });
    s2on.gain.rampTo(a.stage2 > 0 ? 1 : 0, 0.03);
    s2off.gain.rampTo(a.stage2 > 0 ? 0 : 1, 0.03);
    bass.gain.rampTo(a.bass, 0.02);
    mid.gain.rampTo(a.mid, 0.02);
    mid.frequency.rampTo(a.midFreq, 0.02);
    treble.gain.rampTo(a.treble, 0.02);
    pres.gain.rampTo(a.presence, 0.02);
    trim.gain.rampTo(Tone.dbToGain(a.out), 0.02);
  };
  set(init, AMP_FLAT);

  return {
    input,
    output,
    set,
    dispose: () => {
      [input, output, gate, push, s2on, s2off, bass, mid, treble, pres, trim].forEach((n) => n.dispose());
      s1.dispose();
      s2.dispose();
    },
  };
}

/** Build the filters of a cabinet (the caller owns and disposes them). */
export function buildCab(id: CabId): Tone.Filter[] {
  const def = CABS.find((c) => c.id === id) ?? CABS[0];
  return def.filters.map((f) => new Tone.Filter({ type: f.type, frequency: f.freq, Q: f.Q ?? 0.7, gain: f.gain ?? 0, rolloff: f.rolloff ?? -12 }));
}
