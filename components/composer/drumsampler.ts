import * as Tone from "tone";
import { CacheStorage, HttpStorage, type Storage } from "smplr";
import { DRUM_CANON, GM_PADS, padFor, type DrumTweak, type Pad } from "./model";
import { getAudio } from "./persist";

/*
 * Drum sampler: plays real drum-machine samples (the same free kits smplr's DrumMachine uses) through our own tiny
 * voice, so a hit can be tuned, shortened, levelled and layered like the synthesised kits, and starts as one buffer
 * source (cheap even for fast hat rolls). "My Kit" starts from the TR-808 and lets any drum be replaced by a file.
 */

export interface DrumSampleRef {
  key: string; // IndexedDB key of the audio file (persist.ts)
  name: string; // the file's name, for display
}

/** Sampled kit name (the track's preset) -> its manifest. */
export const SAMPLE_KITS: Record<string, string> = {
  "TR-808": "https://smpldsnds.github.io/drum-machines/TR-808/dm.json",
  "Casio RZ1": "https://smpldsnds.github.io/drum-machines/Casio-RZ1/dm.json",
  "LM-2": "https://smpldsnds.github.io/drum-machines/LM-2/dm.json",
  "MFB-512": "https://smpldsnds.github.io/drum-machines/MFB-512/dm.json",
  "Roland CR-8000": "https://smpldsnds.github.io/drum-machines/Roland-CR-8000/dm.json",
  "My Kit": "https://smpldsnds.github.io/drum-machines/TR-808/dm.json",
};
export const SAMPLE_KIT_NAMES = Object.keys(SAMPLE_KITS);
export const isSampleKit = (preset: string) => preset in SAMPLE_KITS;

/** Which sample of a kit plays each of our drum rows: regexes in order of preference, then a pick among the matches. */
const MATCH: Record<number, RegExp[]> = {
  36: [/^kick(?!.*alt)/],
  38: [/^snare/],
  39: [/^clap/],
  42: [/^hihat-clos/, /^hhclosed$/, /^hhclosed/],
  46: [/^hihat-open/, /^hhopen/],
  49: [/^crash/, /^cymba/, /^ride/],
  45: [/^mid-tom/, /^tom-mid/, /^tom-m$/, /^tom-2/, /^tom/],
  37: [/^rimshot/, /^stick-m/, /^stick/, /^clave/],
};
const PREFER = [/50$/, /-m$/, /^[^/-]+$/];

export function pickSamples(samples: string[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const [p, res] of Object.entries(MATCH)) {
    for (const re of res) {
      const hits = samples.filter((s) => re.test(s));
      if (!hits.length) continue;
      out[Number(p)] = PREFER.map((pr) => hits.find((h) => pr.test(h))).find(Boolean) ?? hits[0];
      break;
    }
  }
  return out;
}

const format = () => {
  if (typeof document === "undefined") return "ogg";
  const safari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
  return safari || !document.createElement("audio").canPlayType("audio/ogg") ? "m4a" : "ogg";
};

export interface DrumSamplerVoice {
  trigger(pitch: number, dur: number, vel: number, time: number): void;
  hold(pitch: number, vel: number): () => void;
  setDrums(d: Record<number, DrumTweak>): void;
  setPads(pads: Pad[]): void;
  setDrumSamples(m: Record<number, DrumSampleRef>): void | Promise<unknown>;
  silence(): void;
  dispose(): void;
}

