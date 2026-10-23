import { makeFft } from "./fft";

/*
 * HTDemucs v4 pre/post-processing for the ONNX export at huggingface.co/webnn/stem-separator (MIT). The ONNX graph
 * covers only the network body; the STFT / iSTFT around it are done here, following Demucs' own `_spec` / `_ispec`:
 *   - STFT: nfft 4096, hop 1024, periodic Hann, normalised (x 1/64), Demucs' reflect pad then torch.stft's centre
 *     pad, keep frames [2, 338) and drop the Nyquist bin -> a [4, 2048, 336] complex-as-channels spectrogram
 *     (re L, im L, re R, im R).
 *   - Both model inputs are standardised by their own global mean / unbiased std (+1e-5) and the outputs are
 *     de-standardised by the same numbers.
 *   - Audio is cut into 343,980-sample (7.8 s @ 44.1 kHz) segments with 50 % overlap, cross-faded with triangular
 *     weights. Overlap-add runs through a sliding window and the result is finished to 16-bit WAV as it goes, so
 *     memory stays flat however long the song is.
 */

export const SAMPLE_RATE = 44100;
export const SEGMENT = 343980;
export const OVERLAP = 171990;
export const STEM_NAMES = ["drums", "bass", "other", "vocals"] as const;
export type StemName = (typeof STEM_NAMES)[number];

const NFFT = 4096;
const HOP = 1024;
const BINS = NFFT / 2; // 2048: the Nyquist bin is dropped
const FRAMES = 336;
const DEMUCS_PAD = (HOP / 2) * 3; // 1536
const CENTER_PAD = NFFT / 2; // 2048
const PLANE = BINS * FRAMES;
const SEG_HOP = SEGMENT - OVERLAP;
const EDGE_PAD = 4096;

const fft = makeFft(NFFT);
const hann = (() => {
  const w = new Float32Array(NFFT);
  for (let i = 0; i < NFFT; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT); // periodic
  return w;
})();

/** Mirror-pad without repeating the edge sample (numpy / torch "reflect"). */
function reflectPad(sig: Float32Array, left: number, right: number): Float32Array {
  const n = sig.length;
  const out = new Float32Array(left + n + right);
  out.set(sig, left);
  for (let i = 0; i < left; i++) out[left - 1 - i] = sig[Math.min(n - 1, i + 1)];
  for (let i = 0; i < right; i++) out[left + n + i] = sig[Math.max(0, n - 2 - i)];
  return out;
}

