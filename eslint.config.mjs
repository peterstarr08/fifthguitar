import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // vendored onnxruntime-web files copied by scripts/copy-ort.mjs
    "public/ort/**",
    // alphaTab's script and font copied by scripts/copy-alphatab.mjs
    "public/alphatab/**",
  ]),
]);

export default eslintConfig;
