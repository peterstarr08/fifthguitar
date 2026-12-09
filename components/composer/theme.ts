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

// Studio Graphite, the default: what runs on the server and before the first read
export const P: Palette = { bg: "#14161a", deep: "#0e1013", panel: "#1a1d23", raised: "#22262d", line: "#2c313a", line2: "#3a404b", text: "#e6e8ec", dim: "#8a93a3", accent: "#f5a524", ink: "#1a1204", acc: "245,165,36", mut: "138,147,163", rev: 0 };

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
