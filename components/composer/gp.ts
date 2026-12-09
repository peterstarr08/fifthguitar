import { COLORS, PITCH_MAX, PITCH_MIN, PPQ, RIG_V, barTicks, newId, type Note, type Project, type Track, type TrackKind } from "./model";
import { toDrumRow } from "./musicxml";

/*
 * Guitar Pro import (.gp .gpx .gp3 .gp4 .gp5 .gp7) through the open-source alphaTab reader, loaded only when
 * a tab is opened (it is large). Each tab track / staff becomes a Composer track; the guitar's string and
 * fret already resolved to a sounding pitch by alphaTab are what we keep. alphaTab counts 960 ticks per
 * quarter note; the Composer uses 480.
 */

export const GP_RE = /\.(gp|gpx|gp3|gp4|gp5|gp7)$/i;
const TPQ = 960;
const half = (t: number) => Math.round((t * PPQ) / TPQ);

/** General MIDI program (0-127) -> guitar preset. */
const GUITAR_PRESET: Record<number, string> = {
  24: "Nylon", 25: "Steel", 26: "Jazz Clean", 27: "Jazz Clean", 28: "Clean Electric", 29: "Muted", 30: "Overdrive", 31: "Distortion",
};
const BASS_PRESET: Record<number, string> = { 32: "Finger", 33: "Finger", 34: "Pick", 35: "Finger", 36: "Slap", 37: "Slap", 38: "Synth Bass", 39: "Synth Bass" };

function presetFor(kind: TrackKind, program: number): string {
  if (kind === "drums") return "Trap Kit";
  if (kind === "bass") return BASS_PRESET[program] ?? "Finger";
  if (kind === "guitar") return GUITAR_PRESET[program] ?? "Clean Electric";
  if (program >= 4 && program <= 5) return "Electric Piano";
  if (program >= 16 && program <= 23) return "Organ";
  if (program >= 88 && program <= 95) return "Lush Pad";
  if (program >= 80 && program <= 87) return "Pop Lead";
  if (program >= 0 && program <= 7) return "Warm Keys";
  return "Trap Pluck";
}

function kindFor(isPercussion: boolean, program: number, tuning: number[] | null): TrackKind {
  if (isPercussion) return "drums";
  if (program >= 32 && program <= 39) return "bass";
  if (tuning && tuning.length >= 3 && tuning.length <= 5 && Math.min(...tuning) < 38) return "bass";
  if (tuning && tuning.length >= 4) return "guitar";
  if (program >= 24 && program <= 31) return "guitar";
  if (program >= 0 && program <= 23) return "synth";
  if (program >= 80 && program <= 103) return "synth";
  return "guitar";
}

export interface TabImport {
  project: Project;
  warnings: string[];
  tabTempo: number;
}

