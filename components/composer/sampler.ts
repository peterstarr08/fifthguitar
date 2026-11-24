import * as Tone from "tone";
import { CacheStorage, HttpStorage, type Storage } from "smplr";
import type { BendPoint } from "./model";

/*
 * A small sampler over the same General MIDI soundfont files smplr uses, written because smplr keeps each
 * voice's AudioBufferSourceNode private: a note can't change pitch once it has started. Here every note is
 * ONE buffer source whose `detune` is automated, so bends, slides and vibrato are continuous pitch curves
 * with no re-attack, which is what makes a guitar sound like a guitar.
 */

/** What the engine asks of a note beyond pitch / length / velocity. All times are seconds from the note's start. */
export interface Articulation {
  bend?: BendPoint[]; // `t` is a fraction of the note's `dur`
  vib?: boolean;
  pm?: boolean; // palm mute
  /** Glide to `to` (MIDI) starting `at` seconds in and taking `len` seconds; the voice keeps sounding afterwards. */
  slide?: { to: number; at: number; len: number };
}

export interface PitchVoice {
  /** `dur` is how long the string is held (the note, plus a legato slide's target). */
  play(pitch: number, dur: number, vel: number, time: number, art?: Articulation): () => void;
  /** A dead (muted, x) note: the strings slapped under a flat hand, a short pitched thud with a noisy scratch on top. */
  dead(pitch: number, vel: number, time: number): void;
  stop(): void;
  dispose(): void;
}

const KIT = "MusyngKite"; // smplr's default kit, so the sound stays the same as before
const RELEASE = 0.3; // seconds (smplr's default ampRelease)
const GAIN = 5; // smplr's Soundfont extraGain
const VIB_HZ = 5.4;
const VIB_CENTS = 28;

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

/** Load a General MIDI soundfont instrument (e.g. "electric_guitar_clean") as a pitch-bendable voice. */
export async function loadPitchVoice(instrument: string, out: Tone.ToneAudioNode, cacheName: string): Promise<PitchVoice> {
  const ctx = Tone.getContext().rawContext as unknown as AudioContext;
  const storage: Storage = typeof caches !== "undefined" ? new CacheStorage(cacheName) : HttpStorage;
  const url = `https://gleitz.github.io/midi-js-soundfonts/${KIT}/${instrument}-${pickFormat()}.js`;
  const buffers = await decodeAll(ctx, parseMidiJs(await (await storage.fetch(url)).text()));
  if (!buffers.size) throw new Error("No samples decoded");
  const keys = [...buffers.keys()].sort((a, b) => a - b);
  const nearest = (p: number) => keys.reduce((best, k) => (Math.abs(k - p) < Math.abs(best - p) ? k : best), keys[0]);

  const bus = new Tone.Gain(1).connect(out);
  const live = new Set<{ src: AudioBufferSourceNode; env: GainNode; lfo?: OscillatorNode }>();

  const voice: PitchVoice = {
    play(pitch, dur, vel, time, art) {
      const root = nearest(pitch);
      const base = (pitch - root) * 100; // cents from the sample's own pitch
      const src = ctx.createBufferSource();
      src.buffer = buffers.get(root)!;
      const velGain = (vel * vel) / 16129;
      const gain = ctx.createGain();
      gain.gain.value = velGain * GAIN;
      const env = ctx.createGain();
      let tail: AudioNode = gain;
      let filt: BiquadFilterNode | undefined;
      if (art?.pm) {
        // a palm on the bridge soaks up the highs and stops the string almost at once
        filt = ctx.createBiquadFilter();
        filt.type = "lowpass";
        filt.frequency.value = 900 + vel * 8;
        gain.connect(filt);
        tail = filt;
      }
      src.connect(gain);
      tail.connect(env).connect(bus.input as unknown as AudioNode);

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
      const rel = art?.pm ? 0.05 : RELEASE;
      const end = time + Math.max(hold, 0.03);
      env.gain.setValueAtTime(1, end);
      env.gain.linearRampToValueAtTime(0, end + rel);
      src.start(time);
      src.stop(end + rel);
      const v = { src, env, lfo };
      live.add(v);
      src.onended = () => {
        live.delete(v);
        src.disconnect();
        gain.disconnect();
        filt?.disconnect();
        env.disconnect();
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
