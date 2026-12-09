import { subscribeLook } from "@/lib/look";

/*
 * The canvases (roll, arrangement, velocity, bend, EQ) draw with colours from the current theme. `P` is read live by every draw call,
 * so after a theme change (`refresh`, run from `applyLook`) they only need to repaint. The values come from the CSS variables in
 * app/themes.css (plain hex there on purpose). `acc` / `mut` are "r,g,b" triples for `rgba(${P.acc}, 0.2)`.
 */
export interface Palette {
  bg: string;
  deep: string;
  panel: string;
  raised: string;
  line: string;
  line2: string;
  text: string;
  dim: string;
  accent: string;
  ink: string;
  acc: string;
  mut: string;
  /** bumped on every theme change: canvases that cache a frame compare it */
  rev: number;
}

// Neon Console, the default: what runs on the server and before the first read
export const P: Palette = { bg: "#07070b", deep: "#040407", panel: "#0e0d15", raised: "#16141f", line: "#2a2438", line2: "#443a5e", text: "#f2efff", dim: "#8a83a6", accent: "#ff3d9a", ink: "#1c0211", acc: "255,61,154", mut: "138,131,166", rev: 0 };

const triple = (hex: string) => {
  const h = hex.replace("#", "");
  const f = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)).join(",");
};

export function refreshPalette() {
  if (typeof document === "undefined") return;
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, d: string) => {
    const x = cs.getPropertyValue(name).trim();
    return /^#[0-9a-f]{3,6}$/i.test(x) ? x : d;
  };
  P.bg = v("--bg", P.bg);
  P.deep = v("--deep", P.deep);
  P.panel = v("--panel", P.panel);
  P.raised = v("--raised", P.raised);
  P.line = v("--line", P.line);
  P.line2 = v("--line2", P.line2);
  P.text = v("--text", P.text);
  P.dim = v("--dim", P.dim);
  P.accent = v("--amber", P.accent);
  P.ink = v("--ink", P.ink);
  P.acc = triple(P.accent);
  P.mut = triple(P.dim);
  P.rev++;
}

if (typeof document !== "undefined") {
  refreshPalette();
  subscribeLook(() => refreshPalette());
}
