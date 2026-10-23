import * as Tone from "tone";
import { audioData } from "./audio";
import { flatEq } from "./eq";
import { createVoice, makeFx, type Voice } from "./instruments";
import { PPQ, barTicks, beatTicks, totalTicks, type Track } from "./model";
import type { Store } from "./store";

interface Strip {
  channel: Tone.Channel;
  voice: Voice | null;
  key: string; // kind/preset the current voice was built for
  token: number; // guards against a stale async load finishing after a preset change
  duck: Tone.Gain; // voices feed this; kick-keyed gain dips (sidechain) are scheduled on it
  fxNodes: Tone.ToneAudioNode[];
  fxKey: string;
  fxToken: number;
  // audio tracks only
  eqIn?: Tone.Gain;
  filters?: Tone.Filter[];
  analyser?: Tone.Analyser;
  eqKey?: string;
  wasMute?: boolean;
}

type SongPlayer = Tone.Player | Tone.GrainPlayer;

const LOOKAHEAD = 0.2; // seconds scheduled ahead of the audio clock
const PUMP_MS = 25;
const DUCK_RELEASE = 0.25; // seconds for a ducked track to come back up after a kick

/**
 * Audio engine. Owns Tone nodes (one channel strip + voice per track) and a look-ahead scheduler
 * driven by setInterval, so playback keeps going when rAF is paused in a background tab. The
 * project is read live each pump; there is no event queue to rebuild after an edit.
 */