/** STFT of one SEGMENT-long channel into planar [bin * FRAMES + frame] real / imaginary arrays. */
export function stftChannel(sig: Float32Array, outRe: Float32Array, outIm: Float32Array) {
  const p = reflectPad(reflectPad(sig, DEMUCS_PAD, DEMUCS_PAD + FRAMES * HOP - sig.length), CENTER_PAD, CENTER_PAD);
  const re = new Float32Array(NFFT);
  const im = new Float32Array(NFFT);
  const scale = 1 / Math.sqrt(NFFT);
  for (let f = 0; f < FRAMES; f++) {
    const start = (f + 2) * HOP;
    for (let i = 0; i < NFFT; i++) {
      re[i] = p[start + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < BINS; k++) {
      outRe[k * FRAMES + f] = re[k] * scale;
      outIm[k * FRAMES + f] = im[k] * scale;
    }
  }
}

const PADDED_FRAMES = FRAMES + 4;
const OLA_LEN = (PADDED_FRAMES - 1) * HOP + NFFT;

/** Inverse of stftChannel; input values are first mapped through `v * std + mean`. Returns SEGMENT samples. */
export function istftChannel(inRe: Float32Array, inIm: Float32Array, mean: number, std: number): Float32Array {
  const acc = new Float32Array(OLA_LEN);
  const wsum = new Float32Array(OLA_LEN);
  const re = new Float32Array(NFFT);
  const im = new Float32Array(NFFT);
  const scale = 1 / Math.sqrt(NFFT); // undoes the forward normalisation (torch.istft normalized=True)
  for (let f = 0; f < PADDED_FRAMES; f++) {
    re.fill(0);
    im.fill(0);
    const fr = f - 2; // two zero frames of padding on each side
    if (fr >= 0 && fr < FRAMES) {
      for (let k = 0; k < BINS; k++) {
        const xr = inRe[k * FRAMES + fr] * std + mean;
        const xi = inIm[k * FRAMES + fr] * std + mean;
        re[k] = xr;
        im[k] = -xi; // conjugate for the forward-FFT-as-inverse trick
        if (k > 0) {
          re[NFFT - k] = xr; // Hermitian mirror: X[N-k] = conj(X[k]); stored already conjugated -> +xi
          im[NFFT - k] = xi;
        }
      }
      // bin 2048 (Nyquist) stays 0
    }
    fft(re, im);
    const o = f * HOP;
    for (let i = 0; i < NFFT; i++) {
      acc[o + i] += re[i] * scale * hann[i];
      wsum[o + i] += hann[i] * hann[i];
    }
  }
  const out = new Float32Array(SEGMENT);
  const off = CENTER_PAD + DEMUCS_PAD;
  for (let j = 0; j < SEGMENT; j++) {
    const w = wsum[off + j];
    out[j] = w > 1e-8 ? acc[off + j] / w : acc[off + j];
  }
  return out;
}

export function stats(a: Float32Array): { mean: number; std: number } {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i];
  const mean = sum / a.length;
  let sq = 0;
  for (let i = 0; i < a.length; i++) sq += (a[i] - mean) ** 2;
  return { mean, std: Math.sqrt(sq / (a.length - 1)) }; // unbiased, like torch.std
}

export interface ModelRunner {
  /** x: [1,4,2048,336] normalised spectrogram, xt: [1,2,SEGMENT] normalised waveform -> x_out [1,16,2048,336], xt_out [1,8,SEGMENT] */
  run(x: Float32Array, xt: Float32Array): Promise<{ x: Float32Array; xt: Float32Array }>;
}

const EPS = 1e-5;

/** One SEGMENT-long stereo chunk through the model; returns 8 planar channels (stem * 2 + channel). */
async function processSegment(l: Float32Array, r: Float32Array, model: ModelRunner): Promise<Float32Array[]> {
  const x = new Float32Array(4 * PLANE);
  stftChannel(l, x.subarray(0, PLANE), x.subarray(PLANE, 2 * PLANE));
  stftChannel(r, x.subarray(2 * PLANE, 3 * PLANE), x.subarray(3 * PLANE, 4 * PLANE));
  const xt = new Float32Array(2 * SEGMENT);
  xt.set(l, 0);
  xt.set(r, SEGMENT);

  const sx = stats(x);
  const sxt = stats(xt);
  const kx = 1 / (EPS + sx.std);
  const kxt = 1 / (EPS + sxt.std);
  for (let i = 0; i < x.length; i++) x[i] = (x[i] - sx.mean) * kx;
  for (let i = 0; i < xt.length; i++) xt[i] = (xt[i] - sxt.mean) * kxt;

  const out = await model.run(x, xt);
  const res: Float32Array[] = [];
  for (let s = 0; s < 4; s++) {
    for (let ch = 0; ch < 2; ch++) {
      const base = (s * 4 + ch * 2) * PLANE;
      const wave = istftChannel(out.x.subarray(base, base + PLANE), out.x.subarray(base + PLANE, base + 2 * PLANE), sx.mean, sx.std);
      const tb = (s * 2 + ch) * SEGMENT;
      for (let j = 0; j < SEGMENT; j++) wave[j] += out.xt[tb + j] * sxt.std + sxt.mean;
      res.push(wave);
    }
  }
  return res;
}

