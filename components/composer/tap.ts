/** Tap tempo: returns a function to call on each tap; it yields a BPM once there are two or more recent taps. */
export function makeTap() {
  let taps: number[] = [];
  return (): number | null => {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now);
    taps = taps.slice(-8);
    if (taps.length < 2) return null;
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    return Math.round((60000 / avg) * 10) / 10;
  };
}
