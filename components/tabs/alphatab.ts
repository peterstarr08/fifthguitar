/*
 * The Tab Editor loads alphaTab as its stand-alone script (public/alphatab/lib, see scripts/copy-alphatab.mjs)
 * rather than through the bundler: alphaTab starts its render worker, synth worker and audio worklet from the URL
 * of its own script, which only works reliably when that script is a real file.
 */

export type AlphaTab = typeof import("@coderline/alphatab");

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
export const FONT_DIR = `${BASE}/alphatab/font/`;
export const SOUNDFONT_URL = `${BASE}/alphatab/soundfont/sonivox.sf3`;

let lib: AlphaTab | null = null;
let loading: Promise<AlphaTab> | null = null;

/** The loaded library. Only call after `loadAlphaTab` has resolved. */
export function at(): AlphaTab {
  if (!lib) throw new Error("alphaTab is not loaded yet");
  return lib;
}

/** For scripts that run outside the browser (checks in Node). */
export function setAlphaTab(mod: AlphaTab) {
  lib = mod;
}

export function loadAlphaTab(): Promise<AlphaTab> {
  loading ??= new Promise<AlphaTab>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${BASE}/alphatab/lib/alphaTab.min.js`;
    script.onload = () => {
      lib = (window as unknown as { alphaTab: AlphaTab }).alphaTab;
      // the toolbar uses the same music font for its note symbols
      const font = new FontFace("fg-bravura", `url(${FONT_DIR}Bravura.woff2)`);
      document.fonts.add(font);
      void font.load().catch(() => {});
      resolve(lib);
    };
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("The score engine couldn't be downloaded. Check your connection and reload."));
    };
    document.head.appendChild(script);
  });
  return loading;
}