/** Parse a Guitar Pro file into a Project (does not touch the store). */
export async function parseGuitarPro(bytes: ArrayBuffer, fileName: string): Promise<TabImport> {
  const at = await import("@coderline/alphatab");
  let score;
  try {
    score = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), new at.Settings());
  } catch {
    throw new Error("Couldn't read that Guitar Pro file.");
  }
  const mbs = score.masterBars;
  if (!mbs.length) throw new Error("That Guitar Pro file has no bars.");
  const warnings: string[] = [];

  // tempo + meter (the Composer has one of each per project)
  const tempo = Math.max(30, Math.min(300, Math.round(score.tempo || 120)));
  const tempoChanges = mbs.reduce((n, mb) => n + (mb.tempoAutomations ?? []).filter((a) => a.value > 0 && Math.abs(a.value - (score.tempo || 120)) > 0.5).length, 0);
  if (tempoChanges) warnings.push(`${tempoChanges} tempo change${tempoChanges > 1 ? "s" : ""} in the tab aren't kept (using ${tempo} BPM)`);

  let num = mbs[0].timeSignatureNumerator;
  let den = mbs[0].timeSignatureDenominator;
  if (den === 2) [num, den] = [num * 2, 4];
  const beatUnit: 4 | 8 = den >= 8 ? 8 : 4;
  if (den > 8) num = Math.max(1, Math.round((num * 8) / den));
  const beatsPerBar = Math.max(1, Math.min(16, num));
  if (mbs.some((mb) => mb.timeSignatureNumerator !== mbs[0].timeSignatureNumerator || mb.timeSignatureDenominator !== mbs[0].timeSignatureDenominator))
    warnings.push(`the tab changes time signature; bar lines follow ${beatsPerBar}/${beatUnit} (notes keep their timing)`);
  if (mbs.some((mb) => mb.isRepeatEnd)) warnings.push("repeats aren't expanded; the tab plays as written once");

  const tracks: Track[] = [];
  let folded = 0;

  score.tracks.forEach((track) => {
    const arts = track.percussionArticulations ?? [];
    const program = track.playbackInfo?.program ?? -1;
    track.staves.forEach((staff, si) => {
      const notes: Note[] = [];
      const recOf = new Map<unknown, Note>(); // alphaTab note -> our note (ties extend it)
      staff.bars.forEach((bar, bi) => {
        const mb = mbs[bi];
        if (!mb) return;
        bar.voices.forEach((voice) =>
          voice.beats.forEach((beat) => {
            if (beat.isRest || !beat.notes.length) return;
            const t0 = mb.start + beat.playbackStart;
            const end = half(t0 + beat.playbackDuration);
            for (const n of beat.notes) {
              if (n.isTieDestination && n.tieOrigin && recOf.has(n.tieOrigin)) {
                const rec = recOf.get(n.tieOrigin)!;
                rec.dur = Math.max(rec.dur, end - rec.tick);
                recOf.set(n, rec);
                continue;
              }
              let pitch: number;
              let folds = 0;
              if (staff.isPercussion) {
                const art = arts[n.percussionArticulation];
                pitch = toDrumRow(art ? art.outputMidiNumber : n.percussionArticulation);
              } else {
                pitch = n.realValue;
                if (!(pitch >= 0 && pitch <= 127)) continue;
                while (pitch < PITCH_MIN) {
                  pitch += 12;
                  folds++;
                  folded++;
                }
                while (pitch > PITCH_MAX) {
                  pitch -= 12;
                  folds++;
                  folded++;
                }
              }
              const note: Note = {
                id: newId(),
                tick: half(t0),
                dur: Math.max(15, end - half(t0)),
                pitch,
                vel: Math.max(1, Math.min(127, 15 + (n.dynamics ?? 5) * 16)),
              };
              if (!staff.isPercussion) {
                // the exact tab position (alphaTab numbers strings from the lowest, a tab from the highest)
                if (!folds && staff.tuning?.length && n.string >= 1 && n.string <= staff.tuning.length) {
                  note.str = staff.tuning.length - n.string + 1;
                  note.fret = n.fret;
                }
                if (n.isDead) note.dead = true;
                if (beat.graceType === 1) note.grace = "on";
                else if (beat.graceType === 2) note.grace = "before";
              }
              // slide into the next note on the string = our glide flag
              if (!staff.isPercussion && (n.slideOutType === 1 || n.slideOutType === 2)) note.glide = true;
              if (!staff.isPercussion) {
                // bend points: offset 0..60 along the note, value in half-semitones
                const pts = n.bendPoints;
                if (pts && pts.length > 1 && pts.some((b) => b.value)) {
                  note.bend = pts.map((b) => ({ t: Math.round((b.offset / 60) * 100) / 100, semis: b.value / 2 }));
                }
                if (n.vibrato || beat.vibrato) note.vib = true;
                if (n.isPalmMute) note.pm = true;
                if (n.isHammerPullDestination || n.isSlurDestination) note.leg = true; // no pick: softer start (Attack > Legato)
              }
              notes.push(note);
              recOf.set(n, note);
            }
          }),
        );
      });
      if (!notes.length) return;
      notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
      const tuning = staff.tuning?.length ? staff.tuning : null;
      const kind = kindFor(staff.isPercussion, program, tuning);
      const base = (track.name || "").trim() || `Track ${track.index + 1}`;
      tracks.push({
        id: newId(),
        name: track.staves.length > 1 ? `${base} – Staff ${si + 1}` : base,
        kind,
        preset: presetFor(kind, program),
        color: COLORS[tracks.length % COLORS.length],
        vol: kind === "bass" ? -4 : kind === "drums" ? -5 : -6,
        pan: 0,
        mute: false,
        solo: false,
        notes,
        // the tab's own tuning (any string count) and capo, whatever instrument the track became
        ...(!staff.isPercussion && tuning ? { tuning: [...tuning], capo: staff.capo > 0 ? staff.capo : undefined } : {}),
      });
    });
  });
  if (!tracks.length) throw new Error("No notes found in that Guitar Pro file.");
  if (folded) warnings.push(`${folded} note${folded > 1 ? "s" : ""} outside the roll's range moved by an octave`);

  const project: Project = {
    name: (score.title || "").trim() || fileName.replace(/\.[^.]+$/, ""),
    key: 0,
    scale: "Chromatic",
    tempo,
    beatsPerBar,
    beatUnit,
    bars: 1,
    tracks,
    rigV: RIG_V,
  };
  const lastMb = mbs[mbs.length - 1];
  const endTick = Math.max(half(lastMb.start + lastMb.calculateDuration()), ...tracks.flatMap((t) => t.notes.map((n) => n.tick + n.dur)));
  project.bars = Math.max(1, Math.min(256, Math.ceil(endTick / barTicks(project))));
  return { project, warnings, tabTempo: tempo };
}
