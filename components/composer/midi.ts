import { GM_PROGRAM } from "./musicxml";
import { PPQ, playedNotes, type Project, type Track } from "./model";

/*
 * Standard MIDI File (format 1) export, so a sketch can move into a DAW. One conductor track (tempo,
 * time signature, name) plus one track per instrument; drums go on channel 10 with GM drum numbers, which
 * is exactly how the Composer already stores them. Glide flags and audio tracks are not exported.
 */

const SYNTH_PROGRAM: Record<string, number> = {
  "Dark Pad": 89, "Lush Pad": 89, "Electric Piano": 5, Organ: 17, "Glass Keys": 12, "Warm Keys": 5, "Trap Bell": 10, Supersaw: 82,
};

/** Every channel except 10 (index 9), which is reserved for drums. */
const MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

/** GM program number (0-127) for a track's preset. */
const programOf = (t: Track) => ((GM_PROGRAM[t.preset] ?? SYNTH_PROGRAM[t.preset] ?? (t.kind === "bass" ? 34 : 81)) - 1) & 127;

/** Variable-length quantity. */
function vlq(n: number): number[] {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const text = (s: string) => Array.from(new TextEncoder().encode(s));
const chunk = (id: string, body: number[]) => [...text(id), ...u32(body.length), ...body];

interface Ev {
  tick: number;
  order: number; // note-offs sort before note-ons at the same tick
  bytes: number[];
}

function trackBytes(events: Ev[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let at = 0;
  for (const e of events) {
    body.push(...vlq(Math.max(0, e.tick - at)), ...e.bytes);
    at = Math.max(at, e.tick);
  }
  body.push(0, 0xff, 0x2f, 0); // end of track
  return chunk("MTrk", body);
}

export function exportMidi(p: Project): Uint8Array {
  const parts = p.tracks.filter((t) => t.kind !== "none" || t.notes.length);
  const metaName = (s: string): number[] => [0xff, 0x03, ...vlq(text(s).length), ...text(s)];

  const conductor: Ev[] = [
    { tick: 0, order: 0, bytes: metaName(p.name || "Composition") },
    { tick: 0, order: 1, bytes: [0xff, 0x58, 0x04, p.beatsPerBar & 255, Math.log2(p.beatUnit), 24, 8] },
    { tick: 0, order: 2, bytes: [0xff, 0x51, 0x03, ...u32(Math.round(60_000_000 / p.tempo)).slice(1)] },
  ];

  const tracks = [trackBytes(conductor)];
  let k = 0;
  for (const t of parts) {
    const channel = t.kind === "drums" ? 9 : MELODIC_CHANNELS[k++ % MELODIC_CHANNELS.length];
    const ev: Ev[] = [{ tick: 0, order: 0, bytes: metaName(t.name) }];
    if (t.kind !== "drums") ev.push({ tick: 0, order: 1, bytes: [0xc0 | channel, programOf(t)] });
    for (const n of playedNotes(t)) {
      const pitch = Math.max(0, Math.min(127, n.pitch));
      const vel = Math.max(1, Math.min(127, n.vel));
      ev.push({ tick: n.tick, order: 3, bytes: [0x90 | channel, pitch, vel] });
      ev.push({ tick: n.tick + Math.max(1, n.dur), order: 2, bytes: [0x80 | channel, pitch, 0] });
    }
    tracks.push(trackBytes(ev));
  }

  return Uint8Array.from([...chunk("MThd", [...u16(1), ...u16(tracks.length), ...u16(PPQ)]), ...tracks.flat()]);
}
