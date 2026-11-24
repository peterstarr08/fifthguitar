import type { Track } from "./model";

/** Small helpers over the "a track is a container" model: an instrument is optional, clips and MIDI can share a track. */
export const hasInstrument = (t: Track) => t.kind !== "none";
export const isDrums = (t: Track) => t.kind === "drums";
export const hasClips = (t: Track) => !!t.clips?.length;
/** The icon name for a track: its instrument's, or the waveform when it has none. */
export const kindIcon = (t: Track) => (t.kind === "none" ? "audio" : t.kind);
