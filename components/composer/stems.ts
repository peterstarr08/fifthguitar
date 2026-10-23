import type { StemProgress, WorkerIn, WorkerOut } from "./stemsModel";

/** Decoded song -> the 44.1 kHz stereo the model expects (a mono file is duplicated to both channels). */
async function toStereo44k(buf: AudioBuffer): Promise<[Float32Array, Float32Array]> {
  if (buf.sampleRate === 44100 && buf.numberOfChannels >= 2) return [buf.getChannelData(0).slice(), buf.getChannelData(1).slice()];
  const ctx = new OfflineAudioContext(2, Math.ceil(buf.duration * 44100), 44100);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return [out.getChannelData(0).slice(), out.getChannelData(1).slice()];
}

export interface StemJob {
  promise: Promise<{ wavs: ArrayBuffer[]; backend: string }>;
  cancel: () => void;
}

/**
 * Split a song into drums / bass / other / vocals in a Web Worker. Resolves with four 16-bit stereo WAV files
 * (in that order); rejects with Error("cancelled") if cancel() is called.
 */
export function splitIntoStems(buf: AudioBuffer, onProgress: (p: StemProgress) => void): StemJob {
  let worker: Worker | null = null;
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<{ wavs: ArrayBuffer[]; backend: string }>((res, rej) => {
    reject = rej;
    void toStereo44k(buf)
      .then(([left, right]) => {
        if (worker === null && cancelled) return rej(new Error("cancelled"));
        worker = new Worker(new URL("./stems.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (e: MessageEvent<WorkerOut>) => {
          const m = e.data;
          if (m.type === "status") onProgress(m);
          else if (m.type === "done") {
            worker?.terminate();
            res({ wavs: m.stems, backend: m.backend });
          } else {
            worker?.terminate();
            rej(new Error(m.message));
          }
        };
        worker.onerror = (e) => {
          worker?.terminate();
          rej(new Error(e.message || "The stem worker crashed."));
        };
        const msg: WorkerIn = { type: "start", left, right };
        worker.postMessage(msg, [left.buffer, right.buffer]);
      })
      .catch((e) => rej(e instanceof Error ? e : new Error(String(e))));
  });
  let cancelled = false;
  return {
    promise,
    cancel: () => {
      cancelled = true;
      worker?.terminate();
      reject(new Error("cancelled"));
    },
  };
}