export class Engine {
  private strips = new Map<number, Strip>();
  private master = new Tone.Limiter(-1).toDestination();
  private click = new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 } }).connect(
    new Tone.Gain(0.25).connect(this.master),
  );
  private lastClick = -1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private posTick = 0;
  private anchorCtx = 0;
  private anchorTick = 0;
  private anchorTempo = 0;
  private scheduled = 0;
  private songs = new Map<number, SongPlayer>();
  /** Bumped whenever playback is (re)anchored, so external followers (YouTube) know to re-seek. */
  anchorVersion = 0;
  private off: () => void;

  constructor(private store: Store) {
    this.off = store.onChange((kind) => {
      if (kind === "mixer" || kind === "preset" || kind === "project") this.sync();
      if (kind === "project" && this.store.playing && this.store.project.tempo !== this.anchorTempo) this.reanchor(this.tick());
    });
    this.sync();
  }

  // ---- tracks ----

  /** Make strips match the project: build/rebuild voices, apply volume/pan/mute/solo/EQ. */
  sync() {
    const { tracks } = this.store.project;
    const anySolo = tracks.some((t) => t.solo);
    let restartSongs = false;
    for (const t of tracks) {
      let s = this.strips.get(t.id);
      if (!s) {
        const channel = new Tone.Channel().connect(this.master);
        const duck = new Tone.Gain(1).connect(channel);
        s = { channel, duck, voice: null, key: "", token: 0, fxNodes: [], fxKey: "", fxToken: 0 };
        if (t.kind === "audio") this.buildEq(s);
        this.strips.set(t.id, s);
      }
      s.channel.volume.value = t.vol;
      s.channel.pan.value = t.pan;
      const muted = anySolo ? !t.solo : t.mute;
      s.channel.mute = muted;
      if (t.kind === "audio") {
        // songs that are muted aren't decoded / stretched at all, so un-muting during playback has to start them
        if (s.wasMute !== undefined && s.wasMute !== muted) restartSongs = true;
        s.wasMute = muted;
        this.applyEq(t, s);
        continue;
      }
      this.applyFx(t, s);
      const key = `${t.kind}/${t.preset}`;
      if (s.key !== key) this.load(t, s, key);
    }
    for (const [id, s] of this.strips) {
      if (tracks.some((t) => t.id === id)) continue;
      this.stopSong(id);
      s.token++;
      s.voice?.dispose();
      s.filters?.forEach((f) => f.dispose());
      s.eqIn?.dispose();
      s.analyser?.dispose();
      s.fxToken++;
      s.fxNodes.forEach((n) => n.dispose());
      s.duck.dispose();
      s.channel.dispose();
      this.strips.delete(id);
    }
    if (restartSongs && this.store.playing) this.reanchor(this.tick());
  }

  /** Swap the track's insert-effect chain when its preset name changed. */
  private applyFx(t: Track, s: Strip) {
    const key = t.fx ?? "None";
    if (key === s.fxKey) return;
    s.fxKey = key;
    void this.rebuildFx(s, key);
  }

  private async rebuildFx(s: Strip, key: string) {
    const token = ++s.fxToken;
    const nodes = await makeFx(key);
    if (token !== s.fxToken) return void nodes.forEach((n) => n.dispose());
    s.duck.disconnect();
    s.fxNodes.forEach((n) => n.dispose());
    s.fxNodes = nodes;
    s.duck.chain(...nodes, s.channel);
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

  private stopSong(id: number, at?: number) {
    const p = this.songs.get(id);
    if (!p) return;
    this.songs.delete(id);
    try {
      p.stop(at);
    } catch {
      /* never started */
    }
    const wait = Math.max(0, (at ?? 0) - this.now()) * 1000 + 600;
    setTimeout(() => p.dispose(), wait);
  }

  /** (Re)start every imported song so that timeline `tick` plays at AudioContext time `at`. */
  private startSongs(tick: number, at: number) {
    const proj = this.store.project;
    for (const t of proj.tracks) {
      if (t.kind !== "audio" || !t.audio) continue;
      this.stopSong(t.id, at);
      const data = audioData.get(t.id);
      const s = this.strips.get(t.id);
      if (!data || !s?.eqIn || s.channel.mute) continue; // a muted song is silent: don't decode or stretch it
      const rate = proj.tempo / t.audio.bpm;
      const songPos = t.audio.start + (tick * 60) / (t.audio.bpm * PPQ);
      if (songPos >= data.buffer.duration) continue;
      const delay = songPos < 0 ? -songPos / rate : 0;
      const offset = Math.max(0, songPos);
      // Pitch-preserving time-stretch only when the tempo differs from the song's.
      const p: SongPlayer =
        Math.abs(rate - 1) < 0.005
          ? new Tone.Player(data.buffer)
          : new Tone.GrainPlayer({ url: data.buffer, playbackRate: rate, grainSize: 0.1, overlap: 0.05 });
      p.connect(s.eqIn);
      p.start(at + delay, offset);
      this.songs.set(t.id, p);
    }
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
      const v = await createVoice(t.kind, t.preset, s.duck);
      if (token !== s.token) return v.dispose();
      s.voice = v;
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
    let t = this.anchorTick + (this.now() - this.anchorCtx) / this.spt;
    if (t < 0) t += end; // the scheduler already wrapped the loop; audio hasn't reached it yet
    return Math.min(t, end);
  }

  private reanchor(tick: number) {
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
    if (this.posTick >= end) this.posTick = 0;
    this.reanchor(this.posTick);
    this.store.playing = true;
    this.timer = setInterval(this.pump, PUMP_MS);
    this.store.emit("project");
  }

  /** Stop and keep the playhead where it is (or return to `to`). */
  stop(to?: number) {
    if (this.store.playing) {
      this.posTick = this.tick();
      this.store.playing = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.strips.forEach((s) => s.voice?.silence());
      this.resetDuck();
      [...this.songs.keys()].forEach((id) => this.stopSong(id));
    }
    if (to !== undefined) this.posTick = to;
    this.store.emit("project");
  }

  toggle() {
    return this.store.playing ? this.stop() : this.play();
  }

  seek(tick: number) {
    const t = Math.max(0, Math.min(tick, totalTicks(this.store.project)));
    if (this.store.playing) {
      this.strips.forEach((s) => s.voice?.silence());
      this.reanchor(t);
    } else {
      this.posTick = t;
    }
  }

  private pump = () => {
    const p = this.store.project;
    const end = totalTicks(p);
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
        if (this.now() >= this.anchorCtx + (end - this.anchorTick) * this.spt) this.stop(0);
        return;
      }
      // wrap to the start; shift the anchor so tick 0 lines up with the loop point in audio time
      this.anchorCtx += (end - this.anchorTick) * this.spt;
      this.anchorTick = 0;
      this.scheduled = 0;
      this.anchorVersion++;
      this.startSongs(0, this.anchorCtx);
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
        if (t.kind === "drums") {
          if (note.pitch === 36 && !strip.channel.mute) kicks.push(time(note.tick));
        } else if (note.glide) {
          // slide: step chromatically toward the next note's pitch over this note's length
          let j = i + 1;
          while (j < n.length && n[j].tick === note.tick) j++;
          const target = n[j];
          if (target && target.pitch !== note.pitch) {
            const delta = target.pitch - note.pitch;
            const steps = Math.min(24, Math.abs(delta));
            const total = Math.min(note.dur, target.tick - note.tick);
            for (let k = 0; k < steps; k++) {
              voice.trigger(note.pitch + Math.round((k * delta) / steps), ((total / steps) * spt) * 1.15, k ? note.vel * 0.8 : note.vel, time(note.tick + (k / steps) * total));
            }
            continue;
          }
        }
        voice.trigger(note.pitch, note.dur * spt, note.vel, time(note.tick));
      }
    }
    if (kicks.length) {
      for (const t of p.tracks) {
        const depth = t.duck ?? 0;
        const s = this.strips.get(t.id);
        if (!s || depth <= 0 || t.kind === "drums" || t.kind === "audio") continue;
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
    [...this.songs.keys()].forEach((id) => this.stopSong(id));
    this.strips.forEach((s) => {
      s.token++;
      s.voice?.dispose();
      s.filters?.forEach((f) => f.dispose());
      s.eqIn?.dispose();
      s.analyser?.dispose();
      s.fxToken++;
      s.fxNodes.forEach((n) => n.dispose());
      s.duck.dispose();
      s.channel.dispose();
    });
    this.strips.clear();
    this.click.dispose();
    this.master.dispose();
  }
}
