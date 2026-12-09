import * as Tone from "tone";
import { CacheStorage, HttpStorage, type Storage } from "smplr";
import type { BendPoint } from "./model";

/*
 * A small sampler over the same General MIDI soundfont files smplr uses, written because smplr keeps each
 * voice's AudioBufferSourceNode private: a note can't change pitch once it has started. Here every note is
 * ONE buffer source whose `detune` is automated, so bends, slides and vibrato are continuous pitch curves
 * with no re-attack, which is what makes a guitar sound like a guitar.
 *
 * Natural attack (marked `// ATTACK`): a sample's pick spike is tamed (Pick / Fade-in / Bloom), hammer-ons and slurs from a tab lose
 * their pick (Legato), fast notes are picked softer (Speed) and no two notes start alike (Human). Per track (`Track.attack`), on by
 * default; `attack.on = false` plays the raw sample.
 */

/** What the engine asks of a note beyond pitch / length / velocity. All times are seconds from the note's start. */
export interface Articulation {
  bend?: BendPoint[]; // `t` is a fraction of the note's `dur`
  vib?: boolean;
  pm?: boolean; // palm mute
  /** Glide to `to` (MIDI) starting `at` seconds in and taking `len` seconds; the voice keeps sounding afterwards. */
  slide?: { to: number; at: number; len: number };
  legato?: boolean; // ATTACK: this note is a hammer-on / pull-off / slur destination (from the tab): no pick
}

/** ATTACK: how a note starts. All 0..1 except `fade` (ms). */
export interface Attack {
  on: boolean;
  level: number; // pick attack: 1 = the sample as is, lower = the pick spike (first ~60 ms after the sample's onset) is quieter
  fade: number; // ms of fade-in from silence
  bloom: number; // attack brightness: 0 = bright from the first instant, 1 = starts dark and opens
  legato: number; // how much a tab-marked hammer-on / slur loses its pick (skips into the sample, softer, darker)
  auto: number; // fast notes are picked softer: strength of the speed-dependent softening
  human: number; // random variation of attack hardness / level / timing from note to note
}
export const ATTACK_DEFAULTS: Attack = { on: true, level: 0.3, fade: 3, bloom: 0.6, legato: 1, auto: 0.6, human: 0.4 };

export interface PitchVoice {
  /** `dur` is how long the string is held (the note, plus a legato slide's target). */
  play(pitch: number, dur: number, vel: number, time: number, art?: Articulation): () => void;
  /** A dead (muted, x) note: the strings slapped under a flat hand, a short pitched thud with a noisy scratch on top. */
  dead(pitch: number, vel: number, time: number): void;
  stop(): void;
  dispose(): void;
  setAttack(a: Attack): void; // ATTACK
}

const KIT = "MusyngKite"; // smplr's default kit, so the sound stays the same as before
const RELEASE = 0.3; // seconds (smplr's default ampRelease)
const GAIN = 5; // smplr's Soundfont extraGain
const VIB_HZ = 5.4;
const VIB_CENTS = 28;

/** A plucked string is damped by the hand, not by an envelope: note-off stops it in ~0.1 s (exponential), a bass a little slower. */
const GUITAR_RELEASE = 0.12;
/** Legato: a new note this close (semitones) to one still ringing is on the same string, so it cuts the old one (a bass is one voice: any distance). */
const LEGATO_SEMIS = 3;
const LEGATO_FADE = 0.02; // seconds
/** Strum: guitar notes that start together (a chord) are spread low -> high by this many seconds each, capped, like a real down-strum. */
const STRUM_GAP = 0.009;
const STRUM_MAX = 0.045;
const BASS_RELEASE = 0.2;

