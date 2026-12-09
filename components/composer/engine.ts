import * as Tone from "tone";
import { audioData } from "./audio";
import { flatEq } from "./eq";
import { buildDevice, chainOf, type Built } from "./fxchain";
import { createVoice, type Voice } from "./instruments";
import { PATCHES, type Patch } from "./synth";
import { GM_PADS, MIX_DEFAULT, PPQ, barTicks, beatTicks, clipTps, fadeCurve, itemFactor, ownerOf, srcLen, ticksPerSec, totalTicks, withCrossfades, type FadeShape, type FxDevice, type Note, type Track } from "./model";
import { ATTACK_DEFAULTS } from "./sampler";
import type { Store } from "./store";

interface Strip {
  channel: Tone.Channel;
  voice: Voice | null;
  key: string; // kind/preset the current voice was built for
  sampSig?: string; // the drum sample files last applied to the voice
  attackSig?: string; // the attack settings last applied to the voice
  padSig?: string; // the drum pads last applied to the voice
  drumSig?: string; // the drum tweaks last applied to the voice
  patchSig?: string; // the synth patch last applied to the voice
  meter: Tone.Meter;
  token: number; // guards against a stale async load finishing after a preset change
  input: Tone.Gain; // the source (voice + audio clips) feeds this; the chain starts here
  chain: Built[]; // the live effect devices, in order (the EQ is not in here: it is the strip's own eqIn / filters; duck devices are)
  chainSig?: string; // ids + types of the active devices the wiring was built for
  chainToken: number;
  chainP: Map<number, string>; // last parameter values pushed to each device
  // audio tracks only
  eqIn?: Tone.Gain;
  eqOut?: Tone.Gain; // stable end of the EQ block (the band filters between eqIn and eqOut come and go with the band count)
  filters?: Tone.Filter[];
  analyser?: Tone.Analyser; // after the EQ
  preAnalyser?: Tone.Analyser; // before the EQ, made the first time the EQ editor asks for it
  eqKey?: string;
  wasMute?: boolean;
}

type SongPlayer = Tone.Player | Tone.GrainPlayer;

// Tone's default context asks the browser for the smallest output buffer ("interactive"), which underruns (audible
// crackle / stutter) as tracks pile up. A DAW mostly plays pre-recorded material, so trade ~100 ms of latency for
// stability. Done once, before any node exists (no module creates Tone nodes at import time); the flag survives HMR.
const g = globalThis as { __fgAudioCtx?: boolean };
if (typeof window !== "undefined" && !g.__fgAudioCtx) {
  g.__fgAudioCtx = true;
  Tone.setContext(new Tone.Context({ latencyHint: "playback" }));
}

const LOOKAHEAD = 0.35; // seconds scheduled ahead of the audio clock
const PUMP_MS = 25;
/** The note a gliding note slides into: the first note on the track that starts later. */
function slideTargetIndex(n: Note[], i: number) {
  let j = i + 1;
  while (j < n.length && n[j].tick === n[i].tick) j++;
  return j < n.length ? j : -1;
}
/** Is n[i] the landing note of an earlier slide (so a bendable voice keeps sounding instead of re-picking it)? */
function isSlideTarget(n: Note[], i: number) {
  if (n[i].glide) return false;
  for (let k = i - 1; k >= 0 && i - k <= 16; k--) {
    if (n[k].glide && n[k].tick < n[i].tick && n[k].pitch !== n[i].pitch && slideTargetIndex(n, k) === i) return true;
  }
  return false;
}

/** EQ cut slope (true dB / octave) -> Tone.Filter rolloff. */
const SLOPE_ROLLOFF: Record<number, -12 | -24 | -48 | -96> = { 12: -12, 24: -24, 36: -48, 48: -96 };
const RENDER_PRE = 0.05; // silence before the first note of an offline render (cut off again)
const RENDER_STEP = 0.5; // an offline render pauses this often (audio seconds) to get its next notes
const RENDER_AHEAD = RENDER_STEP + 0.25; // how far past each pause notes are created
/** An offline render is running: Tone's global context is not the live one, so the live engine must not create nodes. */
let rendering = false;

/**
 * Audio engine. Owns Tone nodes (one channel strip + voice per track) and a look-ahead scheduler
 * driven by setInterval, so playback keeps going when rAF is paused in a background tab. The
 * project is read live each pump; there is no event queue to rebuild after an edit.
 */
