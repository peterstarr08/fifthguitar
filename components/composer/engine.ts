import * as Tone from "tone";
import { audioData } from "./audio";
import { flatEq } from "./eq";
import { buildDevice, chainOf, type Built } from "./fxchain";
import { createVoice, type Voice } from "./instruments";
import { PATCHES, type Patch } from "./synth";
import { GM_PADS, MIX_DEFAULT, PPQ, barTicks, beatTicks, clipTps, fadeCurve, itemFactor, ownerOf, srcLen, ticksPerSec, totalTicks, withCrossfades, type FadeShape, type FxDevice, type Note, type Track } from "./model";
import type { Store } from "./store";

interface Strip {
  channel: Tone.Channel;
  voice: Voice | null;
  key: string; // kind/preset the current voice was built for
  sampSig?: string; // the drum sample files last applied to the voice
  padSig?: string; // the drum pads last applied to the voice
  drumSig?: string; // the drum tweaks last applied to the voice
  patchSig?: string; // the synth patch last applied to the voice
  dry?: boolean; // whether the voice is currently playing without its own reverb / delay / chorus
  sendR: Tone.Gain; // post-fader sends into the shared reverb / delay buses
  sendD: Tone.Gain;
  meter: Tone.Meter;
  token: number; // guards against a stale async load finishing after a preset change
  duck: Tone.Gain; // voices feed this; kick-keyed gain dips (sidechain) are scheduled on it
  chain: Built[]; // the live effect devices, in order (the EQ is not in here: it is the strip's own eqIn / filters)
  chainSig?: string; // ids + types of the active devices the wiring was built for
  chainToken: number;
  chainP: Map<number, string>; // last parameter values pushed to each device
  // audio tracks only
  eqIn?: Tone.Gain;
  filters?: Tone.Filter[];
  analyser?: Tone.Analyser;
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

const DUCK_RELEASE = 0.25; // seconds for a ducked track to come back up after a kick

/**
 * Audio engine. Owns Tone nodes (one channel strip + voice per track) and a look-ahead scheduler
 * driven by setInterval, so playback keeps going when rAF is paused in a background tab. The
 * project is read live each pump; there is no event queue to rebuild after an edit.
 */
export class Engine {
  private strips = new Map<number, Strip>();
  private limiter = new Tone.Limiter(-1).toDestination();
  /** Everything feeds this (master fader), then the limiter. */
  private master = new Tone.Volume(0).connect(this.limiter);
  private masterMeter = new Tone.Meter({ smoothing: 0.85 });
  /** Shared send effects: tracks send into them post-fader; their returns go to the master. */
  private revBus = new Tone.Reverb({ decay: MIX_DEFAULT.revSize, wet: 1 });
  private revRet = new Tone.Gain(1).connect(this.master);
  private delBus = new Tone.FeedbackDelay({ delayTime: MIX_DEFAULT.delayTime, feedback: MIX_DEFAULT.delayFeedback, wet: 1 });
  private delRet = new Tone.Gain(1).connect(this.master);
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

