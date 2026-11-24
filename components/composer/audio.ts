import * as Tone from "tone";

/** Decoded files + waveform peaks, keyed by source key (not part of the serialisable project). */
export interface AudioData {
  buffer: AudioBuffer;
  peaks: Float32Array; // [min, max] pairs, one per PEAK_CHUNK samples (mono mix)
}

export const PEAK_CHUNK = 256;
export const audioData = new Map<string, AudioData>(); // keyed by source key (Project.sources), shared by every clip of that file

export async function sha1(data: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest("SHA-1", data);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function computePeaks(buf: AudioBuffer): Float32Array {
  const n = Math.ceil(buf.length / PEAK_CHUNK);
  const out = new Float32Array(n * 2);
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let lo = 0;
    let hi = 0;
    const end = Math.min(buf.length, (i + 1) * PEAK_CHUNK);
    for (let j = i * PEAK_CHUNK; j < end; j++) {
      let v = 0;
      for (const ch of chans) v += ch[j];
      v /= chans.length;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out[i * 2] = lo;
    out[i * 2 + 1] = hi;
  }
  return out;
}

/** Decode a file's bytes with the shared Tone context. `bytes` is consumed (detached) by decoding. */
export async function decode(bytes: ArrayBuffer): Promise<AudioData> {
  const ctx = Tone.getContext().rawContext as unknown as BaseAudioContext;
  const buffer = await ctx.decodeAudioData(bytes);
  return { buffer, peaks: computePeaks(buffer) };
}