export class Engine {
  /** the context this engine's nodes live in (the live one, or an offline render's) */
  private ctx = Tone.getContext();
  /** voices, effect chains and samples still being built (a render waits for them) */
  private pending = new Set<Promise<unknown>>();
  private strips = new Map<number, Strip>();
  private limiter = new Tone.Limiter(-1).toDestination();
  /** Everything feeds this (master fader), then the limiter. */
  private master = new Tone.Volume(0).connect(this.limiter);
  private masterMeter = new Tone.Meter({ smoothing: 0.85 });
  private mixSig = "";
  private click = new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 } }).connect(
    new Tone.Gain(0.25).connect(this.master),
  );
  private lastClick = -1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private posTick = 0;
  /** The marker: where the user last clicked / seeked. With `store.playFrom === "marker"`, Play starts here and Stop returns here. */
  editTick = 0;
  private anchorCtx = 0;
  private anchorTick = 0;
  private anchorTempo = 0;
  private scheduled = 0;
  private songs = new Map<string, { p: SongPlayer; g: Tone.Gain }>();
  private clipSig = new Map<number, string>();
  /** Bumped whenever playback is (re)anchored, so external followers (YouTube) know to re-seek. */
  anchorVersion = 0;
  private off: () => void;

  /** `offline`: a throwaway copy used by `render`; it neither follows the store nor reports back to it. */
  constructor(
    private store: Store,
    private offline = false,
  ) {
    this.off = offline ? () => {} : store.onChange((kind) => {
      if (rendering) return; // render() re-syncs when it is done
      if (kind === "mixer" || kind === "preset" || kind === "project") this.sync();
      if (kind === "project" && this.store.playing && this.store.project.tempo !== this.anchorTempo) this.reanchor(this.tick());
      else if (kind === "project" && this.store.playing && this.clipsChanged()) this.reanchor(this.tick());
      else if (kind === "project") this.clipsChanged(); // keep the signatures current while stopped
    });
    this.limiter.connect(this.masterMeter);
    this.sync();
  }

  private await(work: Promise<unknown>) {
    this.pending.add(work);
    const done = () => this.pending.delete(work);
    work.then(done, done);
  }

  private async built() {
    while (this.pending.size) await Promise.all(this.pending);
  }

  /** Meter reading in dB for a track (-Infinity = silent / unknown). */
  level(trackId: number): number {
    const v = this.strips.get(trackId)?.meter.getValue();
    return typeof v === "number" ? v : Array.isArray(v) ? Math.max(...v) : -Infinity;
  }
  masterLevel(): number {
    const v = this.masterMeter.getValue();
    return typeof v === "number" ? v : Array.isArray(v) ? Math.max(...v) : -Infinity;
  }

  private applyMix() {
    const m = { ...MIX_DEFAULT, ...this.store.project.mix };
    const sig = JSON.stringify(m);
    if (sig === this.mixSig) return;
    this.mixSig = sig;
    this.master.volume.value = m.master;
  }

  // ---- tracks ----

  /** Make strips match the project: build/rebuild voices, apply volume/pan/mute/solo/EQ. */
  sync() {
    const { tracks } = this.store.project;
    const anySolo = tracks.some((t) => t.solo);
    this.applyMix();
    let restartSongs = false;
    for (const t of tracks) {
      let s = this.strips.get(t.id);
      if (!s) {
        const channel = new Tone.Channel().connect(this.master);
        const input = new Tone.Gain(1);
        const meter = new Tone.Meter({ smoothing: 0.85 });
        channel.connect(meter);
        s = { channel, input, voice: null, key: "", token: 0, chain: [], chainToken: 0, chainP: new Map(), meter };
        // every strip has the 8-band EQ block; rebuildChain wires source -> devices (the EQ wherever its device sits) -> channel
        this.buildEq(s);
        input.connect(s.eqIn!);
        this.strips.set(t.id, s);
      }
      s.channel.volume.value = t.vol;
      s.channel.pan.value = t.pan;
      const muted = anySolo ? !t.solo : t.mute;
      s.channel.mute = muted;
      this.applyEq(t, s);
      this.applyChain(t, s);
      // clips on a muted track aren't decoded / stretched at all, so un-muting during playback has to start them
      if (s.wasMute !== undefined && s.wasMute !== muted && t.clips?.length) restartSongs = true;
      s.wasMute = muted;
      if (t.kind === "none") {
        // no instrument: MIDI on this track is silent; drop a voice left over from a previous instrument
        if (s.voice || s.key) {
          s.token++;
          s.voice?.dispose();
          s.voice = null;
          s.key = "";
          s.patchSig = undefined;
          s.drumSig = undefined;
          s.sampSig = undefined;
          s.attackSig = undefined;
          this.store.loading.delete(t.id);
        }
        continue;
      }
      const key = `${t.kind}/${t.preset}/${t.kit ?? ""}`;
      if (s.key !== key) this.await(this.load(t, s, key));
      if (s.key === key && s.voice?.setAttack) {
        const sig = JSON.stringify(t.attack ?? null);
        if (sig !== s.attackSig) {
          s.attackSig = sig;
          s.voice.setAttack(t.attack ?? ATTACK_DEFAULTS);
        }
      }
      if (s.key === key && s.voice?.setPads) {
        const sig = JSON.stringify(t.pads ?? null);
        if (sig !== s.padSig) {
          s.padSig = sig;
          s.voice.setPads(t.pads ?? GM_PADS);
        }
      }
      if (s.key === key && s.voice?.setDrums) {
        const sig = JSON.stringify(t.drums ?? {});
        if (sig !== s.drumSig) {
          s.drumSig = sig;
          s.voice.setDrums(t.drums ?? {});
        }
      }
      if (s.key === key && s.voice?.setDrumSamples) {
        const sig = JSON.stringify(t.drumSamples ?? {});
        if (sig !== s.sampSig) {
          s.sampSig = sig;
          this.await(Promise.resolve(s.voice.setDrumSamples(t.drumSamples ?? {})));
        }
      }
      if (s.key === key && s.voice?.setPatch) {
        const p = this.patchOf(t);
        const sig = JSON.stringify(p);
        if (p && sig !== s.patchSig) {
          s.patchSig = sig;
          s.voice.setPatch(p);
        }
      }
    }
    for (const [id, s] of this.strips) {
      if (tracks.some((t) => t.id === id)) continue;
      this.stopTrackSongs(id);
      s.token++;
      s.voice?.dispose();
      s.filters?.forEach((f) => f.dispose());
      s.eqIn?.dispose();
      s.eqOut?.dispose();
      s.analyser?.dispose();
      s.preAnalyser?.dispose();
      s.chainToken++;
      s.chain.forEach((b) => b.nodes.forEach((n) => n.dispose()));
      s.input.dispose();
      s.meter.dispose();
      s.channel.dispose();
      this.strips.delete(id);
    }
    if (restartSongs && this.store.playing) this.reanchor(this.tick());
  }

  /**
   * Keep the strip's effect chain in step with the track: rebuild the wiring when devices are added / removed / reordered /
   * bypassed (source -> device 1 -> ... -> channel, the EQ being the strip's own filter block wherever its device sits),
   * and just push new parameter values otherwise so dragging a slider never glitches.
   */
  private applyChain(t: Track, s: Strip) {
    const active = chainOf(t).filter((d) => d.on);
    const sig = active.map((d) => `${d.id}:${d.type}`).join("|");
    if (sig !== s.chainSig) {
      s.chainSig = sig;
      this.await(this.rebuildChain(s, active));
      return;
    }
    for (const b of s.chain) {
      const d = active.find((x) => x.id === b.id);
      const ps = d ? JSON.stringify(d.p) : "";
      if (d && s.chainP.get(b.id) !== ps) {
        s.chainP.set(b.id, ps);
        b.set(d);
      }
    }
  }

  private async rebuildChain(s: Strip, active: FxDevice[]) {
    const token = ++s.chainToken;
    const old = new Map(s.chain.map((b) => [b.id, b]));
    const made: Built[] = [];
    const built = new Map<number, Built>();
    for (const d of active) {
      if (d.type === "eq") continue;
      const keep = old.get(d.id);
      if (keep) built.set(d.id, keep);
      else {
        const b = await buildDevice(d);
        made.push(b);
        built.set(d.id, b);
      }
    }
    if (token !== s.chainToken) return void made.forEach((b) => b.nodes.forEach((n) => n.dispose()));
    const eqOut = s.eqOut!;
    s.input.disconnect();
    old.forEach((b) => b.output.disconnect());
    eqOut.disconnect();
    let prev: Tone.ToneAudioNode = s.input;
    for (const d of active) {
      const seg = d.type === "eq" ? { input: s.eqIn!, output: eqOut } : built.get(d.id)!;
      prev.connect(seg.input);
      prev = seg.output;
    }
    prev.connect(s.channel);
    eqOut.connect(s.analyser!);
    for (const [id, b] of old) if (!built.has(id)) b.nodes.forEach((n) => n.dispose());
    s.chain = [...built.values()];
    s.chainP.clear();
    for (const d of active) {
      const b = built.get(d.id);
      if (!b) continue;
      s.chainP.set(d.id, JSON.stringify(d.p));
      b.set(d);
    }
  }

  /** Put every duck device back at full level (transport stopped or re-anchored). */
  private resetDuck() {
    this.strips.forEach((s) => {
      for (const b of s.chain) {
        if (b.type !== "duck") continue;
        const g = (b.input as Tone.Gain).gain;
        g.cancelScheduledValues(0);
        g.value = 1;
      }
    });
  }

  /** The strip's EQ block: eqIn -> one filter per band -> eqOut (no bands = a straight wire), with an analyser after it. */
  private buildEq(s: Strip) {
    s.eqIn = new Tone.Gain(1);
    s.eqOut = new Tone.Gain(1);
    s.filters = [];
    s.eqIn.connect(s.eqOut);
    s.eqOut.connect(s.channel);
    s.analyser = new Tone.Analyser("fft", 4096);
    s.analyser.smoothing = 0.6;
    s.eqOut.connect(s.analyser);
  }

  /** Make the block hold exactly `n` band filters (only when the band count changed). */
  private eqFilters(s: Strip, n: number) {
    if (s.filters!.length === n) return;
    s.eqIn!.disconnect();
    s.filters!.forEach((f) => f.dispose());
    s.filters = Array.from({ length: n }, () => new Tone.Filter({ type: "peaking", frequency: 1000, gain: 0 }));
    s.eqIn!.chain(...s.filters, s.eqOut!);
    if (s.preAnalyser) s.eqIn!.connect(s.preAnalyser);
  }

  private applyEq(t: Track, s: Strip) {
    const eq = t.eq ?? flatEq();
    const solo = t.eqSolo !== undefined && t.eqSolo < eq.length ? t.eqSolo : -1;
    const key = JSON.stringify([eq, solo]);
    if (key === s.eqKey || !s.filters) return;
    s.eqKey = key;
    this.eqFilters(s, eq.length);
    eq.forEach((b, i) => {
      const f = s.filters![i];
      const setRolloff = (r: -12 | -24 | -48 | -96) => {
        if (f.rolloff !== r) f.rolloff = r;
      };
      if (i === solo) {
        // audition: hear only this band's slice of the spectrum
        setRolloff(-12);
        f.set({ type: "bandpass", frequency: Math.min(20000, Math.max(10, b.freq || 1000)), Q: Math.max(b.q || 0, 1.5) });
      } else if (solo >= 0 || !b.on) {
        setRolloff(-12);
        f.set({ type: "peaking", gain: 0 }); // transparent
      } else {
        const hl = b.type === "highpass" || b.type === "lowpass";
        // Tone.Filter cascades 1 / 2 / 3 / 4 biquads for -12 / -24 / -48 / -96, i.e. 12 / 24 / 36 / 48 dB per octave
        setRolloff(hl ? SLOPE_ROLLOFF[b.slope] ?? -24 : -12);
        // Tone rejects Q < 0 (and non-finite values throw inside the scheduler): never pass a band value it would refuse
        const fin = (v: number, d: number) => (Number.isFinite(v) ? v : d);
        f.set({ type: b.type, frequency: Math.min(20000, Math.max(10, fin(b.freq, 1000))), Q: Math.max(0.0001, fin(b.q, 1)), gain: Math.max(-40, Math.min(40, fin(b.gain, 0))) });
      }
    });
  }

  /** The spectrum after the EQ (`post`) or before it (`pre`, created on first use). */
  analyser(trackId: number, which: "pre" | "post" = "post") {
    const s = this.strips.get(trackId);
    if (!s) return null;
    if (which === "post") return s.analyser ?? null;
    if (!s.preAnalyser && s.eqIn && !rendering) {
      s.preAnalyser = new Tone.Analyser("fft", 4096);
      s.preAnalyser.smoothing = 0.6;
      s.eqIn.connect(s.preAnalyser);
    }
    return s.preAnalyser ?? null;
  }

  /** Combined EQ magnitude response (linear) at `n` log-spaced points from 20 Hz to 20 kHz. */
  eqResponse(trackId: number, n: number): Float32Array {
    const out = new Float32Array(n).fill(1);
    for (const f of this.strips.get(trackId)?.filters ?? []) {
      const r = f.getFrequencyResponse(n);
      for (let i = 0; i < n; i++) out[i] *= r[i];
    }
    return out;
  }

  // ---- imported songs ----

  /** True when any song's clips / alignment differ from what is scheduled (and records the new state). */
  private clipsChanged() {
    let changed = false;
    const p = this.store.project;
    for (const t of p.tracks) {
      const sig = JSON.stringify([t.clips, (t.clips ?? []).map((c) => p.sources?.[c.src]?.bpm)]);
      if (this.clipSig.get(t.id) !== sig) {
        if (this.clipSig.has(t.id)) changed = true;
        this.clipSig.set(t.id, sig);
      }
    }
    return changed;
  }

  private stopSong(key: string, at?: number) {
    const e = this.songs.get(key);
    if (!e) return;
    this.songs.delete(key);
    try {
      e.p.stop(at);
    } catch {
      /* never started */
    }
    const wait = Math.max(0, (at ?? 0) - this.now()) * 1000 + 600;
    setTimeout(() => {
      e.p.dispose();
      e.g.dispose();
    }, wait);
  }

  private stopTrackSongs(trackId: number, at?: number) {
    for (const k of [...this.songs.keys()]) if (k.startsWith(`${trackId}:`)) this.stopSong(k, at);
  }

  /** (Re)start every clip of every imported song so that timeline `tick` plays at AudioContext time `at`. */
  private startSongs(tick: number, at: number) {
    const proj = this.store.project;
    for (const t of proj.tracks) {
      this.stopTrackSongs(t.id, at);
      if (!t.clips?.length) continue;
      const s = this.strips.get(t.id);
      if (!s || s.channel.mute) continue; // a muted track is silent: don't decode or stretch its clips
      const secPerTick = 1 / (proj.tempo * PPQ / 60); // timeline seconds per tick
      // overlapping clips crossfade (equal power) over the overlap, like Reaper's auto-crossfade
      for (const c of withCrossfades(t.clips, (x) => clipTps(proj, x))) {
        const source = proj.sources?.[c.src];
        const data = audioData.get(c.src);
        if (!source || !data) continue;
        const rate = proj.tempo / source.bpm;
        const tps = ticksPerSec(source);
        const endTick = c.tick + c.len * tps;
        if (endTick <= tick || c.len <= 0.001 || (this.until !== null && c.tick >= this.until)) continue;
        const into = Math.max(0, (tick - c.tick) / tps); // source seconds already played when we join
        const delay = Math.max(0, (c.tick - tick) * secPerTick);
        const left = c.len - into; // source seconds still to play
        const t0 = at + delay;
        const t1 = t0 + left / rate;
        // Pitch-preserving time-stretch only when the tempo differs from the song's.
        const p: SongPlayer =
          Math.abs(rate - 1) < 0.005
            ? new Tone.Player(data.buffer)
            : new Tone.GrainPlayer({ url: data.buffer, playbackRate: rate, grainSize: 0.1, overlap: 0.05 });
        const g = new Tone.Gain(0);
        p.connect(g);
        g.connect(s.input); // clips are a source like the voice: they go through the whole rig
        // gain + fades (fades are in source seconds, so they last fade / rate on the timeline)
        const fi = Math.min(c.fadeIn, c.len);
        const fo = Math.min(c.fadeOut, c.len);
        const inShape = c.xIn ? (c.shape ?? "eq") : c.shape; // an overlap crossfades equal-power unless the clip picked a curve
        const outShape = c.xOut ? (c.shape ?? "eq") : c.shape;
        // the curves are drawn as short linear segments (Web Audio only has linear / exponential ramps)
        const ramp = (from: number, secs: number, x0: number, shape: FadeShape | undefined, falling: boolean) => {
          const n = Math.max(2, Math.min(40, Math.ceil(secs * 30)));
          const at = (x: number) => c.gain * fadeCurve(shape, falling ? 1 - x : x);
          g.gain.setValueAtTime(at(x0), from);
          for (let k = 1; k <= n; k++) g.gain.linearRampToValueAtTime(at(x0 + ((1 - x0) * k) / n), from + (secs * k) / n);
        };
        if (fi > 0 && into < fi) {
          ramp(t0, (fi - into) / rate, into / fi, inShape, false);
          g.gain.setValueAtTime(c.gain, t0 + (fi - into) / rate);
        } else g.gain.setValueAtTime(c.gain, t0);
        if (fo > 0) {
          const from = Math.max(into, c.len - fo, fi); // source second where the fade-out begins (or where we join inside it)
          ramp(t0 + (from - into) / rate, (c.len - from) / rate, (from - (c.len - fo)) / fo, outShape, true);
        }
        p.start(t0, c.off + into);
        const cut = this.until === null ? Infinity : at + (this.until - tick) * secPerTick; // a rendered excerpt ends here
        if (cut < t1 && p instanceof Tone.Player) p.fadeOut = 0.02;
        p.stop(Math.min(t1 + 0.02, cut));
        this.songs.set(`${t.id}:${c.id}`, { p, g });
      }
    }
  }

  /** The synth-engine patch a track should be playing: its edited copy (while it matches the preset) or the factory one. */
  private patchOf(t: Track): Patch | undefined {
    return t.synth && t.synth.base === t.preset ? t.synth.patch : PATCHES[t.preset];
  }

  private async load(t: Track, s: Strip, key: string) {
    s.key = key;
    const token = ++s.token;
    if (!this.offline) {
      this.store.loading.add(t.id);
      this.store.emit("project");
    }
    const old = s.voice;
    s.voice = null;
    old?.dispose();
    try {
      const pat = this.patchOf(t);
      s.patchSig = pat ? JSON.stringify(pat) : undefined;
      const v = await createVoice(t.kind, t.preset, s.input, pat, t.kit);
      if (token !== s.token) return v.dispose();
      s.voice = v;
      s.drumSig = undefined;
      s.padSig = undefined;
      s.sampSig = undefined;
      s.attackSig = undefined;
    } finally {
      if (token === s.token && !this.offline) {
        this.store.loading.delete(t.id);
        this.store.emit("project");
      }
    }
  }

  /** Re-anchor playback after the song's tempo/offset changed under a running transport. */
  refresh() {
    if (this.store.playing) this.reanchor(this.tick());
  }

  /** Browsers need a user gesture before audio runs; call from pointer/key handlers. */
  unlock() {
    return rendering ? Promise.resolve() : Tone.start();
  }

  /** Start a note on a track and hold it until the returned function is called (keyboard player). Voices that can't hold play a short note. */
  noteOn(trackId: number, pitch: number, vel = 100): () => void {
    const v = this.strips.get(trackId)?.voice;
    if (!v || rendering || this.ctx.state !== "running") return () => {};
    if (v.hold) return v.hold(pitch, vel);
    v.trigger(pitch, 0.4, vel, this.now() + 0.005);
    return () => {};
  }

  preview(trackId: number, pitch: number, vel = 100) {
    const v = this.strips.get(trackId)?.voice;
    if (!v || rendering || this.ctx.state !== "running") return;
    v.trigger(pitch, 0.25, vel, this.now() + 0.01);
  }

  // ---- transport ----

  private get spt() {
    return 60 / (this.store.project.tempo * PPQ); // seconds per tick
  }
  private now() {
    return this.ctx.currentTime;
  }

  /** Current playhead in ticks (sample-accurate while playing). */
  tick(): number {
    if (!this.store.playing) return this.posTick;
    const end = totalTicks(this.store.project);
    const { lo, hi } = this.bounds();
    let t = this.anchorTick + (this.now() - this.anchorCtx) / this.spt;
    if (t < 0) {
      // after a loop wrap the scheduler is ahead of the audio: the playhead is still near the end. Right after Play / a seek the anchor
      // is ~50 ms in the future instead: hold the start (wrapping here threw the playhead, and the followed view, to the end for a moment)
      t = this.wrapped ? t + (hi - lo) : this.anchorTick;
    }
    return Math.min(t, end);
  }

  private wrapped = false; // the loop wrapped since the last reanchor
  private reanchor(tick: number) {
    this.wrapped = false;
    this.anchorCtx = this.now() + 0.05;
    this.anchorTick = tick;
    this.anchorTempo = this.store.project.tempo;
    this.scheduled = tick;
    this.anchorVersion++;
    this.resetDuck();
    this.startSongs(tick, this.anchorCtx);
  }

  async play() {
    if (this.store.playing || rendering) return;
    await this.unlock();
    const end = totalTicks(this.store.project);
    const { lo, hi } = this.bounds();
    if (this.posTick >= end) this.posTick = 0;
    if (this.selLoop() && (this.posTick < lo || this.posTick >= hi)) this.posTick = lo; // start inside the loop region
    this.reanchor(this.posTick);
    this.store.playing = true;
    this.timer = setInterval(this.pump, PUMP_MS);
    this.store.emit("project");
  }

  /** Stop and keep the playhead where it is (or return to `to`). */
  stop(to?: number) {
    const wasPlaying = this.store.playing;
    if (this.store.playing) {
      this.posTick = this.tick();
      this.store.playing = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.strips.forEach((s) => s.voice?.silence());
      this.resetDuck();
      [...this.songs.keys()].forEach((k) => this.stopSong(k));
    }
    if (to !== undefined) {
      this.posTick = to;
      this.editTick = to;
    } else if (wasPlaying && this.store.playFrom === "marker") this.posTick = this.editTick; // Stop goes back to the marker
    this.store.emit("project");
  }

  /** In an offline render: the tick where the music ends (no note or clip sounds past it). */
  private until: number | null = null;

  /**
   * Render the project (or the ticks `from`..`to`) to stereo PCM, offline: a second copy of this engine is built in an
   * OfflineAudioContext and the browser computes the result. Nothing plays and the audio clock waits for us, so a busy page
   * can't affect the sound. The render pauses every RENDER_STEP so notes are created just before they sound (thousands of
   * nodes created up front are all processed for the whole piece: many times slower). Sample 0 is tick `from`; `tail`
   * seconds follow `to` so reverb / delay ring out. Tone's global context is the offline one meanwhile, so the live engine
   * holds still until it is done. Resolves with null if `cancelled()`.
   */
  async render(
    opts: { from?: number; to?: number; tail?: number; onProgress?: (pct: number) => void; cancelled?: () => boolean } = {},
  ): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number } | null> {
    if (rendering) throw new Error("a render is already running");
    this.stop();
    const total = totalTicks(this.store.project);
    const to = Math.max(1, Math.min(total, opts.to ?? total));
    const from = Math.max(0, Math.min(to - 1, opts.from ?? 0));
    const seconds = (to - from) * this.spt + (opts.tail ?? 2.5);
    const live = Tone.getContext();
    const rate = live.sampleRate;
    const length = Math.round(seconds * rate);
    const skip = Math.round(RENDER_PRE * rate);
    // the browser's own context, not Tone's wrapped one: the wrapper only wires up nodes that exist when rendering starts
    const native = new OfflineAudioContext(2, skip + length, rate);
    const context = new Tone.OfflineContext(native);
    rendering = true;
    let copy: Engine | null = null;
    try {
      await this.built(); // nothing of ours may still be creating nodes when the global context changes
      Tone.setContext(context);
      copy = new Engine(this.store, true);
      await copy.settle();
      const engine = copy;
      // Tone's own offline clock only runs all at once, so it is stepped here along with the render
      const clock = context as unknown as { _currentTime: number; emit: (event: "tick") => void };
      let failed: unknown;
      /** create what sounds before `time` + RENDER_AHEAD, then let Tone's timers (synth voices, grains) catch up */
      const feed = (time: number) => {
        if (failed || opts.cancelled?.()) return; // nothing more to play: the rest renders quickly
        try {
          engine.scheduleUpTo(time + RENDER_AHEAD);
          while (clock._currentTime < time + RENDER_AHEAD) {
            clock.emit("tick");
            clock._currentTime += 128 / rate;
          }
          opts.onProgress?.(Math.min(1, time / seconds));
        } catch (e) {
          failed = e;
        }
      };
      engine.start(from, to);
      feed(0);
      for (let t = RENDER_STEP; t < (skip + length) / rate - 0.01; t += RENDER_STEP)
        void native.suspend(t).then(() => {
          feed(t);
          return native.resume();
        });
      const out = await native.startRendering();
      if (failed) throw failed;
      if (opts.cancelled?.()) return null;
      const take = (c: number) => out.getChannelData(c).slice(skip, skip + length);
      return { left: take(0), right: take(1), sampleRate: rate };
    } finally {
      copy?.dispose();
      Tone.setContext(live);
      rendering = false;
      this.sync(); // whatever changed in the project meanwhile
    }
  }

  /** Offline copy: wait for voices, effects and impulse responses; the second pass applies pads, tweaks and samples to the loaded voices. */
  private async settle() {
    await this.built();
    this.sync();
    await this.built();
  }

  /** Offline copy: anchor tick `from` just after the start and put the audio clips on the timeline. */
  private start(from: number, to: number) {
    this.until = to;
    this.anchorTick = this.scheduled = from;
    this.anchorCtx = RENDER_PRE;
    this.startSongs(from, RENDER_PRE);
  }

  /** Offline copy: schedule the notes that sound before audio time `time`. */
  private scheduleUpTo(time: number) {
    const to = Math.min(this.until!, this.anchorTick + (time - this.anchorCtx) / this.spt);
    if (to <= this.scheduled) return;
    this.range(this.scheduled, to);
    this.scheduled = to;
  }

  toggle() {
    return this.store.playing ? this.stop() : this.play();
  }

  seek(tick: number) {
    const t = Math.max(0, Math.min(tick, totalTicks(this.store.project)));
    this.editTick = t;
    if (this.store.playing) {
      this.strips.forEach((s) => s.voice?.silence());
      this.reanchor(t);
    } else {
      this.posTick = t;
    }
  }

  /** The ticks playback cycles through: the selection while Loop selection is on, else the whole project. */
  private selLoop() {
    const r = this.store.loopRange;
    return this.store.loopSel && !!r && r.to > r.from;
  }

  private bounds() {
    const total = totalTicks(this.store.project);
    const r = this.selLoop() ? this.store.loopRange : null;
    return r && r.to > r.from ? { lo: Math.min(r.from, total), hi: Math.min(r.to, total) } : { lo: 0, hi: total };
  }

  private pump = () => {
    const { lo, hi: end } = this.bounds();
    const horizon = this.now() + LOOKAHEAD;
    for (let guard = 0; guard < 4; guard++) {
      const to = this.anchorTick + (horizon - this.anchorCtx) / this.spt;
      if (this.scheduled >= to) return;
      if (to < end) {
        this.range(this.scheduled, to);
        this.scheduled = to;
        return;
      }
      this.range(this.scheduled, end);
      if (!this.store.loop && !this.selLoop()) {
        this.scheduled = end;
        if (this.now() >= this.anchorCtx + (end - this.anchorTick) * this.spt) this.stop(this.store.playFrom === "marker" ? this.editTick : 0);
        return;
      }
      // wrap to the start; shift the anchor so tick 0 lines up with the loop point in audio time
      this.anchorCtx += (end - this.anchorTick) * this.spt;
      this.anchorTick = lo;
      this.wrapped = true;
      this.scheduled = lo;
      this.anchorVersion++;
      this.startSongs(lo, this.anchorCtx);
    }
  };

  /** Schedule every note starting in [from, to). */
  private range(from: number, to: number) {
    const p = this.store.project;
    const spt = this.spt;
    const time = (tk: number) => this.anchorCtx + (tk - this.anchorTick) * spt;
    const kicks: number[] = []; // audio times of kick hits, for the sidechain duck
    for (const t of p.tracks) {
      const strip = this.strips.get(t.id);
      const voice = strip?.voice;
      if (!voice || !strip) continue;
      const n = t.notes;
      let lo = 0;
      let hi = n.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (n[mid].tick < from) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < n.length && n[i].tick < to; i++) {
        const note = n[i];
        // MIDI items: their gain / fades scale the velocity and nothing rings past the item's end
        const owner = t.items ? ownerOf(t.items, note) : undefined;
        if (owner && note.tick >= owner.tick + owner.len) continue; // in the silent tail of a trimmed item: kept, not played
        const vel = owner ? Math.max(1, Math.min(127, Math.round(note.vel * itemFactor(owner, note.tick)))) : note.vel;
        const held = owner ? Math.max(1, Math.min(note.dur, owner.tick + owner.len - note.tick)) : note.dur;
        const dur = this.until === null ? held : Math.max(1, Math.min(held, this.until - note.tick));
        if (t.kind === "drums") {
          if (note.pitch === 36 && !strip.channel.mute) kicks.push(time(note.tick));
          voice.trigger(note.pitch, dur * spt, vel, time(note.tick));
        } else {
          if (note.dead) {
            if (voice.dead) voice.dead(note.pitch, vel, time(note.tick));
            else voice.trigger(note.pitch, 0.03, vel * 0.3, time(note.tick));
            continue;
          }
          const bendable = !!voice.bendable;
          if (bendable && isSlideTarget(n, i)) continue; // the slide into it is still sounding
          const ti = note.glide ? slideTargetIndex(n, i) : -1;
          const target = n[ti];
          if (target && target.pitch !== note.pitch) {
            if (bendable) {
              // one continuous glide on the same string, ending on the target note's pitch and ringing for its length
              const noteSec = dur * spt;
              const len = Math.min(0.18, Math.max(0.05, noteSec * 0.3));
              const total = (Math.max(target.tick + target.dur, note.tick + dur) - note.tick) * spt;
              voice.trigger(note.pitch, total, vel, time(note.tick), { bend: note.bend, vib: note.vib, pm: note.pm, legato: note.leg, slide: { to: target.pitch, at: Math.max(0, noteSec - len), len } });
            } else {
              // no pitch control (synths): step chromatically toward the target over this note's length
              const delta = target.pitch - note.pitch;
              const steps = Math.min(24, Math.abs(delta));
              const total = Math.min(dur, target.tick - note.tick);
              for (let k = 0; k < steps; k++) {
                voice.trigger(note.pitch + Math.round((k * delta) / steps), ((total / steps) * spt) * 1.15, k ? vel * 0.8 : vel, time(note.tick + (k / steps) * total));
              }
            }
            continue;
          }
          voice.trigger(note.pitch, dur * spt, vel, time(note.tick), bendable && (note.bend || note.vib || note.pm || note.leg) ? { bend: note.bend, vib: note.vib, pm: note.pm, legato: note.leg } : undefined);
        }
      }
    }
    // looped items: past the end of their content the notes repeat from the start, until the item ends
    for (const t of p.tracks) {
      const strip = this.strips.get(t.id);
      const voice = strip?.voice;
      if (!voice || !strip || !t.items) continue;
      for (const it of t.items) {
        const s = srcLen(it);
        if (it.loop === false || it.len <= s || it.tick + s >= to || it.tick + it.len <= from) continue;
        const base = t.notes.filter((n) => n.tick >= it.tick && n.tick < it.tick + s && ownerOf(t.items!, n) === it);
        if (!base.length) continue;
        for (let k = Math.max(1, Math.floor((from - it.tick) / s) - 1); it.tick + k * s < Math.min(to, it.tick + it.len); k++) {
          for (const n of base) {
            const tick = n.tick + k * s;
            if (tick < from || tick >= to || tick >= it.tick + it.len) continue;
            const vel = Math.max(1, Math.min(127, Math.round(n.vel * itemFactor(it, tick))));
            const dur = Math.max(1, Math.min(n.dur, it.tick + it.len - tick, (this.until ?? Infinity) - tick));
            if (t.kind === "drums") {
              if (n.pitch === 36 && !strip.channel.mute) kicks.push(time(tick));
              voice.trigger(n.pitch, dur * spt, vel, time(tick));
            } else if (n.dead) {
              if (voice.dead) voice.dead(n.pitch, vel, time(tick));
              else voice.trigger(n.pitch, 0.03, vel * 0.3, time(tick));
            } else {
              const bendable = !!voice.bendable;
              voice.trigger(n.pitch, dur * spt, vel, time(tick), bendable && (n.bend || n.vib || n.pm || n.leg) ? { bend: n.bend, vib: n.vib, pm: n.pm, legato: n.leg } : undefined);
            }
          }
        }
      }
    }
    if (kicks.length) {
      // sidechain: every duck device dips on each kick of a drum track, then swells back over its release
      for (const t of p.tracks) {
        const s = this.strips.get(t.id);
        if (!s) continue;
        for (const d of chainOf(t)) {
          if (d.type !== "duck" || !d.on) continue;
          const b = s.chain.find((x) => x.id === d.id);
          const depth = d.p.depth ?? 0.5;
          if (!b || depth <= 0) continue;
          const g = (b.input as Tone.Gain).gain;
          for (const at of kicks) {
            g.setValueAtTime(1, at);
            g.linearRampToValueAtTime(1 - depth, at + 0.01);
            g.setTargetAtTime(1, at + 0.01, (d.p.release ?? 0.25) / 3);
          }
        }
      }
    }
    if (this.store.metronome && !this.offline) {
      const bt = beatTicks(p);
      const bar = barTicks(p);
      for (let tk = Math.ceil(from / bt) * bt; tk < to; tk += bt) {
        const at = Math.max(time(tk), this.lastClick + 0.001);
        this.lastClick = at;
        this.click.triggerAttackRelease(tk % bar === 0 ? 1600 : 1000, 0.03, at);
      }
    }
  }

  dispose() {
    this.off();
    if (this.timer) clearInterval(this.timer);
    [...this.songs.keys()].forEach((k) => this.stopSong(k));
    this.strips.forEach((s) => {
      s.token++;
      s.voice?.dispose();
      s.filters?.forEach((f) => f.dispose());
      s.eqIn?.dispose();
      s.eqOut?.dispose();
      s.analyser?.dispose();
      s.preAnalyser?.dispose();
      s.chainToken++;
      s.chain.forEach((b) => b.nodes.forEach((n) => n.dispose()));
      s.input.dispose();
      s.meter.dispose();
      s.channel.dispose();
    });
    this.strips.clear();
    this.click.dispose();
    this.masterMeter.dispose();
    this.master.dispose();
    this.limiter.dispose();
  }
}
