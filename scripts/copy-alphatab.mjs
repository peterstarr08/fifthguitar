// Copies alphaTab's music font (Bravura) into public/alphatab/font so the Composer's Tab view loads it from the same origin.
// Runs before `dev` and `build`; a no-op when the files are already current.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "@coderline", "alphatab", "dist", "font");
const to = join(root, "public", "alphatab", "font");
if (!existsSync(from)) {
  console.warn("copy-alphatab: @coderline/alphatab is not installed; the Tab view will be unavailable");
  process.exit(0);
}
mkdirSync(to, { recursive: true });
for (const f of ["Bravura.woff2", "Bravura.woff", "Bravura.otf", "Bravura.eot", "Bravura.svg"]) {
  const src = join(from, f);
  const dst = join(to, f);
  if (existsSync(src) && !(existsSync(dst) && statSync(dst).size === statSync(src).size)) {
    copyFileSync(src, dst);
    console.log("copy-alphatab: " + f);
  }
}
