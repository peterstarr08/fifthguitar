/*
 * Tempo + beat-grid detection from decoded audio. Pure functions (no DOM / Web Audio) so they can be
 * tested with synthetic signals.
 *
 * Pipeline: mono, decimated signal -> log-band spectral flux (SuperFlux-style max filter, so vibrato
 * and sustained notes don't register as onsets) -> local-mean-subtracted, outlier-clipped onset
 * envelope -> autocorrelation computed per ~10 s window and averaged with energy weights (an intro,
 * count-in, fill or stray hit only affects its own windows) -> harmonic enhancement + tempo prior
 * -> a few distinct candidates -> each refined by fitting a beat comb over the WHOLE envelope
 * (sub-0.05 BPM precision, since small errors accumulate over hundreds of beats) -> beat phase,
 * downbeat (kick-weighted) and the first stretch where the grid actually lines up with the music.
 */

import { makeFft } from "./fft";

export interface TempoAnalysis {
  env: Float32Array; // onset strength per frame, 0..1
  low: Float32Array; // same, low bands only (kick / bass), 0..1
  fps: number; // frames per second
  duration: number; // seconds analysed
}

export interface TempoCandidate {
  bpm: number;
  score: number; // relative to the best candidate, 0..1
}

export interface TempoEstimate {
  bpm: number;
  confidence: number; // 0..1: how periodic the music is
  spread: number; // relative spread of per-window tempo (live / drifting tempo shows up here)
  local?: { bpm: number; from: number }; // tempo of the first stretch that follows the grid (from = frame); use it when spread is large
  candidates: TempoCandidate[]; // best first; includes half / double-time readings
}

export interface BeatAlignment {
  bpm: number;
  beatTime: number; // seconds of some beat on the grid (the first one at or after 0)
  downbeat: number; // seconds of the bar-1 downbeat to use
  firstStable: number; // seconds where the grid first locks onto the music
  downbeatConfidence: number; // 0..1
}

const MIN_BPM = 50;
const MAX_BPM = 220;
const FFT = 1024;
const HOP = 256;
// Offset between a flux frame index and the attack time it reports (the analysis window leads the
// attack), calibrated against synthetic clicks in the test harness. Real instruments attack more
// slowly, so expect up to a few tens of ms of residual error; the waveform can be nudged by hand.
const ONSET_DELAY_FRAMES = -2.6;

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ---- onset envelope -------------------------------------------------------------------------

/** Mix to mono and decimate toward ~22 kHz (plain averaging is enough: we only look below 10 kHz). */
export function toMono(channels: Float32Array[], sampleRate: number): { mono: Float32Array; rate: number } {
  const d = Math.max(1, Math.round(sampleRate / 22050));
  const n = Math.floor(channels[0].length / d);
  const mono = new Float32Array(n);
  const inv = 1 / (d * channels.length);
  for (const ch of channels) {
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < d; j++) s += ch[i * d + j];
      mono[i] += s * inv;
    }
  }
  return { mono, rate: sampleRate / d };
}

const percentile = (a: Float32Array, p: number) => {
  const s = Float32Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0;
};

/** Subtract a local mean (half-wave), clip outliers so one huge hit can't dominate, scale to 0..1. */
function condition(x: Float32Array, fps: number): Float32Array {
  const n = x.length;
  const win = Math.max(3, Math.round(fps * 0.4));
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + x[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - win);
    const b = Math.min(n, i + win + 1);
    out[i] = Math.max(0, x[i] - (cum[b] - cum[a]) / (b - a));
  }
  const cap = percentile(out, 0.97) || 1;
  for (let i = 0; i < n; i++) out[i] = Math.min(1, out[i] / cap);
  return out;
}

