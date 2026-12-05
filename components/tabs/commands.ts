import type { model } from "@coderline/alphatab";
import { at } from "./alphatab";
import type { Editor } from "./editor";

/*
 * Every editing action once: its button face, shortcut, lit state and what it does. The desktop palette, the
 * phone keypad, the keyboard handler and the help table are all built from this list.
 */

export interface Command {
  id: string;
  group: GroupId;
  title: string;
  /** Short button text, or a music-font character when `music` is set. */
  face: string;
  music?: boolean;
  /** "ctrl+shift+z" style; letters are lower case. The first one is shown in help. */
  keys?: string[];
  run(e: Editor): void;
  on?(e: Editor): boolean;
  disabled?(e: Editor): boolean;
}

export type GroupId = "edit" | "duration" | "note" | "slide" | "harmonic" | "beat" | "bar" | "app";

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: "duration", label: "Note value" },
  { id: "note", label: "Note effects" },
  { id: "slide", label: "Slides" },
  { id: "harmonic", label: "Harmonics" },
  { id: "beat", label: "Beat" },
  { id: "bar", label: "Bars" },
  { id: "edit", label: "Edit" },
  { id: "app", label: "Song and tracks" },
];

const m = () => at().model;

const all = <T>(list: T[], f: (x: T) => boolean) => list.length > 0 && list.every(f);
const noteIs = (e: Editor, f: (n: model.Note) => boolean) => all(e.notes(), f);
const beatIs = (e: Editor, f: (b: model.Beat) => boolean) => all(e.beats(), f);

function noteToggle(
  id: string,
  group: GroupId,
  face: string,
  title: string,
  has: (n: model.Note) => boolean,
  set: (n: model.Note, on: boolean) => void,
  keys?: string[],
  needs?: string,
): Command {
  return { id, group, face, title, keys, on: (e) => noteIs(e, has), run: (e) => e.toggleNotes(has, set, needs) };
}

function beatToggle(
  id: string,
  face: string,
  title: string,
  has: (b: model.Beat) => boolean,
  set: (b: model.Beat, on: boolean) => void,
  keys?: string[],
  group: GroupId = "beat",
): Command {
  return { id, group, face, title, keys, on: (e) => beatIs(e, has), run: (e) => e.toggleBeats(has, set) };
}

const DURATIONS: [number, string, string, string][] = [
  [1, "", "Whole note", "alt+1"],
  [2, "", "Half note", "alt+2"],
  [4, "", "Quarter note", "alt+3"],
  [8, "", "Eighth note", "alt+4"],
  [16, "", "16th note", "alt+5"],
  [32, "", "32nd note", "alt+6"],
  [64, "", "64th note", "alt+7"],
];

const DYNAMICS: [string, string][] = [
  ["PPP", "ppp"],
  ["PP", "pp"],
  ["P", "p"],
  ["MP", "mp"],
  ["MF", "mf"],
  ["F", "f"],
  ["FF", "ff"],
  ["FFF", "fff"],
];

function harmonic(id: string, face: string, title: string, type: () => model.HarmonicType, value: (n: model.Note) => number, keys?: string[]): Command {
  return noteToggle(
    id,
    "harmonic",
    face,
    title,
    (n) => n.harmonicType === type(),
    (n, on) => {
      n.harmonicType = on ? type() : m().HarmonicType.None;
      n.harmonicValue = on ? value(n) : 0;
    },
    keys,
  );
}

function slideOut(id: string, face: string, title: string, type: () => model.SlideOutType, keys?: string[], needs?: string): Command {
  return noteToggle(id, "slide", face, title, (n) => n.slideOutType === type(), (n, on) => (n.slideOutType = on ? type() : m().SlideOutType.None), keys, needs);
}
function slideIn(id: string, face: string, title: string, type: () => model.SlideInType): Command {
  return noteToggle(id, "slide", face, title, (n) => n.slideInType === type(), (n, on) => (n.slideInType = on ? type() : m().SlideInType.None));
}

/** A Guitar Pro file keeps fermatas on the bar, by position, so that every track shows them. */
function setFermata(beat: model.Beat, on: boolean) {
  const bar = beat.voice.bar;
  const masterBar = bar.staff.track.score.masterBars[bar.index];
  masterBar.fermata?.delete(beat.playbackStart);
  beat.fermata = null;
  if (!on) {
    // the same moment on the other tracks was filled in from the bar, so clear it there too
    for (const track of bar.staff.track.score.tracks)
      for (const staff of track.staves)
        for (const voice of staff.bars[bar.index].voices) for (const b of voice.beats) if (b.playbackStart === beat.playbackStart) b.fermata = null;
    return;
  }
  const fermata = new (m().Fermata)();
  fermata.type = m().FermataType.Medium;
  masterBar.addFermata(beat.playbackStart, fermata);
  beat.fermata = fermata;
}