function wavHeader(frames: number): Uint8Array {
  const dataBytes = frames * 4;
  const h = new DataView(new ArrayBuffer(44));
  const tag = (o: number, s: string) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  h.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); // PCM
  h.setUint16(22, 2, true); // stereo
  h.setUint32(24, SAMPLE_RATE, true);
  h.setUint32(28, SAMPLE_RATE * 4, true);
  h.setUint16(32, 4, true);
  h.setUint16(34, 16, true);
  tag(36, "data");
  h.setUint32(40, dataBytes, true);
  return new Uint8Array(h.buffer);
}

export interface SeparateOptions {
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}

/**
 * Split a 44.1 kHz stereo mix into drums / bass / other / vocals. Returns four 16-bit stereo WAV files (bytes),
 * in STEM_NAMES order. Throws "cancelled" if shouldCancel() turns true between segments.
 */
export async function separate(leftIn: Float32Array, rightIn: Float32Array, model: ModelRunner, opts: SeparateOptions = {}): Promise<ArrayBuffer[]> {
  const total = leftIn.length;
  // Demucs' transform is lossy for the first / last couple of frames of each segment. Pad the song with a little
  // silence so that artefact lands on silence instead of the first and last milliseconds of the music.
  const left = new Float32Array(total + 2 * EDGE_PAD);
  const right = new Float32Array(total + 2 * EDGE_PAD);
  left.set(leftIn, EDGE_PAD);
  right.set(rightIn, EDGE_PAD);
  const padded = total + 2 * EDGE_PAD;
  const count = Math.max(1, Math.ceil((padded - OVERLAP) / SEG_HOP));
  const wavs = STEM_NAMES.map(() => new ArrayBuffer(44 + total * 4));
  const views = wavs.map((b) => new Int16Array(b, 44));
  wavs.forEach((b) => new Uint8Array(b).set(wavHeader(total), 0));

  const acc = Array.from({ length: 8 }, () => new Float32Array(SEGMENT));
  const wacc = new Float32Array(SEGMENT);
  const weight = (j: number) => (j < OVERLAP ? (j + 1) / OVERLAP : j >= SEGMENT - OVERLAP ? (SEGMENT - j) / OVERLAP : 1);

  for (let i = 0; i < count; i++) {
    if (opts.shouldCancel?.()) throw new Error("cancelled");
    const start = i * SEG_HOP;
    const real = Math.min(SEGMENT, padded - start);
    const l = new Float32Array(SEGMENT);
    const r = new Float32Array(SEGMENT);
    l.set(left.subarray(start, start + real));
    r.set(right.subarray(start, start + real));

    const res = await processSegment(l, r, model);
    for (let j = 0; j < SEGMENT; j++) {
      const w = weight(j);
      wacc[j] += w;
      for (let k = 0; k < 8; k++) acc[k][j] += res[k][j] * w;
    }

    // samples before the next segment starts can no longer change: finish them to 16-bit
    const last = i === count - 1;
    const fin = last ? real : SEG_HOP;
    for (let j = 0; j < fin; j++) {
      const q = start + j - EDGE_PAD; // position in the original song
      if (q < 0 || q >= total) continue;
      const inv = wacc[j] > 0 ? 1 / wacc[j] : 0;
      const o = q * 2;
      for (let s = 0; s < 4; s++) {
        views[s][o] = Math.max(-32768, Math.min(32767, Math.round(acc[s * 2][j] * inv * 32767)));
        views[s][o + 1] = Math.max(-32768, Math.min(32767, Math.round(acc[s * 2 + 1][j] * inv * 32767)));
      }
    }
    if (!last) {
      for (const a of acc) {
        a.copyWithin(0, SEG_HOP, SEGMENT);
        a.fill(0, SEGMENT - SEG_HOP);
      }
      wacc.copyWithin(0, SEG_HOP, SEGMENT);
      wacc.fill(0, SEGMENT - SEG_HOP);
    }
    opts.onProgress?.(i + 1, count);
  }
  return wavs;
}