export async function analyzeOnsets(mono: Float32Array, rate: number, onProgress?: (f: number) => void): Promise<TempoAnalysis> {
  const fft = makeFft(FFT);
  const hann = new Float32Array(FFT);
  for (let i = 0; i < FFT; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT - 1));

  // log-spaced bands, 40 Hz .. 10 kHz
  const nb = 28;
  const fmax = Math.min(10000, rate / 2 * 0.95);
  const edges: number[] = [];
  for (let b = 0; b <= nb; b++) edges.push(Math.max(1, Math.round(((40 * Math.pow(fmax / 40, b / nb)) * FFT) / rate)));
  for (let b = 1; b <= nb; b++) if (edges[b] <= edges[b - 1]) edges[b] = edges[b - 1] + 1;
  const lowBands = edges.findIndex((e) => (e * rate) / FFT > 200); // bands entirely below ~200 Hz

  const frames = Math.max(0, Math.floor((mono.length - FFT) / HOP) + 1);
  const fps = rate / HOP;
  const flux = new Float32Array(frames);
  const lowFlux = new Float32Array(frames);
  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  let prev = new Float32Array(nb + 2); // padded so the max filter can look at b-1 / b+1
  let cur = new Float32Array(nb + 2);

  for (let t = 0; t < frames; t++) {
    const o = t * HOP;
    for (let i = 0; i < FFT; i++) {
      re[i] = mono[o + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < nb; b++) {
      let s = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) s += Math.hypot(re[k], im[k]);
      cur[b + 1] = Math.log1p((1000 * s) / (edges[b + 1] - edges[b]) / FFT);
    }
    if (t > 0) {
      let f = 0;
      let lf = 0;
      for (let b = 1; b <= nb; b++) {
        const ref = Math.max(prev[b - 1], prev[b], prev[b + 1]);
        const d = cur[b] - ref;
        if (d > 0) {
          f += d;
          if (b - 1 < lowBands) lf += d;
        }
      }
      flux[t] = f;
      lowFlux[t] = lf;
    }
    [prev, cur] = [cur, prev];
    if (t % 400 === 399) {
      onProgress?.(t / frames);
      await tick();
    }
  }
  onProgress?.(1);
  return { env: condition(flux, fps), low: condition(lowFlux, fps), fps, duration: mono.length / rate };
}

// ---- tempo estimate -------------------------------------------------------------------------

/** Autocorrelation (normalised, mean-removed) of x[s..s+w) for lags 1..maxLag. */
function acf(x: Float32Array, s: number, w: number, maxLag: number): Float32Array {
  let m = 0;
  for (let i = 0; i < w; i++) m += x[s + i];
  m /= w;
  const out = new Float32Array(maxLag + 1);
  let zero = 0;
  for (let i = 0; i < w; i++) zero += (x[s + i] - m) ** 2;
  if (zero < 1e-9) return out;
  for (let l = 1; l <= maxLag && l < w; l++) {
    let a = 0;
    for (let i = 0; i + l < w; i++) a += (x[s + i] - m) * (x[s + i + l] - m);
    out[l] = a / (w - l) / (zero / w); // unbiased, scaled so lag 0 would be 1
  }
  return out;
}

/** 1 inside the usual counting range, falling off (0.25-octave sigma) outside it. */
const rangePrior = (bpm: number) => {
  const oct = bpm < 85 ? Math.log2(85 / bpm) : bpm > 150 ? Math.log2(bpm / 150) : 0;
  return Math.exp(-0.5 * (oct / 0.25) ** 2);
};
const lagToBpm = (lag: number, fps: number) => (60 * fps) / lag;
const prior = (bpm: number) => Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);

/** Interpolated envelope value at fractional frame position p. */
function at(x: Float32Array, p: number): number {
  if (p < 0 || p >= x.length - 1) return 0;
  const i = Math.floor(p);
  const f = p - i;
  return x[i] * (1 - f) + x[i + 1] * f;
}

/** Mean envelope value on a beat comb of the given period/phase (frames) over [from, to). */
function combScore(x: Float32Array, period: number, phase: number, from: number, to: number): number {
  let sum = 0;
  let n = 0;
  let p = phase + Math.ceil((from - phase) / period) * period;
  for (; p < to; p += period) {
    sum += at(x, p);
    n++;
  }
  return n ? sum / n : 0;
}

/** Best (score, phase in frames) for a comb of this bpm; phases scanned at quarter-frame steps. */
function bestPhase(x: Float32Array, bpm: number, fps: number, from: number, to: number) {
  const period = (60 * fps) / bpm;
  let best = -1;
  let bp = 0;
  for (let ph = 0; ph < period; ph += 0.25) {
    const s = combScore(x, period, ph, from, to);
    if (s > best) {
      best = s;
      bp = ph;
    }
  }
  return { score: best, phase: bp };
}

/** Fit bpm on the whole envelope: coarse scan then fine scan around the best. */
function refineBpm(env: Float32Array, bpm0: number, fps: number, from: number, to: number, span = 0.025) {
  let bestBpm = bpm0;
  let best = -1;
  const scan = (center: number, half: number, step: number) => {
    for (let b = center - half; b <= center + half + 1e-9; b += step) {
      const r = bestPhase(env, b, fps, from, to);
      if (r.score > best) {
        best = r.score;
        bestBpm = b;
      }
    }
  };
  scan(bpm0, bpm0 * span, bpm0 * 0.002);
  scan(bestBpm, bpm0 * 0.003, bpm0 * 0.0002);
  return { bpm: bestBpm, score: best };
}