  constructor(private store: Store) {
    this.off = store.onChange((kind) => {
      if (kind === "mixer" || kind === "preset" || kind === "project") this.sync();
      if (kind === "project" && this.store.playing && this.store.project.tempo !== this.anchorTempo) this.reanchor(this.tick());
      else if (kind === "project" && this.store.playing && this.clipsChanged()) this.reanchor(this.tick());
      else if (kind === "project") this.clipsChanged(); // keep the signatures current while stopped
    });
    this.limiter.connect(this.masterMeter);
    this.revBus.connect(this.revRet);
    this.delBus.connect(this.delRet);
    this.sync();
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
    const prev = this.mixSig ? (JSON.parse(this.mixSig) as typeof m) : null;
    this.mixSig = sig;
    this.master.volume.value = m.master;
    if (!prev || prev.revSize !== m.revSize) this.revBus.decay = m.revSize;
    this.revRet.gain.value = m.revWet;
    this.delBus.delayTime.value = m.delayTime;
    this.delBus.feedback.value = m.delayFeedback;
    this.delRet.gain.value = m.delayWet;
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
        const duck = new Tone.Gain(1);
        const sendR = new Tone.Gain(0).connect(this.revBus);
        const sendD = new Tone.Gain(0).connect(this.delBus);
        const meter = new Tone.Meter({ smoothing: 0.85 });
        channel.connect(sendR);
        channel.connect(sendD);
        channel.connect(meter);
        s = { channel, duck, voice: null, key: "", token: 0, chain: [], chainToken: 0, chainP: new Map(), sendR, sendD, meter };
        // every track has the 8-band EQ: voice -> duck -> insert FX -> EQ -> channel (songs enter at the EQ directly)
        this.buildEq(s);
        duck.connect(s.eqIn!);
        this.strips.set(t.id, s);
      }
      s.channel.volume.value = t.vol;
      s.channel.pan.value = t.pan;
      s.sendR.gain.value = t.sendR ?? 0;
      s.sendD.gain.value = t.sendD ?? 0;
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
          this.store.loading.delete(t.id);
        }
        continue;
      }
      const key = `${t.kind}/${t.preset}/${t.kit ?? ""}`;
      if (s.key !== key) this.load(t, s, key);
      else if (s.voice?.setDry && !!s.dry !== !!t.dry) {
        s.dry = !!t.dry;
        s.voice.setDry(s.dry);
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
          s.voice.setDrumSamples(t.drumSamples ?? {});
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
      s.analyser?.dispose();
      s.chainToken++;
      s.chain.forEach((b) => b.nodes.forEach((n) => n.dispose()));
      s.duck.dispose();
      s.sendR.dispose();
      s.sendD.dispose();
      s.meter.dispose();
      s.channel.dispose();
      this.strips.delete(id);
    }
    if (restartSongs && this.store.playing) this.reanchor(this.tick());
  }

  /**
   * Keep the strip's effect chain in step with the track: rebuild the wiring when devices are added / removed / reordered /
   * bypassed (voice -> duck -> device 1 -> ... -> channel, the EQ being the strip's own filter block wherever its device sits),
   * and just push new parameter values otherwise so dragging a slider never glitches.
   */
  private applyChain(t: Track, s: Strip) {
    const active = chainOf(t).filter((d) => d.on);
    const sig = active.map((d) => `${d.id}:${d.type}`).join("|");
    if (sig !== s.chainSig) {
      s.chainSig = sig;
      void this.rebuildChain(s, active);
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
    const eqOut = s.filters![s.filters!.length - 1];
    s.duck.disconnect();
    old.forEach((b) => b.output.disconnect());
    eqOut.disconnect();
    let prev: Tone.ToneAudioNode = s.duck;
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

  private resetDuck() {
    this.strips.forEach((s) => {
      s.duck.gain.cancelScheduledValues(0);
      s.duck.gain.value = 1;
    });
  }

  private buildEq(s: Strip) {
    s.eqIn = new Tone.Gain(1);
    s.filters = Array.from({ length: 8 }, () => new Tone.Filter({ type: "peaking", frequency: 1000, gain: 0 }));
    s.eqIn.chain(...s.filters, s.channel);
    s.analyser = new Tone.Analyser("fft", 2048);
    s.analyser.smoothing = 0.8;
    s.filters[s.filters.length - 1].connect(s.analyser);
  }

  private applyEq(t: Track, s: Strip) {
    const eq = t.eq ?? flatEq();
    const solo = t.eqSolo ?? -1;
    const key = JSON.stringify([eq, solo]);
    if (key === s.eqKey || !s.filters) return;
    s.eqKey = key;
    eq.forEach((b, i) => {
      const f = s.filters![i];
      const setRolloff = (r: -12 | -24 | -48) => {
        if (f.rolloff !== r) f.rolloff = r;
      };
      if (solo >= 0 && i === solo) {
        setRolloff(-12);
        f.set({ type: "bandpass", frequency: b.freq, Q: Math.max(b.q, 1.5) });
      } else if (solo >= 0 || !b.on) {
        setRolloff(-12);
        f.set({ type: "peaking", gain: 0 }); // transparent
      } else {
        const hl = b.type === "highpass" || b.type === "lowpass";
        setRolloff(hl ? (-b.slope as -12 | -24 | -48) : -12);
        f.set({ type: b.type, frequency: b.freq, Q: b.q, gain: b.gain });
      }
    });
  }

  analyser(trackId: number) {
    return this.strips.get(trackId)?.analyser ?? null;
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
        if (endTick <= tick || c.len <= 0.001) continue;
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
        g.connect(s.duck); // songs go through the track's insert FX, then its EQ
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
        p.stop(t1 + 0.02);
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
    this.store.loading.add(t.id);
    this.store.emit("project");
    const old = s.voice;
    s.voice = null;
    old?.dispose();
    try {
      const pat = this.patchOf(t);
      s.patchSig = pat ? JSON.stringify(pat) : undefined;
      const v = await createVoice(t.kind, t.preset, s.duck, pat, t.kit);
      if (token !== s.token) return v.dispose();
      s.voice = v;
      s.drumSig = undefined;
      s.padSig = undefined;
      s.sampSig = undefined;
      s.dry = !!t.dry;
      if (s.dry) v.setDry?.(true);
    } finally {
      if (token === s.token) {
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
    return Tone.start();
  }

  /** Start a note on a track and hold it until the returned function is called (keyboard player). Voices that can't hold play a short note. */
  noteOn(trackId: number, pitch: number, vel = 100): () => void {
    const v = this.strips.get(trackId)?.voice;
    if (!v || Tone.getContext().state !== "running") return () => {};
    if (v.hold) return v.hold(pitch, vel);
    v.trigger(pitch, 0.4, vel, Tone.getContext().currentTime + 0.005);
    return () => {};
  }

  preview(trackId: number, pitch: number, vel = 100) {
    const v = this.strips.get(trackId)?.voice;
    if (!v || Tone.getContext().state !== "running") return;
    v.trigger(pitch, 0.25, vel, Tone.getContext().currentTime + 0.01);
  }

  // ---- transport ----

  private get spt() {
    return 60 / (this.store.project.tempo * PPQ); // seconds per tick
  }
  private now() {
    return Tone.getContext().currentTime;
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
    if (this.store.playing) return;
    await this.unlock();
    const end = totalTicks(this.store.project);
    const { lo, hi } = this.bounds();
    if (this.posTick >= end) this.posTick = 0;
    if (this.store.loop && this.store.loopRange && (this.posTick < lo || this.posTick >= hi)) this.posTick = lo; // start inside the loop region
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

  /** Extra seconds the transport keeps running past the end (a bounce uses it so reverb / delay tails are not cut). */
  private tailSec = 0;

  /**
   * Bounce the whole project to a stereo buffer by playing it once from the start through the master chain and capturing the
   * limiter's output (real time, so what you hear is exactly what you get). Resolves with the PCM; `cancelled()` aborts.
   */
  async bounce(onProgress: (pct: number) => void, cancelled: () => boolean): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number } | null> {
    await this.unlock();
    this.stop(0);
    const ctx = Tone.getContext();
    const raw = ctx.rawContext as AudioContext;
    const end = totalTicks(this.store.project);
    const loop = this.store.loop;
    // Tone's context is a compatibility wrapper without ScriptProcessor, so the master is captured with a tiny AudioWorklet
    const code = "class R extends AudioWorkletProcessor{process(i){const x=i[0];if(x&&x.length)this.port.postMessage([x[0].slice(),(x[1]||x[0]).slice()]);return true}}registerProcessor('fg-rec',R)";
    const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    try {
      await ctx.addAudioWorkletModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    this.store.loop = false;
    this.tailSec = 2.5;
    const proc = ctx.createAudioWorkletNode("fg-rec", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const L: Float32Array[] = [];
    const R: Float32Array[] = [];
    let live = false;
    proc.port.onmessage = (e: MessageEvent<[Float32Array, Float32Array]>) => {
      if (!live) return;
      L.push(e.data[0]);
      R.push(e.data[1]);
    };
    this.limiter.connect(proc as unknown as Tone.InputNode);
    proc.connect(mute);
    mute.connect(raw.destination);
    try {
      this.seek(0);
      live = true;
      await this.play();
      const total = end * this.spt + this.tailSec;
      while (this.store.playing) {
        if (cancelled()) break;
        onProgress(Math.min(1, this.posTickSeconds() / total));
        await new Promise((r) => setTimeout(r, 120));
      }
    } finally {
      live = false;
      this.tailSec = 0;
      this.store.loop = loop;
      if (this.store.playing) this.stop(0);
      proc.port.onmessage = null;
      try {
        this.limiter.disconnect(proc as unknown as Tone.InputNode);
      } catch {
        /* already gone */
      }
      proc.disconnect();
      mute.disconnect();
      this.store.emit("project");
    }
    if (cancelled()) return null;
    const n = L.reduce((a, c) => a + c.length, 0);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    let o = 0;
    for (let i = 0; i < L.length; i++) {
      left.set(L[i], o);
      right.set(R[i], o);
      o += L[i].length;
    }
    return { left, right, sampleRate: raw.sampleRate };
  }
  /** Seconds since the transport was anchored (bounce progress). */
  private posTickSeconds() {
    return Math.max(0, this.now() - this.anchorCtx);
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

  /** The ticks playback cycles through: the loop region while Loop is on, else the whole project. */
  private bounds() {
    const total = totalTicks(this.store.project);
    const r = this.store.loop ? this.store.loopRange : null;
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
      if (!this.store.loop) {
        this.scheduled = end;
        if (this.now() >= this.anchorCtx + (end - this.anchorTick) * this.spt + this.tailSec) this.stop(this.store.playFrom === "marker" ? this.editTick : 0);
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
        const dur = owner ? Math.max(1, Math.min(note.dur, owner.tick + owner.len - note.tick)) : note.dur;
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
              voice.trigger(note.pitch, total, vel, time(note.tick), { bend: note.bend, vib: note.vib, pm: note.pm, slide: { to: target.pitch, at: Math.max(0, noteSec - len), len } });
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
          voice.trigger(note.pitch, dur * spt, vel, time(note.tick), bendable && (note.bend || note.vib || note.pm) ? { bend: note.bend, vib: note.vib, pm: note.pm } : undefined);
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
            const dur = Math.max(1, Math.min(n.dur, it.tick + it.len - tick));
            if (t.kind === "drums") {
              if (n.pitch === 36 && !strip.channel.mute) kicks.push(time(tick));
              voice.trigger(n.pitch, dur * spt, vel, time(tick));
            } else if (n.dead) {
              if (voice.dead) voice.dead(n.pitch, vel, time(tick));
              else voice.trigger(n.pitch, 0.03, vel * 0.3, time(tick));
            } else {
              const bendable = !!voice.bendable;
              voice.trigger(n.pitch, dur * spt, vel, time(tick), bendable && (n.bend || n.vib || n.pm) ? { bend: n.bend, vib: n.vib, pm: n.pm } : undefined);
            }
          }
        }
      }
    }
    if (kicks.length) {
      for (const t of p.tracks) {
        const depth = t.duck ?? 0;
        const s = this.strips.get(t.id);
        if (!s || depth <= 0 || t.kind === "drums") continue;
        const g = s.duck.gain;
        for (const at of kicks) {
          g.setValueAtTime(1, at);
          g.linearRampToValueAtTime(1 - depth, at + 0.01);
          g.setTargetAtTime(1, at + 0.01, DUCK_RELEASE / 3);
        }
      }
    }
    if (this.store.metronome) {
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
      s.analyser?.dispose();
      s.chainToken++;
      s.chain.forEach((b) => b.nodes.forEach((n) => n.dispose()));
      s.duck.dispose();
      s.channel.dispose();
    });
    this.strips.clear();
    this.click.dispose();
    this.revBus.dispose();
    this.revRet.dispose();
    this.delBus.dispose();
    this.delRet.dispose();
    this.masterMeter.dispose();
    this.master.dispose();
    this.limiter.dispose();
  }
}
