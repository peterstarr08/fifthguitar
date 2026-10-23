/*
 * The stem-separation model: HTDemucs v4 exported to ONNX (MIT, derived from facebookresearch/demucs), hosted on
 * Hugging Face. Downloaded on first use (about 170 MB) and kept in the browser's Cache API afterwards.
 */
const BASE = "https://huggingface.co/webnn/stem-separator/resolve/main/onnx/";

export const MODEL_ONNX_URL = BASE + "htdemucs_fwd.onnx";
export const MODEL_DATA_URL = BASE + "htdemucs_fwd.onnx.data";
/** The graph refers to its weights by this file name. */
export const DATA_FILE_NAME = "htdemucs_fwd.onnx.data";
/** Exact sizes: used for download progress (cross-origin Content-Length isn't readable) and as an integrity check. */
export const MODEL_ONNX_BYTES = 2385507;
export const MODEL_DATA_BYTES = 168361984;
export const MODEL_CACHE = "fifthguitar-models";

export interface StemProgress {
  phase: "download" | "load" | "run";
  text: string;
  pct?: number; // 0..1 when known
  etaSec?: number;
}

export type WorkerIn = { type: "start"; left: Float32Array; right: Float32Array };
export type WorkerOut =
  | ({ type: "status" } & StemProgress)
  | { type: "done"; stems: ArrayBuffer[]; backend: string }
  | { type: "error"; message: string };