export function estimateTempo(an: TempoAnalysis): TempoEstimate {
  const { env, fps } = an;
  const n = env.length;
  const lagMin = Math.floor((60 * fps) / MAX_BPM);
  const lagMax = Math.ceil((60 * fps) / MIN_BPM);
  const maxLag = lagMax * 2 + 2;
  const none: TempoEstimate = { bpm: 120, confidence: 0, spread: 1, candidates: [{ bpm: 120, score: 0 }] };
  if (n < fps * 4) return none;

  // 1. energy-weighted average of per-window autocorrelations
  const W = Math.min(n, Math.round(fps * 10));
  const H = Math.max(1, Math.round(fps * 5));
  const wins: { s: number; e: number }[] = [];
  for (let s = 0; s + W <= n; s += H) {
    let e = 0;
    for (let i = s; i < s + W; i++) e += env[i];
    wins.push({ s, e });
  }
  const energies = wins.map((w) => w.e).sort((a, b) => a - b);
  const floor = 0.3 * (energies[Math.floor(energies.length / 2)] || 0);
  const A = new Float32Array(maxLag + 1);
  let wsum = 0;
  for (const w of wins) {
    if (w.e <= floor || w.e <= 0) continue; // silence / near-silence
    const a = acf(env, w.s, W, maxLag);
    const wt = Math.sqrt(w.e);
    for (let l = 1; l <= maxLag; l++) A[l] += wt * a[l];
    wsum += wt;
  }
  if (wsum === 0) return none;
  for (let l = 1; l <= maxLag; l++) A[l] /= wsum;

  // 2. harmonic enhancement (the true beat period is supported by its bar and its subdivisions) + prior
  const interp = (l: number) => {
    const i = Math.floor(l);
    const f = l - i;
    return (A[i] ?? 0) * (1 - f) + (A[i + 1] ?? 0) * f;
  };
  const S = new Float32Array(lagMax + 2);
  for (let l = lagMin; l <= lagMax + 1; l++) {
    const e = Math.max(0, A[l]) + 0.5 * Math.max(0, A[l * 2] ?? 0) + 0.5 * Math.max(0, interp(l / 2));
    S[l] = e * prior(lagToBpm(l, fps));
  }

  // 3. distinct peaks (parabolic interpolation for a fractional lag)
  const peaks: { bpm: number; s: number; lag: number }[] = [];
  for (let l = lagMin + 1; l < lagMax; l++) {
    if (S[l] > S[l - 1] && S[l] >= S[l + 1] && S[l] > 0) {
      const d = S[l - 1] - 2 * S[l] + S[l + 1];
      const off = d !== 0 ? (0.5 * (S[l - 1] - S[l + 1])) / d : 0;
      peaks.push({ bpm: lagToBpm(l + off, fps), s: S[l], lag: l });
    }
  }
  peaks.sort((a, b) => b.s - a.s);
  const picked: typeof peaks = [];
  for (const p of peaks) {
    if (picked.every((q) => Math.abs(q.bpm / p.bpm - 1) > 0.04)) picked.push(p);
    if (picked.length === 4) break;
  }
  if (!picked.length) return none;

  // 4. refine each candidate on the whole envelope
  const cands = picked.map((p) => {
    const r = refineBpm(env, p.bpm, fps, 0, n);
    return { bpm: r.bpm, raw: p.s, comb: r.score };
  });
  // Octave errors are the classic failure: a 4/4 groove is just as periodic at 2 and 4 beats as at 1, so the
  // autocorrelation alone often prefers half the tempo. Re-rank with a flat-topped prior over the tempos
  // musicians actually count in, keeping the other readings available as candidates.
  const ranked = cands
    .map((c) => ({ ...c, adj: (c.raw / cands[0].raw) * rangePrior(c.bpm) }))
    .sort((a, b) => b.adj - a.adj);
  const top = ranked[0];
  const candidates: TempoCandidate[] = ranked.map((c) => ({ bpm: round(c.bpm), score: c.adj / top.adj }));

  // 5. how periodic is the music, and does the tempo hold still?
  const strength = Math.max(0, A[picked.find((p) => Math.abs(p.bpm / top.bpm - 1) < 0.05)?.lag ?? picked[0].lag]);
  const timed: { from: number; bpm: number }[] = [];
  const Ws = Math.min(n, Math.round(fps * 12));
  for (let s = 0; s + Ws <= n; s += Math.round(fps * 6)) {
    const g = bestPhase(env, top.bpm, fps, s, s + Ws).score;
    if (g < 0.5 * top.comb) continue; // this stretch doesn't follow the grid at all (intro, break)
    timed.push({ from: s, bpm: refineBpm(env, top.bpm, fps, s, s + Ws, 0.04).bpm });
  }
  const wb = timed.map((w) => w.bpm).sort((a, b) => a - b);
  const spread = wb.length >= 3 ? (wb[Math.floor(wb.length * 0.9)] - wb[Math.floor(wb.length * 0.1)]) / top.bpm : 0;
  const confidence = Math.min(1, strength / 0.3) * (1 - Math.min(0.6, Math.max(0, spread - 0.01) / 0.05));

  const local = timed[0] ? { bpm: round(timed[0].bpm), from: timed[0].from } : undefined;
  return { bpm: round(top.bpm), confidence, spread, candidates, local };
}

