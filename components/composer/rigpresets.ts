import { FX_DEFS } from "./fxchain";
import { factoryPreset, sanitize } from "./fxpresets";
import type { EqBand, EqType, FxDevice, FxType } from "./model";

/*
 * Whole-chain presets: the complete signal path of a track (every device in order, bypass state and parameter values, plus the
 * EQ's bands), saved under a name. Factory ones ship with the app; yours live in this browser (localStorage) and can be exported
 * to / imported from a file. The instrument / samples (the Source) are not part of it, so a preset can be tried on any track.
 * Loading replaces the track's chain (`store.applyRigPreset`).
 */

export interface RigDevice {
  type: FxType;
  on: boolean;
  p: Record<string, number>;
}
export interface RigPreset {
  id: string;
  name: string;
  group: string;
  devices: RigDevice[];
  /** The EQ device's bands (`Track.eq`); absent = flat. */
  eq?: EqBand[];
  user?: boolean;
}

const EQ_TYPES: EqType[] = ["highpass", "lowshelf", "peaking", "highshelf", "lowpass", "notch", "bandpass"];
const SLOPES = [12, 24, 36, 48] as const;
const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d);

function cleanBands(raw: unknown): EqBand[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: EqBand[] = [];
  for (const b of raw.slice(0, 16)) {
    if (!b || typeof b !== "object" || !EQ_TYPES.includes(b.type)) continue;
    const slope = SLOPES.find((s) => s === b.slope) ?? 12;
    out.push({ type: b.type, freq: num(b.freq, 10, 24000, 1000), gain: num(b.gain, -30, 30, 0), q: num(b.q, 0.1, 30, 1), slope, on: b.on !== false });
  }
  return out;
}

function cleanDevices(raw: unknown): RigDevice[] {
  if (!Array.isArray(raw)) return [];
  const out: RigDevice[] = [];
  let eq = false;
  for (const d of raw.slice(0, 24)) {
    if (!d || typeof d.type !== "string" || !(d.type in FX_DEFS)) continue;
    if (d.type === "eq") {
      if (eq) continue;
      eq = true;
    }
    out.push({ type: d.type as FxType, on: d.on !== false, p: d.type === "eq" ? {} : sanitize(d.type as FxType, d.p && typeof d.p === "object" ? d.p : {}) });
  }
  return out;
}

// ---- factory ----

const amp = (id: string) => factoryPreset("amp", id)!.p;
const fx = (type: FxType, p: Record<string, number>): RigDevice => ({ type, on: true, p: sanitize(type, p) });
const chain = (id: string, name: string, group: string, devices: RigDevice[], eq?: EqBand[]): RigPreset => ({ id: `f:${id}`, name, group, devices: [...devices, { type: "eq", on: true, p: {} }], eq });
const hp = (freq: number): EqBand => ({ type: "highpass", freq, gain: 0, q: 0.7, slope: 24, on: true });
const lp = (freq: number): EqBand => ({ type: "lowpass", freq, gain: 0, q: 0.7, slope: 12, on: true });

export const FACTORY_RIGS: RigPreset[] = [
  chain("clean-space", "Clean + chorus + space", "Clean", [
    { type: "amp", on: true, p: amp("glassy") },
    fx("chorus", { rate: 0.8, depth: 0.45, mix: 0.35 }),
    fx("delay", { time: 0.38, fb: 0.28, mix: 0.18 }),
    fx("reverb", { decay: 3, mix: 0.25 }),
  ], [hp(80)]),
  chain("blues", "Blues crunch + spring-ish verb", "Crunch", [
    { type: "amp", on: true, p: amp("blues") },
    fx("reverb", { decay: 1.8, mix: 0.2 }),
  ], [hp(70)]),
  chain("classic-rock", "Classic rock + slap delay", "Crunch", [
    { type: "amp", on: true, p: amp("crunch") },
    fx("delay", { time: 0.12, fb: 0.15, mix: 0.18 }),
    fx("reverb", { decay: 1.5, mix: 0.15 }),
  ], [hp(80)]),
  chain("hard-rock", "Hard rock lead", "Lead", [
    { type: "amp", on: true, p: amp("hardrock") },
    fx("delay", { time: 0.34, fb: 0.3, mix: 0.22 }),
    fx("reverb", { decay: 2.2, mix: 0.18 }),
  ], [hp(90), lp(9000)]),
  chain("modern-metal", "Modern high gain", "High gain", [
    { type: "amp", on: true, p: amp("highgain") },
    fx("reverb", { decay: 1.2, mix: 0.1 }),
  ], [hp(90), lp(8500)]),
  chain("djent", "Djent chug", "High gain", [{ type: "amp", on: true, p: amp("djent") }], [hp(100), lp(8000)]),
];

// ---- user presets (browser storage) ----

const KEY = "fifthguitar-rig-presets";
const FILE_APP = "fifthguitar-rig-presets";

function readAll(): RigPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((x) => x && typeof x.name === "string" && Array.isArray(x.devices)).map((x) => ({ id: String(x.id), name: x.name, group: "My presets", user: true, devices: cleanDevices(x.devices), eq: cleanBands(x.eq) }));
  } catch {
    return [];
  }
}
function writeAll(list: RigPreset[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.map(({ id, name, devices, eq }) => ({ id, name, devices, eq }))));
  } catch {
    throw new Error("The browser wouldn't store the preset (private mode or storage full).");
  }
}

export const userRigPresets = (): RigPreset[] => readAll().sort((a, b) => a.name.localeCompare(b.name));
const userId = (name: string) => `u:${name.trim().toLowerCase()}`;

/** Save (or overwrite, same name) the track's current chain. `eq` are the track's EQ bands. */
export function saveUserRigPreset(name: string, devices: FxDevice[], eq: EqBand[] | undefined): RigPreset {
  const clean = name.trim().slice(0, 40);
  if (!clean) throw new Error("Give the preset a name.");
  const preset: RigPreset = {
    id: userId(clean),
    name: clean,
    group: "My presets",
    user: true,
    devices: cleanDevices(devices.map((d) => ({ type: d.type, on: d.on, p: d.p }))),
    eq: cleanBands(eq?.map((b) => ({ ...b }))),
  };
  writeAll([...readAll().filter((x) => x.id !== preset.id), preset]);
  return preset;
}

export function deleteUserRigPreset(id: string) {
  writeAll(readAll().filter((x) => x.id !== id));
}

export function exportUserRigPresets(): string {
  return JSON.stringify({ app: FILE_APP, v: 1, presets: readAll().map(({ name, devices, eq }) => ({ name, devices, eq })) }, null, 2);
}

export function importUserRigPresets(text: string): { added: number; replaced: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That isn't a preset file.");
  }
  const o = data as { app?: string; presets?: { name?: unknown; devices?: unknown; eq?: unknown }[] };
  if (o?.app !== FILE_APP || !Array.isArray(o.presets)) throw new Error("That isn't a Fifth Guitar chain preset file.");
  const list = readAll();
  let added = 0;
  let replaced = 0;
  for (const x of o.presets) {
    if (typeof x.name !== "string" || !x.name.trim() || !Array.isArray(x.devices)) continue;
    const name = x.name.trim().slice(0, 40);
    const preset: RigPreset = { id: userId(name), name, group: "My presets", user: true, devices: cleanDevices(x.devices), eq: cleanBands(x.eq) };
    const at = list.findIndex((q) => q.id === preset.id);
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
