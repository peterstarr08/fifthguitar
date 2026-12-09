/** Time selection helpers shared by the arrangement and the piano roll (the selection is `store.loopRange`, in ticks). */
export type TickRange = { from: number; to: number };

/**
 * Where a ruler drag anchors: pressing within `grabPx` of an edge of the existing selection grabs that edge (the other
 * edge stays put), anywhere else starts a new selection at the pressed tick.
 */
export function rangeAnchor(range: TickRange | null, tick: number, ppt: number, grabPx = 8): number {
  if (!range) return tick;
  const slack = grabPx / ppt;
  if (Math.abs(tick - range.from) <= slack) return range.to;
  if (Math.abs(tick - range.to) <= slack) return range.from;
  return tick;
}