export async function loadDrumKit(kit: string, out: Tone.ToneAudioNode): Promise<DrumSamplerVoice> {
  const ctx = Tone.getContext().rawContext as unknown as AudioContext;
  const storage: Storage = typeof caches !== "undefined" ? new CacheStorage("fifthguitar-samples") : HttpStorage;
  const url = SAMPLE_KITS[kit];
  const manifest = (await (await storage.fetch(url)).json()) as { samples: string[] };
  const base = url.replace("/dm.json", "");
  const picks = pickSamples(manifest.samples);
  const buffers = new Map<number, AudioBuffer>();
  const ext = format();
  await Promise.all(
    Object.entries(picks).map(async ([p, name]) => {
      try {
        const res = await storage.fetch(`${base}/${name}.${ext}`);
        buffers.set(Number(p), await ctx.decodeAudioData(await res.arrayBuffer()));
      } catch {
        /* a drum whose sample won't load stays silent */
      }
    }),
  );
  if (!buffers.size) throw new Error("No drum samples loaded");

  const bus = new Tone.Gain(1).connect(out);
  const defaults = { tune: 0, decay: 1, level: 0, layers: 1, spread: 1.6 };
  let tw: Record<number, DrumTweak> = {};
  const custom = new Map<number, AudioBuffer>();
  let sig = "";
  const live = new Map<number, Set<{ src: AudioBufferSourceNode; g: GainNode }>>();
  let pads: Pad[] = GM_PADS;
  const eff = (pad: Pad) => {
    const u = tw[pad.note] ?? {};
    return { tune: (u.tune ?? 0) + (pad.tune ?? 0), decay: (u.decay ?? 1) * (pad.decay ?? 1), level: (u.level ?? 0) + (pad.level ?? 0), layers: u.layers ?? defaults.layers, spread: u.spread ?? defaults.spread };
  };

  const stopPitch = (p: number, at: number) => {
    live.get(p)?.forEach(({ src, g }) => {
      try {
        g.gain.cancelScheduledValues(at);
        g.gain.setTargetAtTime(0, at, 0.01);
        src.stop(at + 0.06);
      } catch {
        /* already ended */
      }
    });
  };

  const play = (note: number, vel: number, time: number) => {
    const pad = padFor(pads, note);
    if (!pad) return; // a note with no pad is silent
    const pitch = DRUM_CANON[pad.sound];
    const buf = custom.get(pad.note) ?? buffers.get(pitch);
    if (!buf) return;
    const w = eff(pad);
    const t0 = Math.max(time, ctx.currentTime);
    if (pitch === 42) stopPitch(46, t0); // a closed hat chokes the open one
    const lin = Math.pow(10, w.level / 20) * Math.pow(vel / 127, 1.3);
    const cymbal = pitch === 42 || pitch === 46 || pitch === 49;
    const layers = cymbal ? Math.min(4, Math.max(1, Math.round(w.layers))) : 1;
    for (let i = 0; i < layers; i++) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.pow(2, w.tune / 12) * Math.pow(w.spread, i);
      const g = ctx.createGain();
      g.gain.value = (lin * (i ? 0.7 : 1)) / Math.sqrt(layers);
      src.connect(g);
      Tone.connect(g, bus);
      src.start(t0); // must start before stop() is scheduled below
      if (w.decay < 0.999) {
        const len = (buf.duration / src.playbackRate.value) * w.decay;
        g.gain.setValueAtTime(g.gain.value, t0);
        g.gain.setTargetAtTime(0, t0 + Math.max(0.005, len * 0.5), Math.max(0.005, len / 8));
        src.stop(t0 + len + 0.05);
      }
      const entry = { src, g };
      let set = live.get(pitch);
      if (!set) live.set(pitch, (set = new Set()));
      set.add(entry);
      src.onended = () => {
        set!.delete(entry);
        src.disconnect();
        g.disconnect();
      };
    }
  };

  return {
    trigger: (pitch, _dur, vel, time) => play(pitch, vel, time),
    hold(pitch, vel) {
      play(pitch, vel, ctx.currentTime + 0.003);
      return () => {};
    },
    setDrums: (d) => {
      tw = d;
    },
    setPads: (p) => {
      pads = p;
    },
    setDrumSamples: (m) => {
      const next = JSON.stringify(m);
      if (next === sig) return;
      sig = next;
      custom.clear();
      return Promise.all(Object.entries(m).map(([p, ref]) =>
        getAudio(ref.key)
          .then(async (blob) => {
            if (!blob || sig !== next) return;
            custom.set(Number(p), await ctx.decodeAudioData(await blob.arrayBuffer()));
          })
          .catch(() => {
            /* a missing or undecodable file leaves the kit's own sample */
          }),
      ));
    },
    silence: () => {
      const now = ctx.currentTime;
      for (const p of live.keys()) stopPitch(p, now);
    },
    dispose: () => {
      bus.dispose();
    },
  };
}
