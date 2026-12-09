import { dev, presetChain, presetDevices } from "./fxchain";
import { RIG_V, newId, type FxDevice, type Project, type Track } from "./model";

/**
 * Projects saved before the rig (rigV absent) kept effects in four other places; this moves all of them into each track's
 * chain so the project sounds the same:
 *   - the sound's own built-in effects (now `presetChain`), unless the track had "Built-in FX" off (`dry`)
 *   - the legacy insert preset name (`fx`)
 *   - an edited synth patch's FX tail (`synth.patch.fx` / `fxOff`)
 *   - the sidechain duck amount (`duck`) and the sends into the shared reverb / delay buses (`sendR` / `sendD` + `mix`)
 * Runs from `fromSidecar`, so both the autosave and MusicXML files go through it. Safe to run twice (it checks `rigV`).
 * Version 3 also drops the old EQ's unused (switched-off) placeholder bands.
 */

interface LegacyTrack extends Track {
  dry?: boolean;
  sendR?: number;
  sendD?: number;
  duck?: number;
  fx?: string;
}
interface LegacyMix {
  master?: number;
  revSize?: number;
  revWet?: number;
  delayTime?: number;
  delayFeedback?: number;
  delayWet?: number;
}
interface LegacyPatchFx {
  fx?: { drive: number; chorus: number; width: number; delay: number; delayTime: number; reverb: number; decay: number; shimmer: number };
  fxOff?: string[];
}

/** An edited synth patch's FX tail (drive -> chorus -> width -> delay -> reverb + shimmer) as devices. */
function patchFxDevices(pt: LegacyPatchFx): FxDevice[] {
  const fx = pt.fx;
  if (!fx) return [];
  const on = (k: string) => !pt.fxOff?.includes(k);
  const out: FxDevice[] = [];
  if (fx.drive > 0 && on("drive")) out.push(dev("drive", newId(), { type: 0, drive: 0.3, tight: 60, tone: 9000, mix: fx.drive }));
  if (fx.chorus > 0 && on("chorus")) out.push(dev("chorus", newId(), { rate: 0.9, depth: 0.6, mix: fx.chorus }));
  if (Math.abs(fx.width - 0.5) > 0.01) out.push(dev("widen", newId(), { width: Math.min(1, fx.width) }));
  if (fx.delay > 0 && on("delay")) out.push(dev("delay", newId(), { time: fx.delayTime, fb: 0.38, mix: fx.delay }));
  const shimmer = fx.shimmer > 0 && on("shimmer") ? fx.shimmer : 0;
  if ((fx.reverb > 0 && on("reverb")) || shimmer) out.push(dev("reverb", newId(), { decay: fx.decay, mix: on("reverb") ? fx.reverb : 0, shimmer }));
  return out;
}

export function migrateRig(p: Project): Project {
  const v = p.rigV ?? 0;
  if (v < 2) migrateEffects(p);
  // v3: the EQ has any number of bands; the old fixed eight kept unused ones switched off (transparent), which are dropped
  if (v < 3) for (const t of p.tracks) if (t.eq) {
    t.eq = t.eq.filter((b) => b.on);
    t.eqSolo = undefined;
  }
  p.rigV = RIG_V;
  return p;
}

function migrateEffects(p: Project) {
  const mix = (p.mix ?? {}) as LegacyMix;
  for (const t of p.tracks as LegacyTrack[]) {
    const pre = !t.dry && t.kind !== "none" ? presetChain(t.kind, t.preset, newId) : [];
    const duck = (t.duck ?? 0) > 0 ? [dev("duck", newId(), { depth: t.duck! })] : [];
    const patch = t.synth?.patch as LegacyPatchFx | undefined;
    const tail = patch && t.synth!.base === t.preset ? patchFxDevices(patch) : [];
    const sends: FxDevice[] = [];
    // a send is parallel and an insert is in series: a reverb insert with mix = send x return level is close enough by ear
    if ((t.sendD ?? 0) > 0) sends.push(dev("delay", newId(), { time: mix.delayTime ?? 0.3, fb: mix.delayFeedback ?? 0.4, mix: Math.min(1, t.sendD! * (mix.delayWet ?? 1)) }));
    if ((t.sendR ?? 0) > 0) sends.push(dev("reverb", newId(), { decay: mix.revSize ?? 2.8, mix: Math.min(1, t.sendR! * (mix.revWet ?? 1)) }));
    if (t.chain || t.dry || t.fx || duck.length || tail.length || sends.length) {
      // the old order was: voice (+ its built-in effects) -> duck -> chain -> channel -> sends
      const chain = t.chain ?? [...presetDevices(t.fx ?? "", newId), dev("eq", newId(), {})];
      t.chain = [...pre, ...tail, ...duck, ...chain, ...sends];
    }
    if (patch) {
      delete patch.fx;
      delete patch.fxOff;
    }
    delete t.dry;
    delete t.sendR;
    delete t.sendD;
    delete t.duck;
    delete t.fx;
  }
  p.mix = mix.master !== undefined ? { master: mix.master } : undefined;
}
