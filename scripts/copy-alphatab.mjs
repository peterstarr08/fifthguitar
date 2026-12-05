// Copies what the browser loads from alphaTab into public/alphatab/ so it is served from our own origin:
//   font/       Bravura music font (Composer's Tab view and the Tab Editor)
//   lib/        the stand-alone script (Tab Editor; it starts its own render / synth workers from this file)
//   soundfont/  SONiVOX General MIDI soundfont (Tab Editor playback)
// Runs before `dev` and `build`; a no-op when the files are already current.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "node_modules", "@coderline", "alphatab", "dist");
const out = join(root, "public", "alphatab");
if (!existsSync(dist)) {
  console.warn("copy-alphatab: @coderline/alphatab is not installed; the Tab view and Tab Editor will be unavailable");
  process.exit(0);
}
const files = {
  font: ["Bravura.woff2", "Bravura.woff", "Bravura.otf", "Bravura.eot", "Bravura.svg", "Bravura-OFL.txt"].map((f) => ["font", f]),
  lib: [["", "alphaTab.min.js"]],
  soundfont: [["soundfont", "sonivox.sf3"], ["soundfont", "LICENSE"]],
};
for (const [folder, list] of Object.entries(files)) {
  mkdirSync(join(out, folder), { recursive: true });
  for (const [from, f] of list) {
    const src = join(dist, from, f);
    const dst = join(out, folder, f);
    if (existsSync(src) && !(existsSync(dst) && statSync(dst).size === statSync(src).size)) {
      copyFileSync(src, dst);
      console.log("copy-alphatab: " + f);
    }
  }
}
