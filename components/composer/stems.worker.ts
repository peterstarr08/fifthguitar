import * as ort from "onnxruntime-web/webgpu";
import { DATA_FILE_NAME, MODEL_CACHE, MODEL_DATA_BYTES, MODEL_DATA_URL, MODEL_ONNX_BYTES, MODEL_ONNX_URL, type WorkerIn, type WorkerOut } from "./stemsModel";
import { SEGMENT, separate, type ModelRunner } from "./stemsDsp";

/*
 * Runs entirely off the main thread: download (or read from the Cache API) the HTDemucs model, build an ONNX Runtime
 * session (WebGPU when the browser has it, otherwise single-threaded WASM, which is much slower), then run the
 * separation in stemsDsp.ts. Terminating the worker is how the UI cancels.
 */
const ctx = self as unknown as { postMessage(m: WorkerOut, t?: Transferable[]): void; onmessage: ((e: MessageEvent<WorkerIn>) => void) | null };
const post = (m: WorkerOut, t?: Transferable[]) => ctx.postMessage(m, t);

async function fetchBytes(url: string, expected: number, label: string): Promise<Uint8Array> {
  const cache = typeof caches !== "undefined" ? await caches.open(MODEL_CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) {
    const b = new Uint8Array(await hit.arrayBuffer());
    if (b.length === expected) {
      post({ type: "status", phase: "download", text: `${label} (from cache)`, pct: 1 });
      return b;
    }
    await cache?.delete(url);
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Couldn't download the stem model (${res.status}). Check your connection and try again.`);
  const out = new Uint8Array(expected);
  const reader = res.body.getReader();
  let got = 0;
  let lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > expected) throw new Error("The stem model download was larger than expected.");
    out.set(value, got);
    got += value.length;
    const now = performance.now();
    if (now - lastPost > 150) {
      lastPost = now;
      post({ type: "status", phase: "download", text: `Downloading ${label}`, pct: got / expected });
    }
  }
  if (got !== expected) throw new Error("The stem model download was cut short. Check your connection and try again.");
  await cache?.put(url, new Response(out, { headers: { "content-type": "application/octet-stream" } })).catch(() => undefined);
  return out;
}

ctx.onmessage = async (e) => {
  if (e.data.type !== "start") return;
  try {
    const { left, right } = e.data;
    const onnx = await fetchBytes(MODEL_ONNX_URL, MODEL_ONNX_BYTES, "model graph");
    const data = await fetchBytes(MODEL_DATA_URL, MODEL_DATA_BYTES, "stem model (170 MB, first time only)");

    ort.env.wasm.wasmPaths = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/ort/`;
    // without cross-origin isolation (it would break the YouTube strip) WASM is single-threaded
    ort.env.wasm.numThreads = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

    // the WebGPU API existing isn't enough: it needs a real adapter (some machines expose the API but have no usable GPU)
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    const hasGpu = !!gpu && !!(await gpu.requestAdapter().catch(() => null));
    const open = (provider: "webgpu" | "wasm") =>
      ort.InferenceSession.create(onnx, { executionProviders: [provider], externalData: [{ path: DATA_FILE_NAME, data }], graphOptimizationLevel: "all" });

    post({ type: "status", phase: "load", text: hasGpu ? "Preparing the model on your GPU…" : "Preparing the model (no GPU available: this will be slow)…" });
    let backend: "webgpu" | "wasm" = hasGpu ? "webgpu" : "wasm";
    let session: ort.InferenceSession;
    try {
      session = await open(backend);
    } catch {
      if (backend === "wasm") throw new Error("Couldn't start the stem model in this browser.");
      backend = "wasm";
      post({ type: "status", phase: "load", text: "GPU unavailable, preparing the model on the CPU (slow)…" });
      session = await open("wasm");
    }

    const runWith = async (s: ort.InferenceSession, x: Float32Array, xt: Float32Array) => {
      const out = await s.run({ x: new ort.Tensor("float32", x, [1, 4, 2048, 336]), xt: new ort.Tensor("float32", xt, [1, 2, SEGMENT]) });
      return { x: out.x_out.data as Float32Array, xt: out.xt_out.data as Float32Array };
    };
    let first = true;
    const runner: ModelRunner = {
      async run(x, xt) {
        try {
          return await runWith(session, x, xt);
        } catch (err) {
          // a GPU that loaded the model but can't run it: fall back to the CPU once and retry this segment
          if (!(first && backend === "webgpu")) throw err;
          backend = "wasm";
          post({ type: "status", phase: "load", text: "The GPU couldn't run the model, switching to the CPU (slow)…" });
          session = await open("wasm");
          return runWith(session, x, xt);
        } finally {
          first = false;
        }
      },
    };

    const t0 = performance.now();
    post({ type: "status", phase: "run", text: "Separating…", pct: 0 });
    const stems = await separate(left, right, runner, {
      onProgress: (done, total) => {
        const el = (performance.now() - t0) / 1000;
        post({ type: "status", phase: "run", text: `Separating ${done}/${total}`, pct: done / total, etaSec: (el / done) * (total - done) });
      },
    });
    post({ type: "done", stems, backend }, stems);
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
