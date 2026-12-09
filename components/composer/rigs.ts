import { AMP_FLAT, type AmpParams, type CabId } from "./amp";
import { SAT_DEFAULTS, type SatParams } from "./saturator";

/*
 * Starting points for a guitar tone: preamp (saturator) + amp EQ / gate + cabinet.
 * Factory presets of the Amp device (see fxpresets.ts). By numbers more than by ear: edit and save your own.
 */

export interface Rig {
  id: string;
  name: string;
  group: string;
  blurb: string;
  sat: SatParams;
  amp: AmpParams;
  cab: CabId;
}

const sat = (p: Partial<SatParams>): SatParams => ({ ...SAT_DEFAULTS, mix: 1, auto: true, level: 0, bias: 0, ...p });
const amp = (p: Partial<AmpParams>): AmpParams => ({ ...AMP_FLAT, ...p });

export const RIGS: Rig[] = [
  // ---- clean ----
  {
    id: "jazz",
    name: "Jazz Clean",
    group: "Clean",
    blurb: "Dark, round, almost no breakup; the highs rolled off like a jazz box.",
    sat: sat({ type: "soft", drive: 0.04, tight: 70, tone: 5000 }),
    amp: amp({ out: 2, bass: 2, mid: -1, midFreq: 600, treble: -5, presence: -4 }),
    cab: "jazz1x12",
  },
  {
    id: "glassy",
    name: "Glassy Clean",
    group: "Clean",
    blurb: "Bright and chimey with a slight mid scoop (the glassy clean of modern fingerstyle / pop).",
    sat: sat({ type: "soft", drive: 0.08, tight: 90, tone: 12000 }),
    amp: amp({ out: 1.5, bass: -1, mid: -1.5, midFreq: 500, treble: 3, presence: 3 }),
    cab: "bright2x12",
  },
  {
    id: "grit",
    name: "Clean + a Little Grit",
    group: "Clean",
    blurb: "Clean until you dig in: a touch of compression and breakup on the loud notes.",
    sat: sat({ type: "soft", drive: 0.17, bias: 0.15, tight: 100, tone: 8000 }),
    amp: amp({ mid: 1, midFreq: 800, treble: 1, presence: 1 }),
    cab: "open1x12",
  },
  // ---- blues ----
  {
    id: "blues",
    name: "Modern Blues",
    group: "Blues",
    blurb: "Warm, tube-style edge-of-breakup with a mid hump; singing sustain without fizz.",
    sat: sat({ type: "tube", drive: 0.27, bias: 0.3, tight: 110, tone: 6500 }),
    amp: amp({ push: 0.3, bass: 1, mid: 2.5, midFreq: 750, treble: 0.5 }),
    cab: "tweed1x12",
  },
  {
    id: "crunch",
    name: "Blues Crunch",
    group: "Blues",
    blurb: "A pushed vintage amp: crunchy chords, singing single notes.",
    sat: sat({ type: "tube", drive: 0.4, bias: 0.35, tight: 120, tone: 5500 }),
    amp: amp({ out: -0.5, push: 0.35, mid: 2, midFreq: 800, treble: 1 }),
    cab: "tweed1x12",
  },
  // ---- overdrive / rock ----
  {
    id: "od",
    name: "Classic Overdrive",
    group: "Overdrive",
    blurb: "Mid-focused overdrive into a 4x12: classic rock rhythm and leads.",
    sat: sat({ type: "tube", drive: 0.5, bias: 0.25, tight: 130, tone: 5500 }),
    amp: amp({ out: -2, push: 0.4, bass: 1, mid: 3, midFreq: 900, treble: 1, presence: 1 }),
    cab: "classic4x12",
  },
  {
    id: "modern",
    name: "Modern Guitar",
    group: "Overdrive",
    blurb: "Polished, tight and articulate: pop-rock / fusion lead and rhythm, clear highs, controlled lows.",
    sat: sat({ type: "soft", drive: 0.45, bias: 0.1, tight: 140, tone: 8500 }),
    amp: amp({ push: 0.35, bass: -1, mid: -1, midFreq: 650, treble: 2.5, presence: 3 }),
    cab: "bright2x12",
  },
  // ---- distortion ----
  {
    id: "hardrock",
    name: "Hard Rock",
    group: "Distortion",
    blurb: "Hard-clipped, mid-heavy; big power chords.",
    sat: sat({ type: "hard", drive: 0.65, bias: 0.1, tight: 150, tone: 5200 }),
    amp: amp({ out: -5.5, push: 0.3, bass: 2, mid: 3, midFreq: 1000, treble: 1, presence: 2 }),
    cab: "classic4x12",
  },
  {
    id: "highgain",
    name: "Modern High Gain",
    group: "Distortion",
    blurb: "Two cascaded gain stages, tight lows, a gate: modern metal / rock rhythm and sustained leads.",
    sat: sat({ type: "soft", drive: 0.6, tight: 170, tone: 7000 }),
    amp: amp({ out: -2.5, gate: -55, push: 0.5, stage2: 0.45, stage2Hard: true, bass: 1, mid: -1, midFreq: 700, treble: 2, presence: 2 }),
    cab: "modern4x12",
  },
  {
    id: "djent",
    name: "Djent",
    group: "Distortion",
    blurb: "Very tight and scooped (from the amp EQ): hard clipping into a second stage, low end held back, gated palm-mute chugs.",
    sat: sat({ type: "hard", drive: 0.75, tight: 220, tone: 7000 }),
    amp: amp({ out: -4, gate: -45, push: 0.6, stage2: 0.55, stage2Hard: true, bass: 1, mid: -5, midFreq: 600, treble: 3, presence: 3 }),
    cab: "modern4x12",
  },
  {
    id: "fuzz",
    name: "Fuzz",
    group: "Distortion",
    blurb: "Squashed, buzzy and gated-sounding; a fuzz pedal into a small combo.",
    sat: sat({ type: "fuzz", drive: 0.6, bias: 0.2, tight: 120, tone: 4500 }),
    amp: amp({ out: -3, mid: 2, midFreq: 900 }),
    cab: "open1x12",
  },
];

export const DEFAULT_RIG = RIGS.find((r) => r.id === "modern")!;
export const RIG_GROUPS = [...new Set(RIGS.map((r) => r.group))];