const NAMES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** "Db3" -> MIDI 49 (null for anything that isn't a note name). */
function toMidi(name: string): number | null {
  const m = /^([A-G])([b#]?)(-?\d+)$/.exec(name);
  if (!m) return null;
  return (parseInt(m[3], 10) + 1) * 12 + NAMES[m[1]] + (m[2] === "b" ? -1 : m[2] === "#" ? 1 : 0);
}

function pickFormat(): "ogg" | "mp3" {
  if (typeof document === "undefined") return "mp3";
  const safari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
  const can = document.createElement("audio").canPlayType("audio/ogg");
  return !safari && (can === "probably" || can === "maybe") ? "ogg" : "mp3";
}

/** The soundfont file is a JS file holding `MIDI.Soundfont.<name> = { "A0": "data:audio/...;base64,...", ... }`. */
function parseMidiJs(src: string): Record<string, string> {
  const head = src.indexOf("MIDI.Soundfont.");
  if (head < 0) throw new Error("Not a MIDI.js soundfont");
  const start = src.indexOf("=", head) + 2;
  const end = src.lastIndexOf(",");
  return JSON.parse(src.slice(start, end) + "}");
}

async function decodeAll(ctx: BaseAudioContext, data: Record<string, string>): Promise<Map<number, AudioBuffer>> {
  const out = new Map<number, AudioBuffer>();
  await Promise.all(
    Object.entries(data).map(async ([name, uri]) => {
      const midi = toMidi(name);
      if (midi === null) return;
      try {
        const bin = atob(uri.slice(uri.indexOf(",") + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        out.set(midi, await ctx.decodeAudioData(bytes.buffer));
      } catch {
        /* a note that won't decode is covered by its neighbour */
      }
    }),
  );
  return out;
}

/** ATTACK: seconds of (near) silence before a sample's pick spike, cached per buffer. */
const onsets = new WeakMap<AudioBuffer, number>();
function onsetOf(b: AudioBuffer): number {
  let o = onsets.get(b);
  if (o === undefined) {
    const d = b.getChannelData(0);
    const n = Math.min(d.length, Math.floor(b.sampleRate * 0.15));
    let m = 0;
    for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(d[i]));
    let i = 0;
    while (i < n && Math.abs(d[i]) < m * 0.1) i++;
    o = i / b.sampleRate;
    onsets.set(b, o);
  }
  return o;
}

/** Load a General MIDI soundfont instrument (e.g. "electric_guitar_clean") as a pitch-bendable voice. */
export async function loadPitchVoice(instrument: string, out: Tone.ToneAudioNode, cacheName: string, kit: string = KIT): Promise<PitchVoice> {
  const ctx = Tone.getContext().rawContext as unknown as AudioContext;
  const storage: Storage = typeof caches !== "undefined" ? new CacheStorage(cacheName) : HttpStorage;
  const url = `https://gleitz.github.io/midi-js-soundfonts/${kit}/${instrument}-${pickFormat()}.js`;
  const buffers = await decodeAll(ctx, parseMidiJs(await (await storage.fetch(url)).text()));
  if (!buffers.size) throw new Error("No samples decoded");
  const keys = [...buffers.keys()].sort((a, b) => a - b);
  const nearest = (p: number) => keys.reduce((best, k) => (Math.abs(k - p) < Math.abs(best - p) ? k : best), keys[0]);

  const bus = new Tone.Gain(1).connect(out);
  const live = new Set<{ src: AudioBufferSourceNode; env: GainNode; lfo?: OscillatorNode }>();
  // Realism only for plucked strings (not the soundfont piano / strings / brass that share this loader).
  const isBass = /bass/.test(instrument);
  const plucked = /guitar|bass/.test(instrument);
  const releaseOf = plucked ? (isBass ? BASS_RELEASE : GUITAR_RELEASE) : RELEASE;
  const ringing = new Map<number, { src: AudioBufferSourceNode; env: GainNode; start: number; stopAt: number }>(); // last note per pitch
  const chord = { t: -1, n: 0 }; // notes that start together, to strum them
  let A: Attack = ATTACK_DEFAULTS; // ATTACK
  let curOnset = -1; // ATTACK: start of the current chord / note, and of the one before it (picking speed)
  let prevOnset = -10;

  const voice: PitchVoice = {
    play(pitch, dur, vel, time, art) {
      if (plucked && !isBass) {
        // a chord arrives as simultaneous notes: stagger them a few ms, low string first, and a touch of looseness
        if (Math.abs(time - chord.t) < 0.004) chord.n++;
        else {
          chord.t = time;
          chord.n = 0;
        }
        if (chord.n > 0) time += Math.min(STRUM_MAX, chord.n * STRUM_GAP) + Math.random() * 0.002;
      }
      // ATTACK: how hard is this note picked? Fast notes and tab-marked slurs get less pick; everything gets a little variation.
      if (time - curOnset > 0.015) {
        prevOnset = curOnset;
        curOnset = time;
      }
      let g0 = 1;
      let fadeIn = 0;
      let bloom = 0;
      let skip = 0;
      let velMul = 1;
      if (A.on && plucked) {
        const r = () => Math.random() * 2 - 1;
        const fast = A.auto * Math.max(0, 1 - (time - prevOnset) / 0.25);
        const slur = art?.legato ? A.legato : 0;
        const soft = Math.max(slur, fast);
        g0 = Math.min(1, (0.3 + 0.7 * A.level) * (1 - 0.6 * soft) * (1 + 0.15 * A.human * r()));
        fadeIn = Math.max(0, (A.fade / 1000 + 0.006 * soft) * (1 + 0.4 * A.human * r()));
        bloom = Math.max(A.bloom, 0.6 * soft);
        skip = 0.016 * soft * (art?.legato ? 1 : 0.4); // past the spike, which lasts ~10 ms
        velMul = (1 - 0.3 * soft) * (1 + 0.12 * A.human * r());
        time += A.human * 0.003 * r();
      }
      const root = nearest(pitch);
      // Every sample is identical, so repeated notes sound like a machine gun: nudge pitch (+-3 cents) and level (+-0.6 dB) a hair.
      const base = (pitch - root) * 100 + (plucked ? (Math.random() - 0.5) * 6 : 0);
      const src = ctx.createBufferSource();
      src.buffer = buffers.get(root)!;
      const on0 = A.on && plucked ? onsetOf(src.buffer) : 0; // ATTACK: the envelope below is timed from the pick spike, not from sample start
      const velGain = (vel * vel) / 16129;
      const gain = ctx.createGain();
      gain.gain.value = velMul * velGain * GAIN * (plucked ? 0.93 + Math.random() * 0.14 : 1);
      const env = ctx.createGain();
      let tail: AudioNode = gain;
      if (plucked) {
        // soft playing is darker: the soundfont has one velocity layer, so roll the highs off with velocity
        const tone = ctx.createBiquadFilter();
        tone.type = "lowpass";
        const toneHz = 2200 + Math.pow(Math.min(127, vel) / 127, 1.4) * 13000;
        tone.frequency.value = toneHz;
        if (bloom > 0) {
          // ATTACK: the pick click is bright; a softer attack starts dark and opens
          tone.frequency.setValueAtTime(toneHz * (1 - 0.85 * bloom), time);
          tone.frequency.setTargetAtTime(toneHz, time + on0 + 0.001, 0.03);
        }
        tone.Q.value = 0.5;
        gain.connect(tone);
        tail = tone;
      }
      let filt: BiquadFilterNode | undefined;
      if (art?.pm) {
        // a palm on the bridge soaks up the highs and stops the string almost at once
        filt = ctx.createBiquadFilter();
        filt.type = "lowpass";
        filt.frequency.value = 900 + vel * 8;
        tail.connect(filt);
        tail = filt;
      }
      src.connect(gain);
      const atk = ctx.createGain(); // ATTACK: the note's opening envelope
      if (A.on && plucked) {
        // timed from where the sound really starts: a short fade-in on the spike, hold it down ~12 ms, then back to full over 50 ms
        const o = time + on0;
        atk.gain.setValueAtTime(1, time);
        atk.gain.setValueAtTime(fadeIn > 0.0005 ? 0 : g0, o);
        if (fadeIn > 0.0005) atk.gain.linearRampToValueAtTime(g0, o + fadeIn);
        if (g0 < 1) {
          atk.gain.setValueAtTime(g0, o + fadeIn + 0.012);
          atk.gain.linearRampToValueAtTime(1, o + fadeIn + 0.062);
        }
      }
      tail.connect(atk).connect(env).connect(bus.input as unknown as AudioNode);

      // pitch: a piecewise-linear curve in cents. Tone hands us a wrapped context whose sources can lack `detune`,
      // so fall back to playbackRate, where an exponential ramp is exactly linear in cents.
      const hasDetune = !!src.detune;
      const param = hasDetune ? src.detune : src.playbackRate;
      const val = (cents: number) => (hasDetune ? cents : Math.pow(2, cents / 1200));
      const at = (cents: number, t: number) => param.setValueAtTime(val(cents), t);
      const ramp = (cents: number, t: number) =>
        hasDetune ? param.linearRampToValueAtTime(val(cents), t) : param.exponentialRampToValueAtTime(val(cents), t);
      at(base + (art?.bend?.[0]?.t === 0 ? art.bend[0].semis * 100 : 0), time);
      if (art?.bend) {
        for (const p of art.bend) if (p.t > 0) ramp(base + p.semis * 100, time + Math.min(1, p.t) * dur);
      }
      if (art?.slide) {
        const { to, at: from, len } = art.slide;
        at(base + (art.bend ? art.bend[art.bend.length - 1].semis * 100 : 0), time + from);
        ramp(base + (to - pitch) * 100, time + from + len);
      }

      // vibrato: a low-frequency oscillator added onto the pitch parameter, fading in after a short delay
      let lfo: OscillatorNode | undefined;
      if (art?.vib) {
        lfo = ctx.createOscillator();
        lfo.frequency.value = VIB_HZ;
        const depth = ctx.createGain();
        const delay = Math.min(0.25, dur * 0.4);
        // on playbackRate the swing is a fraction of the rate (small angles: cents * ln2 / 1200 of the base rate)
        const swing = hasDetune ? VIB_CENTS : Math.pow(2, base / 1200) * VIB_CENTS * (Math.LN2 / 1200);
        depth.gain.setValueAtTime(0, time);
        depth.gain.setValueAtTime(0, time + delay);
        depth.gain.linearRampToValueAtTime(swing, time + delay + 0.35);
        lfo.connect(depth);
        depth.connect(param);
        lfo.start(time);
        lfo.stop(time + dur + RELEASE);
      }

      const hold = art?.pm ? Math.min(dur, 0.16) : dur;
      const rel = art?.pm ? 0.05 : releaseOf;
      const end = time + Math.max(hold, 0.03);
      const expo = plucked && !art?.pm;
      env.gain.setValueAtTime(1, end);
      if (expo) env.gain.setTargetAtTime(0, end, rel / 3.5); // exponential damp
      else env.gain.linearRampToValueAtTime(0, end + rel);
      if (skip > 0) src.start(time + on0, Math.min(on0 + skip, (src.buffer?.duration ?? 1) * 0.4)); // same moment as before, minus the first ms of the spike
      else src.start(time); // ATTACK: skip past the pick for slurs
      src.stop(end + rel * (expo ? 1.6 : 1));
      if (plucked) {
        // a string can only sound once: replaying a pitch, or playing a close neighbour (same string = legato / hammer-on
        // feel), damps the earlier note that is still ringing. Chord tones (same start) are left alone.
        for (const [pp, prev] of ringing) {
          const near = pp === pitch || isBass || Math.abs(pp - pitch) <= LEGATO_SEMIS;
          if (!near || prev.start >= time - 0.015 || prev.stopAt <= time) continue;
          const fade = pp === pitch ? 0.012 : LEGATO_FADE;
          try {
            prev.env.gain.cancelScheduledValues(time);
            prev.env.gain.setTargetAtTime(0, time, fade / 3);
            prev.src.stop(time + fade * 2.5);
            prev.stopAt = time + fade * 2.5;
          } catch {
            /* already stopped */
          }
        }
        ringing.set(pitch, { src, env, start: time, stopAt: end + rel * (expo ? 1.6 : 1) });
      }
      const v = { src, env, lfo };
      live.add(v);
      src.onended = () => {
        live.delete(v);
        if (ringing.get(pitch)?.src === src) ringing.delete(pitch);
        src.disconnect();
        gain.disconnect();
        if (tail !== gain && tail !== filt) tail.disconnect();
        filt?.disconnect();
        env.disconnect();
        atk.disconnect();
        lfo?.disconnect();
      };
      /** Let go early (a held key): fade out over the release time. */
      return () => {
        const now = ctx.currentTime;
        try {
          env.gain.cancelScheduledValues(now);
          env.gain.setValueAtTime(env.gain.value, now);
          env.gain.linearRampToValueAtTime(0, now + RELEASE);
          src.stop(now + RELEASE + 0.02);
          lfo?.stop(now + RELEASE + 0.02);
        } catch {
          /* already stopped */
        }
      };
    },
    dead(pitch, vel, time) {
      const g = (vel * vel) / 16129;
      // the muted string still gives a dull, very short, low-passed pluck
      voice.play(pitch, 0.04, vel * 0.8, time, { pm: true });
      // and the scratch: a burst of band-passed noise around the note's overtones
      const len = Math.floor(ctx.sampleRate * 0.07);
      const nb = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = nb.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      const src = ctx.createBufferSource();
      src.buffer = nb;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = Math.min(3200, Math.max(500, 440 * Math.pow(2, (pitch - 69) / 12) * 3));
      bp.Q.value = 1.1;
      const out = ctx.createGain();
      out.gain.value = 0.9 * g * GAIN;
      src.connect(bp).connect(out).connect(bus.input as unknown as AudioNode);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        out.disconnect();
      };
      src.start(time);
    },
    setAttack(a) {
      A = a;
    },
    stop() {
      const now = ctx.currentTime;
      for (const { src, env, lfo } of live) {
        try {
          env.gain.cancelScheduledValues(now);
          env.gain.setValueAtTime(env.gain.value, now);
          env.gain.linearRampToValueAtTime(0, now + 0.05);
          src.stop(now + 0.06); // a note scheduled for later never starts
          lfo?.stop(now + 0.06);
        } catch {
          /* already stopped */
        }
      }
    },
    dispose() {
      voice.stop();
      bus.dispose();
    },
  };
  return voice;
}