const round = (b: number) => Math.round(b * 100) / 100;

// ---- beat grid alignment --------------------------------------------------------------------

/** Where the beats fall for a given bpm, which beat is the downbeat, and where the music really starts. */
export function alignBeats(an: TempoAnalysis, bpm: number, beatsPerBar = 4, region?: { from: number; to: number }): BeatAlignment {
  const { env, low, fps } = an;
  const n = env.length;
  const period = (60 * fps) / bpm;
  // fit the grid phase on the whole song, or only on `region` when the tempo drifts
  const { phase } = bestPhase(env, bpm, fps, region?.from ?? 0, region?.to ?? n);
  const delay = ONSET_DELAY_FRAMES;
  const toSec = (frame: number) => (frame - delay) / fps;

  // strength of the onset at each grid beat (peak within ±1 frame, to forgive small timing jitter)
  const beats: { f: number; e: number; l: number }[] = [];
  for (let f = phase; f < n - 1; f += period) {
    let e = 0;
    let l = 0;
    for (let d = -1; d <= 1; d++) {
      e = Math.max(e, at(env, f + d));
      l = Math.max(l, at(low, f + d));
    }
    beats.push({ f, e, l });
  }

  // first stretch where the grid is actually hit: >= 6 of 8 consecutive beats carry a real onset
  const strengths = Float32Array.from(beats, (b) => b.e);
  const thr = 0.4 * percentile(strengths, 0.6);
  let stable = 0;
  for (let k = 0; k + 8 <= beats.length; k++) {
    let hits = 0;
    for (let j = 0; j < 8; j++) if (beats[k + j].e >= thr) hits++;
    if (hits >= 6) {
      stable = k;
      while (stable < k + 7 && beats[stable].e < thr) stable++; // don't start on a miss
      break;
    }
  }

  // downbeat: the beat position within the bar carrying the most low-end / onset weight, judged only
  // on beats from the stable start on (an intro or count-in shouldn't vote)
  const sums = new Float64Array(beatsPerBar);
  const counts = new Float64Array(beatsPerBar);
  for (let k = stable; k < beats.length; k++) {
    sums[k % beatsPerBar] += 0.6 * beats[k].l + 0.4 * beats[k].e;
    counts[k % beatsPerBar]++;
  }
  const means = Array.from(sums, (s, i) => (counts[i] ? s / counts[i] : 0));
  const order = means.map((m, i) => [m, i] as const).sort((a, b) => b[0] - a[0]);
  const m = order[0][1];
  const downbeatConfidence = order[0][0] > 0 ? Math.min(1, (order[0][0] - (order[1]?.[0] ?? 0)) / order[0][0] / 0.25) : 0;

  // bar 1 = the downbeat at or before the stable start (keeps a pickup bar's beats), but never before 0
  let kd = stable - (((stable - m) % beatsPerBar) + beatsPerBar) % beatsPerBar;
  if (kd < 0) kd += beatsPerBar;
  const bd = beats[Math.min(kd, beats.length - 1)];

  return {
    bpm,
    beatTime: toSec(beats[0]?.f ?? phase),
    downbeat: Math.max(0, toSec(bd?.f ?? phase)),
    firstStable: toSec(beats[stable]?.f ?? phase),
    downbeatConfidence,
  };
}

/** One call: analyse decoded channels and return the analysis, the estimate and the alignment. */
export async function detectTempo(channels: Float32Array[], sampleRate: number, beatsPerBar = 4, onProgress?: (f: number) => void) {
  const { mono, rate } = toMono(channels, sampleRate);
  const analysis = await analyzeOnsets(mono, rate, onProgress);
  await tick();
  const estimate = estimateTempo(analysis);
  // A live / drifting tempo can't be matched by one global grid; anchor on the start of the music instead.
  const drifting = estimate.spread > 0.012 && estimate.local;
  const alignment = drifting
    ? alignBeats(analysis, estimate.local!.bpm, beatsPerBar, { from: estimate.local!.from, to: estimate.local!.from + Math.round(analysis.fps * 12) })
    : alignBeats(analysis, estimate.bpm, beatsPerBar);
  return { analysis, estimate, alignment, drifting: !!drifting };
}
