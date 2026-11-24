/*
 * One icon set for the whole Composer: 24x24 stroke icons as SVG path data. React renders them as
 * <svg> (Icon.tsx) and the roll draws the very same paths on its canvas via Path2D (drum-row labels),
 * so a drum looks identical in the sidebar, the buttons and the roll gutter.
 * Most are Feather-style; the drum / instrument ones are hand drawn to read at 16px.
 */
export interface IconDef {
  d: string[];
  fill?: boolean; // solid shapes (transport)
}

const plate = (y: number) => `M3 ${y}c3-2.5 15-2.5 18 0-3 2.5-15 2.5-18 0z`;

export const ICONS: Record<string, IconDef> = {
  // transport + history
  play: { d: ["M7 4.5l13 7.5-13 7.5z"], fill: true },
  pause: { d: ["M6.5 4h3.5v16H6.5z", "M14 4h3.5v16H14z"], fill: true },
  stop: { d: ["M6 6h12v12H6z"], fill: true },
  undo: { d: ["M3 7v6h6", "M21 17a9 9 0 0 0-15-6.7L3 13"] },
  redo: { d: ["M21 7v6h-6", "M3 17a9 9 0 0 1 15-6.7L21 13"] },

  // mixer: three faders
  mixer: { d: ["M6 4v16", "M12 4v16", "M18 4v16", "M4 14h4", "M10 8h4", "M16 16h4"] },

  // editing tools
  draw: { d: ["M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z", "M15 5l4 4"] },
  select: { d: ["M3 3l7.07 17 2.51-7.39L20 10.1z", "M13 13l6 6"] },
  erase: { d: ["M20 20H8.5l-4.7-4.7a2 2 0 0 1 0-2.8l8.7-8.7a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8z", "M8.5 20l-3-3", "M9.5 9.5l6 6"] },

  // toggles
  snap: { d: ["M6 15V4h4v11a2 2 0 0 0 4 0V4h4v11a6 6 0 0 1-12 0z", "M6 8.5h4M14 8.5h4"] },
  click: { d: ["M8.2 21 6 5.6C5.9 4.7 6.7 4 7.6 4h8.8c.9 0 1.7.7 1.6 1.6L15.8 21z", "M12 16.5 15.5 7", "M9.5 21h5"] },
  loop: { d: ["M17 1l4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "M7 23l-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"] },
  follow: { d: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v4M12 18v4M2 12h4M18 12h4"] },
  lock: { d: ["M5 11h14v10H5z", "M8 11V7a4 4 0 0 1 8 0v4"] },
  eye: { d: ["M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"] },
  eyeOff: { d: ["M17.9 17.9A10 10 0 0 1 12 19C5.5 19 1.5 12 1.5 12a18 18 0 0 1 5-5.7", "M9.9 5.2A9 9 0 0 1 12 5c6.5 0 10.5 7 10.5 7a18 18 0 0 1-2.2 3.2", "M9.9 9.9a3 3 0 0 0 4.2 4.2", "M2 2l20 20"] },

  // file / app
  present: { d: ["M2 4h20v13H2z", "M8 21h8", "M12 17v4", "M10.5 7.8l4.5 2.2-4.5 2.2z"] },
  restart: { d: ["M1 4v6h6", "M3.5 15a9 9 0 1 0 2.1-9.4L1 10"] },
  download: { d: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"] },
  hand: {
    d: [
      "M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2",
      "M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2",
      "M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8",
      "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
    ],
  },
  import: { d: ["M9 18V5l12-2v13", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"] },
  youtube: { d: ["M2.5 17a24 24 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49 49 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24 24 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49 49 0 0 1-16.2 0A2 2 0 0 1 2.5 17z", "M10 15l5-3-5-3z"] },
  open: { d: ["M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"] },
  save: { d: ["M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z", "M17 21v-8H7v8", "M7 3v5h8"] },
  new: { d: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M12 18v-6M9 15h6"] },
  help: { d: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3", "M12 17h.01"] },
  link: { d: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"] },
  plus: { d: ["M12 5v14M5 12h14"] },
  close: { d: ["M18 6L6 18M6 6l12 12"] },
  grip: { d: ["M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"] },
  chevDown: { d: ["M6 9l6 6 6-6"] },
  chevUp: { d: ["M6 15l6-6 6 6"] },
  // vertical (pitch-row) zoom of the roll
  rowsTaller: { d: ["M12 3v18", "M8 7l4-4 4 4", "M8 17l4 4 4-4"] },
  rowsShorter: { d: ["M12 3v6", "M12 21v-6", "M8 6l4 4 4-4", "M8 18l4-4 4 4"] },
  rowsFit: { d: ["M4 4h16", "M4 20h16", "M12 8v8", "M9 10l3-3 3 3", "M9 14l3 3 3-3"] },

  // track kinds
  guitar: { d: ["M8 12a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M11 13l8.5-8.5", "M18 3l3 3", "M8 16h.01"] },
  synth: { d: ["M2 6h20v12H2z", "M7 6v12M12 6v12M17 6v12", "M9.5 6v7M14.5 6v7"] },
  bass: { d: ["M2 12c2-8 4-8 6 0s4 8 6 0 4-8 8 0"] },
  audio: { d: ["M3 10v4M7 7v10M11 3v18M15 8v8M19 10v4"] },

  // drum kit (also the drum track's own icon: "drums")
  kick: { d: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"] },
  snare: { d: ["M4 11c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z", "M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6", "M5 3l6 4M19 3l-6 4"] },
  tom: { d: ["M4 8c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z", "M4 8v9c0 1.7 3.6 3 8 3s8-1.3 8-3V8", "M8 13v6M12 14v6.5M16 13v6"] },
  clap: { d: ["M12 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v3.5M4.9 4.9l2.4 2.4M19.1 4.9l-2.4 2.4M2 13h3M19 13h3"] },
  hat: { d: [plate(9), "M4 12.8c3 2 13 2 16 0", "M12 15v6M8.5 21h7"] },
  openhat: { d: [plate(5), "M4 12.8c3 2 13 2 16 0", "M12 15v6M8.5 21h7", "M2.5 9l1.5 1M21.5 9l-1.5 1"] },
  rim: { d: ["M3 3l8 7", "M5 15c0-1.5 3-2.7 7-2.7s7 1.2 7 2.7-3 2.7-7 2.7-7-1.2-7-2.7z", "M5 15v4c0 1.5 3 2.7 7 2.7s7-1.2 7-2.7v-4", "M14 6l2-2M16 9.5l3-1"] },
  crash: { d: [plate(8), "M12 11v10M8.5 21h7", "M12 1.5V4M5.5 3l1.5 2M18.5 3L17 5"] },
};
// the Drums track's icon is the snare
ICONS.drums = ICONS.snare;

/** Icon for each drum-roll pitch (matches DRUM_ROWS in model.ts). */
export const DRUM_ICON: Record<number, string> = {
  36: "kick",
  37: "rim",
  38: "snare",
  39: "clap",
  42: "hat",
  45: "tom",
  46: "openhat",
  49: "crash",
};

/** Icon for each drum sound (what a pad plays). */
export const SOUND_ICON: Record<string, string> = { kick: "kick", snare: "snare", clap: "clap", rim: "rim", hat: "hat", ohat: "openhat", crash: "crash", tom: "tom" };

const cache = new Map<string, Path2D[]>();

/** Draw an icon on a canvas at (x, y), `size` px square, in `color`. */
export function drawIcon(g: CanvasRenderingContext2D, name: string, x: number, y: number, size: number, color: string) {
  const def = ICONS[name];
  if (!def) return;
  let paths = cache.get(name);
  if (!paths) cache.set(name, (paths = def.d.map((d) => new Path2D(d))));
  g.save();
  g.translate(x, y);
  g.scale(size / 24, size / 24);
  g.lineWidth = 2;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = color;
  g.fillStyle = color;
  for (const p of paths) {
    if (def.fill) g.fill(p);
    else g.stroke(p);
  }
  g.restore();
}
