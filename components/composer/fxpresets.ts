import { CABS } from "./amp";
import { FX_DEFS } from "./fxchain";
import type { FxType } from "./model";
import { RIGS, type Rig } from "./rigs";
import { SAT_TYPES } from "./saturator";

/*
 * Named presets for one effect device. Factory presets ship with the app; user presets live in the browser (localStorage) and can be
 * exported to / imported from a JSON file. A preset is a full set of that device's parameter values (`FxDevice.p`).
 */

export interface FxPreset {
  id: string;
  name: string;
  type: FxType;
  group: string;
  p: Record<string, number>;
  user?: boolean;
}

/** `partial` on top of the device's defaults, so loading a preset always sets every parameter. */
function full(type: FxType, partial: Record<string, number>): Record<string, number> {
  const p: Record<string, number> = {};
  for (const d of FX_DEFS[type].params) p[d.key] = d.def;
  return { ...p, ...partial };
}

const typeIndex = (t: string) => Math.max(0, SAT_TYPES.findIndex((x) => x.id === t));
const cabIndex = (c: string) => Math.max(0, CABS.findIndex((x) => x.id === c));

const rigParams = (r: Rig) =>
  full("amp", {
    type: typeIndex(r.sat.type),
    drive: r.sat.drive,
    push: r.amp.push,
    tight: r.sat.tight,
    tone: r.sat.tone,
    bias: r.sat.bias,
    stage2: r.amp.stage2,
    hard2: r.amp.stage2Hard ? 1 : 0,
    gate: r.amp.gate,
    bass: r.amp.bass,
    mid: r.amp.mid,
    midf: r.amp.midFreq,
    treble: r.amp.treble,
    pres: r.amp.presence,
    out: r.amp.out,
    cab: cabIndex(r.cab),
  });

const driveSet = (name: string, p: Record<string, number>): FxPreset => ({ id: `f:drive:${name}`, name, type: "drive", group: "Factory", p: full("drive", p) });

const FACTORY: Partial<Record<FxType, FxPreset[]>> = {
  amp: RIGS.map((r) => ({ id: `f:amp:${r.id}`, name: r.name, type: "amp" as const, group: r.group, p: rigParams(r) })),
  drive: [
    driveSet("Subtle warmth", { type: 0, drive: 0.12, tight: 60, tone: 12000 }),
    driveSet("Tape", { type: 1, drive: 0.15, bias: 0.2, tone: 8500, mix: 0.7 }),
    driveSet("Tube crunch", { type: 1, drive: 0.4, bias: 0.3, tight: 110, tone: 6500 }),
    driveSet("Hard clip", { type: 2, drive: 0.6, tight: 150, tone: 6000 }),
    driveSet("Fuzz", { type: 3, drive: 0.6, bias: 0.2, tight: 120, tone: 4500 }),
    driveSet("Lo-fi", { type: 2, drive: 0.2, tight: 100, tone: 3800, mix: 0.5 }),
  ],
};

export const factoryPreset = (type: FxType, id: string): FxPreset | undefined => FACTORY[type]?.find((x) => x.id === `f:${type}:${id}`);
export const factoryPresets = (type: FxType): FxPreset[] => FACTORY[type] ?? [];

// ---- user presets (browser storage) ----

const KEY = "fifthguitar-fx-presets";
const FILE_APP = "fifthguitar-fx-presets";

function readAll(): FxPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x) => x && typeof x.name === "string" && x.type in FX_DEFS && x.p && typeof x.p === "object") : [];
  } catch {
    return [];
  }
}
function writeAll(list: FxPreset[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.map(({ id, name, type, p }) => ({ id, name, type, p }))));
  } catch {
    throw new Error("The browser wouldn't store the preset (private mode or storage full).");
  }
}

export const userPresets = (type: FxType): FxPreset[] =>
  readAll()
    .filter((x) => x.type === type)
    .map((x) => ({ ...x, group: "My presets", user: true }))
    .sort((a, b) => a.name.localeCompare(b.name));

const userId = (type: FxType, name: string) => `u:${type}:${name.trim().toLowerCase()}`;

/** Save (or overwrite, same name) a user preset for a device type. */
export function saveUserPreset(type: FxType, name: string, p: Record<string, number>): FxPreset {
  const clean = name.trim().slice(0, 40);
  if (!clean) throw new Error("Give the preset a name.");
  const preset: FxPreset = { id: userId(type, clean), name: clean, type, group: "My presets", user: true, p: sanitize(type, p) };
  writeAll([...readAll().filter((x) => x.id !== preset.id), preset]);
  return preset;
}

export function deleteUserPreset(id: string) {
  writeAll(readAll().filter((x) => x.id !== id));
}

/** Keep only this device's known parameters, as finite numbers inside their range. */
export function sanitize(type: FxType, p: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of FX_DEFS[type].params) {
    const x = p[d.key];
    if (typeof x === "number" && Number.isFinite(x)) out[d.key] = Math.max(d.min, Math.min(d.max, x));
  }
  return full(type, out);
}

/** All of the user's presets as a JSON file's text. */
export function exportUserPresets(): string {
  const presets = readAll().map(({ name, type, p }) => ({ name, type, p }));
  return JSON.stringify({ app: FILE_APP, v: 1, presets }, null, 2);
}

/** Merge presets from a file (same name + device replaces). Returns how many were added / replaced. */
export function importUserPresets(text: string): { added: number; replaced: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That isn't a preset file.");
  }
  const o = data as { app?: string; presets?: { name?: unknown; type?: unknown; p?: unknown }[] };
  if (o?.app !== FILE_APP || !Array.isArray(o.presets)) throw new Error("That isn't a Fifth Guitar preset file.");
  const list = readAll();
  let added = 0;
  let replaced = 0;
  for (const x of o.presets) {
    if (typeof x.name !== "string" || typeof x.type !== "string" || !(x.type in FX_DEFS) || x.type === "eq" || !x.p || typeof x.p !== "object") continue;
    const type = x.type as FxType;
    const name = x.name.trim().slice(0, 40);
    if (!name) continue;
    const id = userId(type, name);
    const at = list.findIndex((q) => q.id === id);
    const preset: FxPreset = { id, name, type, group: "My presets", user: true, p: sanitize(type, x.p as Record<string, number>) };
    if (at >= 0) {
      list[at] = preset;
      replaced++;
    } else {
      list.push(preset);
      added++;
    }
  }
  writeAll(list);
  return { added, replaced };
}

/** True when the device's values equal the preset's (so the menu can show which one is loaded). */
export function matches(preset: FxPreset, p: Record<string, number>, type: FxType): boolean {
  return FX_DEFS[type].params.every((d) => Math.abs((p[d.key] ?? d.def) - (preset.p[d.key] ?? d.def)) < 1e-6);
}