let list: Command[] | null = null;

export function commands(): Command[] {
  if (list) return list;
  const next = "needs another note after it on the same string.";
  list = [
    ...DURATIONS.map(
      ([value, glyph, title, key]): Command => ({
        id: `dur${value}`,
        group: "duration",
        face: glyph,
        music: true,
        title,
        keys: [key],
        on: (e) => e.currentDuration === value,
        run: (e) => e.setDuration(value as model.Duration),
      }),
    ),
    { id: "shorter", group: "duration", face: "÷2", title: "Half as long", keys: ["+", "="], run: (e) => e.stepDuration(1) },
    { id: "longer", group: "duration", face: "×2", title: "Twice as long", keys: ["-"], run: (e) => e.stepDuration(-1) },
    { id: "dot", group: "duration", face: "•", title: "Dotted", keys: ["."], on: (e) => e.currentDots === 1, run: (e) => e.toggleDot(1) },
    { id: "dot2", group: "duration", face: "••", title: "Double dotted", on: (e) => e.currentDots === 2, run: (e) => e.toggleDot(2) },
    { id: "triplet", group: "duration", face: "3", title: "Triplet", keys: ["/"], on: (e) => e.currentTriplet, run: (e) => e.toggleTriplet() },
    ...[5, 6, 7].map(
      (n): Command => ({
        id: `tuplet${n}`,
        group: "duration",
        face: `${n}:`,
        title: `Tuplet of ${n}`,
        on: (e) => e.beat?.tupletNumerator === n,
        run: (e) => e.setTuplet(e.beat?.tupletNumerator === n ? -1 : n),
      }),
    ),
    { id: "rest", group: "duration", face: "Rest", title: "Rest", keys: ["r"], on: (e) => !!e.beat && !e.beat.notes.length && !e.beat.isEmpty, run: (e) => e.rest() },

    {
      id: "tie",
      group: "note",
      face: "Tie",
      title: "Tie to the previous note",
      keys: ["l"],
      on: (e) => noteIs(e, (n) => n.isTieDestination),
      run: (e) => e.tie(),
    },
    noteToggle("hammer", "note", "H/P", "Hammer-on / pull-off", (n) => n.isHammerPullOrigin, (n, on) => (n.isHammerPullOrigin = on), ["h"], `A hammer-on ${next}`),
    {
      id: "bend",
      group: "note",
      face: "Bend",
      title: "Bend",
      keys: ["b"],
      on: (e) => noteIs(e, (n) => n.hasBend),
      run: (e) => (e.notes().length ? e.open("bend") : e.notify("Put the cursor on a note first.")),
    },
    noteToggle("vibrato", "note", "Vib", "Vibrato", (n) => n.vibrato === m().VibratoType.Slight, (n, on) => (n.vibrato = on ? m().VibratoType.Slight : m().VibratoType.None), ["v"]),
    noteToggle("widevib", "note", "Wide vib", "Wide vibrato", (n) => n.vibrato === m().VibratoType.Wide, (n, on) => (n.vibrato = on ? m().VibratoType.Wide : m().VibratoType.None), ["shift+v"]),
    noteToggle("pm", "note", "P.M.", "Palm mute", (n) => n.isPalmMute, (n, on) => (n.isPalmMute = on), ["p"]),
    noteToggle("letring", "note", "Let ring", "Let ring", (n) => n.isLetRing, (n, on) => (n.isLetRing = on), ["i"]),
    noteToggle("dead", "note", "✕ Dead", "Dead (muted) note", (n) => n.isDead, (n, on) => (n.isDead = on), ["x"]),
    noteToggle("ghost", "note", "( ) Ghost", "Ghost note", (n) => n.isGhost, (n, on) => (n.isGhost = on), ["o"]),
    noteToggle("staccato", "note", "Stacc", "Staccato", (n) => n.isStaccato, (n, on) => (n.isStaccato = on), ["shift+s"]),
    noteToggle("accent", "note", "> Accent", "Accent", (n) => n.accentuated === m().AccentuationType.Normal, (n, on) => (n.accentuated = on ? m().AccentuationType.Normal : m().AccentuationType.None), ["a"]),
    noteToggle("heavy", "note", "^ Heavy", "Heavy accent", (n) => n.accentuated === m().AccentuationType.Heavy, (n, on) => (n.accentuated = on ? m().AccentuationType.Heavy : m().AccentuationType.None), ["shift+a"]),
    noteToggle("lefttap", "note", "L.H. tap", "Left-hand tap", (n) => n.isLeftHandTapped, (n, on) => (n.isLeftHandTapped = on)),
    noteToggle(
      "trill",
      "note",
      "Trill",
      "Trill (two frets up)",
      (n) => n.isTrill,
      (n, on) => {
        n.trillValue = on && n.isStringed ? n.stringTuning + n.fret + 2 : -1;
        n.trillSpeed = m().Duration.Sixteenth;
      },
    ),
    { id: "fretup", group: "note", face: "Fret +1", title: "Up a semitone", keys: ["shift+arrowup"], run: (e) => e.transpose(1) },
    { id: "fretdown", group: "note", face: "Fret −1", title: "Down a semitone", keys: ["shift+arrowdown"], run: (e) => e.transpose(-1) },
    { id: "stringup", group: "note", face: "String ↑", title: "Same pitch, higher string", keys: ["alt+arrowup"], run: (e) => e.moveString(1) },
    { id: "stringdown", group: "note", face: "String ↓", title: "Same pitch, lower string", keys: ["alt+arrowdown"], run: (e) => e.moveString(-1) },

    slideOut("slidelegato", "Legato slide", "Legato slide to the next note", () => m().SlideOutType.Legato, ["s"], `A slide ${next}`),
    slideOut("slideshift", "Shift slide", "Shift slide to the next note", () => m().SlideOutType.Shift, ["alt+s"], `A slide ${next}`),
    slideIn("slidebelow", "In ↗", "Slide in from below", () => m().SlideInType.IntoFromBelow),
    slideIn("slideabove", "In ↘", "Slide in from above", () => m().SlideInType.IntoFromAbove),
    slideOut("slideoutup", "Out ↗", "Slide out upwards", () => m().SlideOutType.OutUp),
    slideOut("slideoutdown", "Out ↘", "Slide out downwards", () => m().SlideOutType.OutDown),
    slideOut("pickdown", "Pick ↘", "Pick slide down", () => m().SlideOutType.PickSlideDown),
    slideOut("pickup", "Pick ↗", "Pick slide up", () => m().SlideOutType.PickSlideUp),

    harmonic("natural", "N.H.", "Natural harmonic", () => m().HarmonicType.Natural, (n) => n.fret, ["y"]),
    harmonic("artificial", "A.H.", "Artificial harmonic", () => m().HarmonicType.Artificial, () => 12),
    harmonic("pinch", "P.H.", "Pinch harmonic", () => m().HarmonicType.Pinch, () => 12),
    harmonic("tapharm", "T.H.", "Tapped harmonic", () => m().HarmonicType.Tap, () => 12),
    harmonic("semi", "S.H.", "Semi harmonic", () => m().HarmonicType.Semi, () => 12),

    {
      id: "grace",
      group: "beat",
      face: "Grace",
      title: "Grace note (before the beat)",
      keys: ["g"],
      on: (e) => beatIs(e, (b) => b.graceType === m().GraceType.BeforeBeat),
      run: (e) => e.toggleBeats((b) => b.graceType === m().GraceType.BeforeBeat, (b, on) => (b.graceType = on ? m().GraceType.BeforeBeat : m().GraceType.None)),
    },
    beatToggle("graceon", "Grace on", "Grace note (on the beat)", (b) => b.graceType === m().GraceType.OnBeat, (b, on) => (b.graceType = on ? m().GraceType.OnBeat : m().GraceType.None), ["shift+g"]),
    beatToggle("tap", "Tap", "Tapping", (b) => b.tap, (b, on) => (b.tap = on)),
    beatToggle("slap", "Slap", "Slap", (b) => b.slap, (b, on) => (b.slap = on)),
    beatToggle("pop", "Pop", "Pop", (b) => b.pop, (b, on) => (b.pop = on)),
    beatToggle("down", "⊓ Down", "Down stroke", (b) => b.pickStroke === m().PickStroke.Down, (b, on) => (b.pickStroke = on ? m().PickStroke.Down : m().PickStroke.None), ["d"]),
    beatToggle("upstroke", "V Up", "Up stroke", (b) => b.pickStroke === m().PickStroke.Up, (b, on) => (b.pickStroke = on ? m().PickStroke.Up : m().PickStroke.None), ["u"]),
    beatToggle("brushdown", "Strum ↓", "Strum down", (b) => b.brushType === m().BrushType.BrushDown, (b, on) => {
      b.brushType = on ? m().BrushType.BrushDown : m().BrushType.None;
      b.brushDuration = on ? 60 : 0;
    }),
    beatToggle("brushup", "Strum ↑", "Strum up", (b) => b.brushType === m().BrushType.BrushUp, (b, on) => {
      b.brushType = on ? m().BrushType.BrushUp : m().BrushType.None;
      b.brushDuration = on ? 60 : 0;
    }),
    beatToggle("arpeggio", "Arpeggio", "Arpeggio", (b) => b.brushType === m().BrushType.ArpeggioDown, (b, on) => {
      b.brushType = on ? m().BrushType.ArpeggioDown : m().BrushType.None;
      b.brushDuration = on ? 480 : 0;
    }),
    beatToggle("tremolo", "Trem pick", "Tremolo picking", (b) => b.isTremolo, (b, on) => {
      if (on) {
        const effect = new (m().TremoloPickingEffect)();
        effect.marks = 3;
        b.tremoloPicking = effect;
      } else b.tremoloPicking = undefined;
    }),
    {
      id: "whammy",
      group: "beat",
      face: "Whammy",
      title: "Whammy bar",
      on: (e) => beatIs(e, (b) => b.hasWhammyBar),
      run: (e) => e.open("whammy"),
    },
    beatToggle("fadein", "Fade in", "Fade in", (b) => b.fade === m().FadeType.FadeIn, (b, on) => (b.fade = on ? m().FadeType.FadeIn : m().FadeType.None)),
    beatToggle("fadeout", "Fade out", "Fade out", (b) => b.fade === m().FadeType.FadeOut, (b, on) => (b.fade = on ? m().FadeType.FadeOut : m().FadeType.None)),
    beatToggle("swell", "Swell", "Volume swell", (b) => b.fade === m().FadeType.VolumeSwell, (b, on) => (b.fade = on ? m().FadeType.VolumeSwell : m().FadeType.None)),
    beatToggle("wahopen", "Wah ○", "Wah open", (b) => b.wahPedal === m().WahPedal.Open, (b, on) => (b.wahPedal = on ? m().WahPedal.Open : m().WahPedal.None)),
    beatToggle("wahclosed", "Wah +", "Wah closed", (b) => b.wahPedal === m().WahPedal.Closed, (b, on) => (b.wahPedal = on ? m().WahPedal.Closed : m().WahPedal.None)),
    beatToggle("fermata", "Fermata", "Fermata", (b) => !!b.fermata, setFermata),
    beatToggle("cresc", "Cresc <", "Crescendo", (b) => b.crescendo === m().CrescendoType.Crescendo, (b, on) => (b.crescendo = on ? m().CrescendoType.Crescendo : m().CrescendoType.None)),
    beatToggle("decresc", "Dim >", "Diminuendo", (b) => b.crescendo === m().CrescendoType.Decrescendo, (b, on) => (b.crescendo = on ? m().CrescendoType.Decrescendo : m().CrescendoType.None)),
    ...DYNAMICS.map(
      ([key, face]): Command => ({
        id: `dyn${key}`,
        group: "beat",
        face,
        title: `Dynamic ${face}`,
        on: (e) => e.beat?.dynamics === m().DynamicValue[key as keyof typeof model.DynamicValue],
        run: (e) => {
          const value = m().DynamicValue[key as keyof typeof model.DynamicValue] as model.DynamicValue;
          const beats = e.beats();
          e.edit(() => {
            for (const b of beats) {
              b.dynamics = value;
              for (const n of b.notes) n.dynamics = value;
            }
          });
        },
      }),
    ),
    { id: "chord", group: "beat", face: "Chord", title: "Chord name and diagram", keys: ["shift+c"], on: (e) => !!e.beat?.chordId, run: (e) => e.open("chord") },
    { id: "text", group: "beat", face: "Text", title: "Text and lyrics", keys: ["t"], on: (e) => !!(e.beat?.text || e.beat?.lyrics), run: (e) => e.open("text") },

    { id: "barprops", group: "bar", face: "Bar settings", title: "Time signature, key, repeats, section", keys: ["shift+b"], run: (e) => e.open("bar") },
    { id: "tempo", group: "bar", face: "Tempo", title: "Tempo from this bar", run: (e) => e.open("tempo") },
    { id: "repeatopen", group: "bar", face: "𝄆 Start", title: "Repeat starts here", keys: ["["], on: (e) => e.masterBar.isRepeatStart, run: (e) => e.edit(() => void (e.masterBar.isRepeatStart = !e.masterBar.isRepeatStart)) },
    { id: "repeatclose", group: "bar", face: "End 𝄇", title: "Repeat ends here", keys: ["]"], on: (e) => e.masterBar.isRepeatEnd, run: (e) => e.edit(() => void (e.masterBar.repeatCount = e.masterBar.isRepeatEnd ? 0 : 2)) },
    { id: "insertbar", group: "bar", face: "+ Bar before", title: "Insert a bar before", keys: ["ctrl+insert"], run: (e) => e.insertBar(false) },
    { id: "addbar", group: "bar", face: "+ Bar after", title: "Insert a bar after", keys: ["ctrl+enter"], run: (e) => e.insertBar(true) },
    { id: "dupbar", group: "bar", face: "Duplicate bar", title: "Duplicate this bar (all tracks)", run: (e) => e.duplicateBar() },
    { id: "delbar", group: "bar", face: "Delete bar", title: "Delete the bar or selected bars (all tracks)", keys: ["ctrl+delete"], run: (e) => e.deleteBar() },
    { id: "selbar", group: "bar", face: "Select bar", title: "Select the whole bar", run: (e) => e.selectBar() },

    { id: "undo", group: "edit", face: "↶ Undo", title: "Undo", keys: ["ctrl+z"], disabled: (e) => !e.canUndo, run: (e) => e.undo() },
    { id: "redo", group: "edit", face: "↷ Redo", title: "Redo", keys: ["ctrl+y", "ctrl+shift+z"], disabled: (e) => !e.canRedo, run: (e) => e.redo() },
    { id: "select", group: "edit", face: "Select", title: "Select a range: then tap or use the arrows", on: (e) => e.selecting, run: (e) => (e.selecting ? e.clearSelection() : e.set("selecting", true)) },
    { id: "selectall", group: "edit", face: "Select all", title: "Select the whole track", keys: ["ctrl+a"], run: (e) => e.selectAll() },
    { id: "copy", group: "edit", face: "Copy", title: "Copy", keys: ["ctrl+c"], run: (e) => e.copy() },
    { id: "cut", group: "edit", face: "Cut", title: "Cut", keys: ["ctrl+x"], run: (e) => e.cut() },
    { id: "paste", group: "edit", face: "Paste", title: "Paste", keys: ["ctrl+v"], disabled: (e) => !e.canPaste, run: (e) => e.paste() },
    { id: "insertbeat", group: "edit", face: "+ Beat", title: "Insert a beat before", keys: ["insert", "enter"], run: (e) => e.insertBeat() },
    { id: "delbeat", group: "edit", face: "− Beat", title: "Delete the beat", keys: ["shift+delete"], run: (e) => e.deleteBeat() },
    { id: "delete", group: "edit", face: "⌫ Delete", title: "Delete the note (or the selection)", keys: ["delete", "backspace"], run: (e) => e.remove() },
    { id: "voice", group: "edit", face: "Voice", title: "Switch between voices 1 to 4", keys: ["ctrl+m"], on: (e) => e.cursor.voice > 0, run: (e) => e.setVoice((e.cursor.voice + 1) % 4) },

    { id: "song", group: "app", face: "Song info", title: "Title, artist and tempo", keys: ["f5"], run: (e) => e.open("song") },
    { id: "trackprops", group: "app", face: "Track settings", title: "Instrument, tuning, capo, colour", keys: ["f6"], run: (e) => e.open("track") },
    { id: "addtrack", group: "app", face: "+ Track", title: "Add a track", keys: ["ctrl+shift+insert"], run: (e) => e.open("addTrack") },
    { id: "view", group: "app", face: "View", title: "Notation, layout and zoom", run: (e) => e.open("view") },
    { id: "help", group: "app", face: "Shortcuts", title: "Help", keys: ["?"], run: (e) => e.open("help") },
  ];
  return list;
}

export const command = (id: string) => commands().find((c) => c.id === id)!;

/** The shortcut string for a key press, in the form used by `Command.keys`. */
export function keyName(ev: KeyboardEvent): string {
  let key = ev.key.toLowerCase();
  if (key === " ") key = "space";
  // digits keep their name with Shift / Ctrl held
  if (/^Digit\d$/.test(ev.code) && (ev.ctrlKey || ev.metaKey || ev.altKey)) key = ev.code.slice(5);
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key); // "+", "?" already include Shift
  return `${ev.ctrlKey || ev.metaKey ? "ctrl+" : ""}${ev.altKey ? "alt+" : ""}${ev.shiftKey && !symbol ? "shift+" : ""}${key}`;
}

export const keyLabel = (k: string) =>
  k
    .split("+")
    .map((p) => (p === "" ? "+" : p.replace("arrow", "").replace(/^./, (ch) => ch.toUpperCase())))
    .join("+")
    .replace(/^\+\+?$/, "+");
