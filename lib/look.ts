/*
 * The app's look: a theme (colours) plus four style settings, chosen by the user and remembered in localStorage. They are plain
 * data-attributes on <html>; app/themes.css turns them into CSS variables and button / corner / density / glow rules, so every page
 * (and every canvas, through components/composer/theme.ts) follows. Defaults: Studio Graphite, raised buttons, medium corners, cozy, slight glow.
 */

export const THEMES = [
  { id: "graphite", name: "Studio Graphite", sw: ["#14161a", "#22262d", "#f5a524", "#5ec8a0"] },
  { id: "neon", name: "Neon Console", sw: ["#07070b", "#16141f", "#ff3d9a", "#2ef2ff"] },
  { id: "midnight", name: "Midnight Indigo", sw: ["#0b0d19", "#1b1f3a", "#8b7bff", "#4fd8ff"] },
  { id: "tube", name: "Warm Tube", sw: ["#12100d", "#28211a", "#e0a458", "#c8693c"] },
  { id: "carbon", name: "Carbon Teal", sw: ["#101214", "#1f2327", "#2dd4bf", "#7dd3fc"] },
  { id: "noir", name: "Rose Noir", sw: ["#09080a", "#1e1b21", "#ff5c7a", "#ffb86b"] },
] as const;
export const BUTTON_STYLES = [["raised", "Raised"], ["soft", "Soft"], ["flat", "Flat"], ["outline", "Outline"]] as const;
export const CORNERS = [["sharp", "Sharp"], ["med", "Medium"], ["round", "Round"]] as const;
export const DENSITIES = [["compact", "Compact"], ["cozy", "Cozy"]] as const;
export const GLOWS = [["off", "Off"], ["slight", "Slight"], ["strong", "Strong"]] as const;

export interface Look {
  theme: (typeof THEMES)[number]["id"];
  btn: (typeof BUTTON_STYLES)[number][0];
  radius: (typeof CORNERS)[number][0];
  density: (typeof DENSITIES)[number][0];
  glow: (typeof GLOWS)[number][0];
}
export const DEFAULT_LOOK: Look = { theme: "graphite", btn: "raised", radius: "med", density: "cozy", glow: "slight" };

const KEY = "fifthguitar-look";
const ALLOWED: Record<keyof Look, readonly string[]> = {
  theme: THEMES.map((t) => t.id),
  btn: BUTTON_STYLES.map((x) => x[0]),
  radius: CORNERS.map((x) => x[0]),
  density: DENSITIES.map((x) => x[0]),
  glow: GLOWS.map((x) => x[0]),
};

/** The saved look, each field validated (anything unknown falls back to the default). */
export function readLook(): Look {
  const out = { ...DEFAULT_LOOK };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    for (const k of Object.keys(ALLOWED) as (keyof Look)[]) if (typeof raw?.[k] === "string" && ALLOWED[k].includes(raw[k])) (out[k] as string) = raw[k];
  } catch {
    /* no storage or bad JSON: defaults */
  }
  return out;
}

const listeners = new Set<(l: Look) => void>();
export const subscribeLook = (fn: (l: Look) => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Put the look on <html> (CSS follows), remember it, and tell canvases to repaint. */
export function applyLook(look: Look, save = true) {
  const d = document.documentElement;
  for (const k of Object.keys(ALLOWED) as (keyof Look)[]) d.dataset[k] = look[k];
  if (save) {
    try {
      localStorage.setItem(KEY, JSON.stringify(look));
    } catch {
      /* private mode: applies for this visit only */
    }
  }
  listeners.forEach((fn) => fn(look));
}

/** Inline script for <head>: applies the saved look before the first paint (no flash of the default theme). */
export const LOOK_BOOT_SCRIPT = `try{var l=JSON.parse(localStorage.getItem("${KEY}")||"{}"),d=document.documentElement,a=${JSON.stringify(
  Object.fromEntries(Object.entries(ALLOWED)),
)};for(var k in a)if(typeof l[k]==="string"&&a[k].indexOf(l[k])>=0)d.dataset[k]=l[k]}catch(e){}`;
