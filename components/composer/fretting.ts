import { noteName, type Note, type Track } from "./model";

/** Open-string pitches, highest string first (the order a tab prints them). */
export const STANDARD_GUITAR = [64, 59, 55, 50, 45, 40];
export const STANDARD_BASS = [43, 38, 33, 28];

export const TUNINGS: { label: string; strings: number[] }[] = [
  { label: "Standard", strings: STANDARD_GUITAR },
  { label: "Drop D", strings: [64, 59, 55, 50, 45, 38] },
  { label: "Half step down", strings: [63, 58, 54, 49, 44, 39] },
  { label: "Full step down", strings: [62, 57, 53, 48, 43, 38] },
  { label: "DADGAD", strings: [62, 57, 55, 50, 45, 38] },
  { label: "Open G", strings: [62, 59, 55, 50, 43, 38] },
  { label: "Bass 4-string", strings: STANDARD_BASS },
];

export const tuningOf = (t: Track): number[] => (t.tuning?.length ? t.tuning : t.kind === "bass" ? STANDARD_BASS : STANDARD_GUITAR);
export const capoOf = (t: Track) => Math.max(0, t.capo ?? 0);

/** "E4 B3 G3 D3 A2 E2" in the form alphaTex wants. */
export const tuningText = (strings: number[]) => strings.map((p) => noteName(p)).join(" ");

export interface Pos {
  str: number; // 1 = highest
  fret: number; // counted from the capo
}

/** Is the stored position consistent with the track's current tuning / capo? (editing the tuning invalidates it) */
const valid = (n: Note, tuning: number[], capo: number) =>
  n.str !== undefined && n.fret !== undefined && n.str >= 1 && n.str <= tuning.length && (tuning[n.str - 1] + capo + n.fret - n.pitch) % 12 === 0; // mod 12: a note folded into the roll's range keeps its position

/**
 * String + fret of every note: the stored position when it still matches the tuning (exact for Guitar Pro tabs),
 * otherwise the nearest comfortable one, chosen chord by chord so the hand stays put. Notes that no string can
 * reach (below the lowest string / above the 24th fret) are left out.
 */
export function positionsFor(track: Track, maxFret = 24): Map<number, Pos> {
  const tuning = tuningOf(track);
  const capo = capoOf(track);
  const out = new Map<number, Pos>();
  const groups = new Map<number, Note[]>();
  for (const n of track.notes) {
    if (valid(n, tuning, capo)) out.set(n.id, { str: n.str!, fret: n.fret! });
    else (groups.get(n.tick) ?? groups.set(n.tick, []).get(n.tick)!).push(n);
  }
  let hand = 3;
  for (const tick of [...groups.keys()].sort((a, b) => a - b)) {
    const used = new Set<number>();
    for (const n of groups.get(tick)!.sort((a, b) => b.pitch - a.pitch)) {
      let best: Pos | null = null;
      let bestCost = Infinity;
      for (let s = 1; s <= tuning.length; s++) {
        const fret = n.pitch - tuning[s - 1] - capo;
        if (fret < 0 || fret > maxFret || used.has(s)) continue;
        const cost = Math.abs(fret - hand) + fret * 0.15 + (fret === 0 ? -1.5 : 0);
        if (cost < bestCost) {
          bestCost = cost;
          best = { str: s, fret };
        }
      }
      if (best) {
        used.add(best.str);
        out.set(n.id, best);
        if (best.fret > 0) hand = best.fret;
      }
    }
  }
  return out;
}
