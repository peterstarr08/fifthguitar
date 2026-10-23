// Copies the ONNX Runtime Web .wasm binaries and their .mjs loaders into public/ort so the stem splitter can load them from the same origin
// (no CDN at run time). Runs before `dev` and `build`; a no-op when the files are already current.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "onnxruntime-web", "dist");
const to = join(root, "public", "ort");
if (!existsSync(from)) {
  console.warn("copy-ort: onnxruntime-web is not installed; stem splitting will be unavailable");
  process.exit(0);
}
mkdirSync(to, { recursive: true });
for (const f of ["ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
  const src = join(from, f);
  const dst = join(to, f);
  if (existsSync(src) && !(existsSync(dst) && statSync(dst).size === statSync(src).size)) {
    copyFileSync(src, dst);
    console.log("copy-ort: " + f);
  }
}
