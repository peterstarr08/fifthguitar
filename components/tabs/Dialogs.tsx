"use client";

import { useCallback, useState } from "react";
import type { model } from "@coderline/alphatab";
import HelpModal from "@/components/HelpModal";
import NumField from "@/components/composer/NumField";
import { at } from "./alphatab";
import { GROUPS, commands, keyLabel } from "./commands";
import * as d from "./doc";
import type { DialogName, Editor, Notation } from "./editor";

export interface FileActions {
  newFile(): void;
  openFile(): void;
  save(): void;
  exportMidi(): void;
  print(): void;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="tb-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="tb-check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** A row of choices where one is lit. */
function Pick<T extends string | number>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="tb-pick">
      {options.map(([v, label]) => (
        <button type="button" key={v} className={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Actions({ editor, onApply, children }: { editor: Editor; onApply: () => void; children?: React.ReactNode }) {
  return (
    <div className="tb-actions">
      {children}
      <button type="button" onClick={() => editor.open(null)}>
        Cancel
      </button>
      <button type="submit" className="primary" onClick={onApply}>
        OK
      </button>
    </div>
  );
}

const form = (onApply: () => void, children: React.ReactNode) => (
  <form
    className="tb-form"
    onSubmit={(e) => {
      e.preventDefault();
      onApply();
    }}
  >
    {children}
  </form>
);

// ---------------------------------------------------------------- song and tempo

const INFO = [
  ["title", "Title"],
  ["subTitle", "Subtitle"],
  ["artist", "Artist"],
  ["album", "Album"],
  ["music", "Music by"],
  ["words", "Words by"],
  ["tab", "Tab by"],
  ["copyright", "Copyright"],
] as const;

function Song({ editor }: { editor: Editor }) {
  const [info, setInfo] = useState(() => Object.fromEntries(INFO.map(([k]) => [k, editor.score[k]])) as Record<(typeof INFO)[number][0], string>);
  const [tempo, setTempo] = useState(() => d.tempoAt(editor.score, 0));
  const apply = () => {
    editor.edit(
      () => {
        Object.assign(editor.score, info);
        if (tempo !== d.tempoAt(editor.score, 0)) d.setTempo(editor.score, 0, tempo);
      }
    );
    editor.open(null);
  };
  return form(
    apply,
    <>
      {INFO.map(([key, label]) => (
        <Field label={label} key={key}>
          <input type="text" value={info[key]} onChange={(e) => setInfo({ ...info, [key]: e.target.value })} />
        </Field>
      ))}
      <Field label="Tempo (BPM)">
        <NumField value={tempo} min={20} max={400} onCommit={setTempo} label="Tempo" />
      </Field>
      <Actions editor={editor} onApply={() => {}} />
    </>,
  );
}

function Tempo({ editor }: { editor: Editor }) {
  const bar = editor.cursor.bar;
  const [tempo, setTempo] = useState(() => d.tempoAt(editor.score, bar));
  const marked = editor.score.masterBars[bar].tempoAutomations.length > 0;
  const apply = (value: number | null) => {
    editor.edit(() => d.setTempo(editor.score, bar, value));
    editor.open(null);
  };
  return form(
    () => apply(tempo),
    <>
      <p className="note">Applies from bar {bar + 1} until the next tempo mark.</p>
      <Field label="BPM">
        <NumField value={tempo} min={20} max={400} onCommit={setTempo} label="Tempo" />
      </Field>
      <input type="range" min={30} max={260} value={tempo} onChange={(e) => setTempo(Number(e.target.value))} aria-label="Tempo slider" />
      <Actions editor={editor} onApply={() => {}}>
        {marked && bar > 0 && (
          <button type="button" onClick={() => apply(null)}>
            Remove mark
          </button>
        )}
      </Actions>
    </>,
  );
}

// ---------------------------------------------------------------- bar

const KEYS_MAJOR = ["C♭", "G♭", "D♭", "A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E", "B", "F♯", "C♯"];
const KEYS_MINOR = ["A♭", "E♭", "B♭", "F", "C", "G", "D", "A", "E", "B", "F♯", "C♯", "G♯", "D♯", "A♯"];
const DIRECTIONS: [string, string][] = [
  ["TargetSegno", "Segno"],
  ["TargetCoda", "Coda"],
  ["TargetFine", "Fine"],
  ["JumpDaCapo", "D.C."],
  ["JumpDaCapoAlFine", "D.C. al Fine"],
  ["JumpDaCapoAlCoda", "D.C. al Coda"],
  ["JumpDalSegno", "D.S."],
  ["JumpDalSegnoAlFine", "D.S. al Fine"],
  ["JumpDalSegnoAlCoda", "D.S. al Coda"],
  ["JumpDaCoda", "To Coda"],
];

function Bar({ editor }: { editor: Editor }) {
  const m = at().model;
  const index = editor.cursor.bar;
  const mb = editor.masterBar;
  const bar = editor.bar;
  const dir = (name: string) => m.Direction[name as keyof typeof model.Direction] as model.Direction;
  const [v, setV] = useState(() => ({
    num: mb.timeSignatureNumerator,
    den: mb.timeSignatureDenominator,
    common: mb.timeSignatureCommon,
    key: bar.keySignature as number,
    keyType: bar.keySignatureType as number,
    clef: bar.clef as number,
    repeatStart: mb.isRepeatStart,
    repeatCount: mb.repeatCount,
    endings: mb.alternateEndings,
    section: mb.section?.text ?? "",
    marker: mb.section?.marker ?? "",
    feel: mb.tripletFeel as number,
    double: mb.isDoubleBar,
    pickup: mb.isAnacrusis,
    directions: DIRECTIONS.filter(([n]) => mb.directions?.has(dir(n))).map(([n]) => n),
  }));
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const apply = () => {
    editor.edit(
      () => {
        const score = editor.score;
        const target = score.masterBars[index];
        if (v.num !== target.timeSignatureNumerator || v.den !== target.timeSignatureDenominator || v.common !== target.timeSignatureCommon) {
          d.setTimeSignature(score, index, v.num, v.den, v.common);
          target.timeSignatureCommon = v.common && ((v.num === 4 && v.den === 4) || (v.num === 2 && v.den === 2));
        }
        if (v.key !== editor.bar.keySignature || v.keyType !== editor.bar.keySignatureType) d.setKeySignature(score, index, v.key, v.keyType);
        if (v.clef !== editor.bar.clef) d.setClef(editor.staff, index, v.clef);
        target.isRepeatStart = v.repeatStart;
        target.repeatCount = v.repeatCount;
        target.alternateEndings = v.endings;
        if (v.section || v.marker) {
          target.section = new m.Section();
          target.section.text = v.section;
          target.section.marker = v.marker;
        } else target.section = null;
        target.tripletFeel = v.feel;
        target.isDoubleBar = v.double;
        target.isAnacrusis = v.pickup;
        target.directions = v.directions.length ? new Set(v.directions.map(dir)) : null;
      }
    );
    editor.open(null);
  };
  const drums = editor.kind === "drums";
  return form(
    apply,
    <>
      <h3>Time signature</h3>
      <div className="tb-inline">
        <NumField value={v.num} min={1} max={32} onCommit={(num) => set({ num })} label="Beats per bar" />
        <span>/</span>
        <select value={v.den} onChange={(e) => set({ den: Number(e.target.value) })} aria-label="Beat value">
          {[1, 2, 4, 8, 16, 32].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <Check label="Common / cut symbol" value={v.common} onChange={(common) => set({ common })} />
      </div>
      <Pick
        value={`${v.num}/${v.den}`}
        options={["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"].map((s) => [s, s])}
        onChange={(s) => set({ num: Number(s.split("/")[0]), den: Number(s.split("/")[1]) })}
      />
      {!drums && (
        <>
          <h3>Key and clef</h3>
          <div className="tb-inline">
            <select value={v.key} onChange={(e) => set({ key: Number(e.target.value) })} aria-label="Key signature">
              {Array.from({ length: 15 }, (_, i) => i - 7).map((k) => (
                <option key={k} value={k}>
                  {(v.keyType ? KEYS_MINOR : KEYS_MAJOR)[k + 7]} ({k === 0 ? "no ♯ or ♭" : `${Math.abs(k)} ${k > 0 ? "♯" : "♭"}`})
                </option>
              ))}
            </select>
            <select value={v.keyType} onChange={(e) => set({ keyType: Number(e.target.value) })} aria-label="Major or minor">
              <option value={0}>major</option>
              <option value={1}>minor</option>
            </select>
            <select value={v.clef} onChange={(e) => set({ clef: Number(e.target.value) })} aria-label="Clef">
              <option value={m.Clef.G2}>Treble clef</option>
              <option value={m.Clef.F4}>Bass clef</option>
              <option value={m.Clef.C3}>Alto clef</option>
              <option value={m.Clef.C4}>Tenor clef</option>
            </select>
          </div>
        </>
      )}
      <h3>Repeats</h3>
      <div className="tb-inline">
        <Check label="Repeat starts here" value={v.repeatStart} onChange={(repeatStart) => set({ repeatStart })} />
        <Check label="Repeat ends here" value={v.repeatCount > 0} onChange={(on) => set({ repeatCount: on ? 2 : 0 })} />
        {v.repeatCount > 0 && (
          <label className="tb-check">
            play
            <NumField value={v.repeatCount} min={2} max={32} onCommit={(repeatCount) => set({ repeatCount })} label="Times played" />
            times
          </label>
        )}
      </div>
      <div className="tb-pick">
        <span>Endings</span>
        {[0, 1, 2, 3, 4].map((i) => (
          <button type="button" key={i} className={v.endings & (1 << i) ? "on" : ""} aria-pressed={!!(v.endings & (1 << i))} onClick={() => set({ endings: v.endings ^ (1 << i) })}>
            {i + 1}.
          </button>
        ))}
      </div>
      <h3>Section and markings</h3>
      <div className="tb-inline">
        <input type="text" className="tb-short" placeholder="A" value={v.marker} onChange={(e) => set({ marker: e.target.value })} aria-label="Section letter" />
        <input type="text" placeholder="Section name (Intro, Verse…)" value={v.section} onChange={(e) => set({ section: e.target.value })} aria-label="Section name" />
      </div>
      <Field label="Triplet feel">
        <select value={v.feel} onChange={(e) => set({ feel: Number(e.target.value) })}>
          {["None", "Triplet 16th", "Triplet 8th (swing)", "Dotted 16th", "Dotted 8th", "Scottish 16th", "Scottish 8th"].map((label, i) => (
            <option key={i} value={i}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <div className="tb-inline">
        <Check label="Double bar line" value={v.double} onChange={(double) => set({ double })} />
        <Check label="Pickup bar (anacrusis)" value={v.pickup} onChange={(pickup) => set({ pickup })} />
      </div>
      <div className="tb-pick">
        {DIRECTIONS.map(([name, label]) => (
          <button
            type="button"
            key={name}
            className={v.directions.includes(name) ? "on" : ""}
            aria-pressed={v.directions.includes(name)}
            onClick={() => set({ directions: v.directions.includes(name) ? v.directions.filter((x) => x !== name) : [...v.directions, name] })}
          >
            {label}
          </button>
        ))}
      </div>
      <Actions editor={editor} onApply={() => {}} />
    </>,
  );
}

// ---------------------------------------------------------------- tracks

function AddTrack({ editor }: { editor: Editor }) {
  const add = (id: string) => {
    editor.edit(
      () => {
        const index = d.addTrack(editor.score, id);
        editor.place({ track: index, staff: 0, beat: 0, voice: 0, string: editor.score.tracks[index].staves[0].tuning.length || 1 });
      }
    );
    editor.open(null);
  };
  return (
    <>
      {[...new Set(d.INSTRUMENTS.map((i) => i.group))].map((group) => (
        <section key={group}>
          <h3>{group}</h3>
          <div className="tb-grid">
            {d.INSTRUMENTS.filter((i) => i.group === group).map((i) => (
              <button type="button" key={i.id} onClick={() => add(i.id)}>
                {i.label}
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function TrackSettings({ editor }: { editor: Editor }) {
  const index = editor.cursor.track;
  const track = editor.track;
  const staff = track.staves[0];
  const kind = d.staffKind(staff);
  const info = track.playbackInfo;
  const [name, setName] = useState(track.name);
  const [color, setColor] = useState(() => d.trackColor(track).slice(0, 7));
  const [instrument, setInstrument] = useState("");
  const [tuning, setTuning] = useState(() => [...staff.tuning]);
  const [capo, setCapo] = useState(staff.capo);
  const [keepPitch, setKeepPitch] = useState(false);
  const [tab, setTab] = useState(staff.showTablature);
  const [score, setScore] = useState(staff.showStandardNotation);
  const preset = d.TUNINGS.find((t) => t.strings.join() === tuning.join());
  const playsLike = d.INSTRUMENTS.find((i) => !!i.drums === (kind === "drums") && i.program === info.program && !!i.tuning.length === (kind === "strings"));

  const apply = () => {
    let lost = 0;
    const ok = editor.edit(
      () => {
        const s = editor.score;
        const t = s.tracks[index];
        if (instrument) {
          const error = d.setInstrument(s, index, instrument);
          if (error) return error;
        }
        t.name = name;
        t.shortName = name.slice(0, 6);
        t.color = at().model.Color.fromJson(color)!;
        if (kind === "strings") {
          if (tuning.join() !== staff.tuning.join()) lost = d.setTuning(s, index, 0, tuning, keepPitch);
          t.staves[0].capo = capo;
          t.staves[0].showTablature = tab;
          t.staves[0].showStandardNotation = score || !tab;
        }
      }
    );
    editor.open(null);
    if (ok && lost) editor.notify(`${lost} note${lost > 1 ? "s" : ""} didn't fit the new strings and were removed. Undo brings them back.`);
  };

  const act = (fn: () => void, to: number) => {
    editor.edit(
      () => {
        fn();
        editor.place({ track: Math.max(0, Math.min(editor.score.tracks.length - 1, to)), staff: 0, beat: 0 });
      }
    );
    editor.open(null);
  };

  return form(
    apply,
    <>
      <div className="tb-inline">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} aria-label="Track name" />
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Track colour" />
      </div>
      <Field label="Instrument sound">
        <select
          value={instrument || playsLike?.id || ""}
          onChange={(e) => {
            setInstrument(e.target.value);
            const next = d.INSTRUMENTS.find((i) => i.id === e.target.value);
            if (next?.tuning.length && next.tuning.length !== tuning.length) setTuning([...next.tuning]);
          }}
        >
          {!playsLike && <option value="">MIDI program {info.program + 1}</option>}
          {d.INSTRUMENTS.filter((i) => (i.drums ? "drums" : i.tuning.length ? "strings" : "keys") === kind).map((i) => (
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Volume">
        <input type="range" min={1} max={16} value={Math.max(1, info.volume)} onChange={(e) => editor.setMix(index, { volume: Number(e.target.value) })} />
      </Field>
      <Field label="Pan (left to right)">
        <input type="range" min={0} max={16} value={info.balance} onChange={(e) => editor.setMix(index, { balance: Number(e.target.value) })} />
      </Field>
      {kind === "strings" && (
        <>
          <h3>Tuning</h3>
          <select
            value={preset?.label ?? ""}
            aria-label="Tuning preset"
            onChange={(e) => {
              const t = d.TUNINGS.find((x) => x.label === e.target.value);
              if (t) setTuning([...t.strings]);
            }}
          >
            {!preset && <option value="">Custom tuning</option>}
            {d.TUNINGS.map((t) => (
              <option key={t.label}>{t.label}</option>
            ))}
          </select>
          <div className="tb-strings">
            {tuning.map((pitch, i) => (
              <label key={i}>
                <span>{i + 1}</span>
                <select value={pitch} onChange={(e) => setTuning(tuning.map((p, k) => (k === i ? Number(e.target.value) : p)))}>
                  {Array.from({ length: 72 }, (_, k) => k + 16).map((p) => (
                    <option key={p} value={p}>
                      {d.pitchName(p)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="tb-inline">
            <button type="button" disabled={tuning.length >= 10} onClick={() => setTuning([...tuning, tuning[tuning.length - 1] - 5])}>
              + String
            </button>
            <button type="button" disabled={tuning.length <= 3} onClick={() => setTuning(tuning.slice(0, -1))}>
              − String
            </button>
            <label className="tb-check">
              Capo
              <NumField value={capo} min={0} max={12} onCommit={setCapo} label="Capo fret" />
            </label>
          </div>
          <Check label="Move frets so the notes sound the same (otherwise fret numbers stay)" value={keepPitch} onChange={setKeepPitch} />
          <div className="tb-inline">
            <Check label="Tablature" value={tab} onChange={setTab} />
            <Check label="Standard notation" value={score} onChange={setScore} />
          </div>
        </>
      )}
      <h3>Track</h3>
      <div className="tb-pick">
        <button type="button" disabled={index === 0} onClick={() => act(() => d.moveTrack(editor.score, index, index - 1), index - 1)}>
          Move up
        </button>
        <button type="button" disabled={index === editor.score.tracks.length - 1} onClick={() => act(() => d.moveTrack(editor.score, index, index + 1), index + 1)}>
          Move down
        </button>
        <button type="button" onClick={() => act(() => d.duplicateTrack(editor.score, index), index + 1)}>
          Duplicate
        </button>
        <button type="button" disabled={editor.score.tracks.length < 2} onClick={() => act(() => d.removeTrack(editor.score, index), index - 1)}>
          Delete track
        </button>
      </div>
      <Actions editor={editor} onApply={() => {}} />
    </>,
  );
}

// ---------------------------------------------------------------- bends, chords, text

const AMOUNTS: [number, string][] = [
  [1, "¼"],
  [2, "½"],
  [4, "Full"],
  [6, "1½"],
  [8, "2"],
  [10, "2½"],
  [12, "3"],
];

function Curve({ points }: { points: [number, number][] }) {
  return (
    <svg viewBox="-3 -3 66 38" width="66" height="38" aria-hidden="true">
      <path d={points.map(([x, y], i) => `${i ? "L" : "M"}${x} ${16 - y * 14}`).join("")} fill="none" stroke="currentColor" strokeWidth="2.5" />
    </svg>
  );
}

function Shapes({ editor, whammy }: { editor: Editor; whammy?: boolean }) {
  const [amount, setAmount] = useState(4);
  const shapes = whammy ? d.WHAMMY_SHAPES : d.BEND_SHAPES;
  const apply = (id: string | null) => {
    if (whammy) {
      const beats = editor.beats();
      editor.edit(() => beats.forEach((b) => d.setWhammy(b, id, amount)));
    } else {
      const notes = editor.notes();
      editor.edit(() => notes.forEach((n) => d.setBend(n, id, amount)));
    }
    editor.open(null);
  };
  return (
    <>
      <h3>How far (in whole tones)</h3>
      <Pick value={amount} options={AMOUNTS} onChange={setAmount} />
      <h3>Shape</h3>
      <div className="tb-grid tb-shapes">
        {shapes.map((s) => (
          <button type="button" key={s.id} onClick={() => apply(s.id)}>
            <Curve points={s.points} />
            {s.label}
          </button>
        ))}
        <button type="button" onClick={() => apply(null)}>
          Remove
        </button>
      </div>
    </>
  );
}

function Text({ editor }: { editor: Editor }) {
  const [text, setText] = useState(editor.beat?.text ?? "");
  const [lyrics, setLyrics] = useState(editor.beat?.lyrics?.[0] ?? "");
  const apply = () => {
    editor.edit(() => {
      d.ensureVoice(editor.score, editor.cursor);
      const beat = editor.beat!;
      beat.isEmpty = false;
      beat.text = text || null;
      beat.lyrics = lyrics ? [lyrics, ...(beat.lyrics?.slice(1) ?? [])] : null;
    });
    editor.open(null);
  };
  return form(
    apply,
    <>
      <Field label="Text above the beat">
        <input type="text" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Field>
      <Field label="Lyrics under the beat">
        <input type="text" value={lyrics} onChange={(e) => setLyrics(e.target.value)} />
      </Field>
      <Actions editor={editor} onApply={() => {}} />
    </>,
  );
}

function Chord({ editor }: { editor: Editor }) {
  const [name, setName] = useState(editor.beat?.chord?.name ?? "");
  const used = [...(editor.staff.chords?.values() ?? [])].map((c) => c.name);
  const apply = (value: string) => {
    editor.edit(() => {
      d.ensureVoice(editor.score, editor.cursor);
      const beat = editor.beat!;
      beat.isEmpty = false;
      d.setChord(editor.staff, beat, value.trim());
    });
    editor.open(null);
  };
  return form(
    () => apply(name),
    <>
      <p className="note">The diagram is drawn from the notes on this beat, so type the chord shape first.</p>
      <Field label="Chord name">
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Am7" autoFocus />
      </Field>
      {used.length > 0 && <Pick value={name} options={[...new Set(used)].map((n) => [n, n])} onChange={setName} />}
      <Actions editor={editor} onApply={() => {}}>
        {editor.beat?.chordId && (
          <button type="button" onClick={() => apply("")}>
            Remove
          </button>
        )}
      </Actions>
    </>,
  );
}

// ---------------------------------------------------------------- view, menu, help

function View({ editor }: { editor: Editor }) {
  const notations: [Notation, string][] = [
    ["both", "Score + tab"],
    ["tab", "Tab only"],
    ["score", "Score only"],
  ];
  return (
    <div className="tb-form">
      <h3>Notation</h3>
      <Pick value={editor.notation} options={notations} onChange={(v) => editor.set("notation", v)} />
      <h3>Layout</h3>
      <Pick value={editor.horizontal ? 1 : 0} options={[[0, "Page"], [1, "One long line"]]} onChange={(v) => editor.set("horizontal", v === 1)} />
      <h3>Zoom</h3>
      <Pick value={editor.zoom} options={[0.7, 0.85, 1, 1.2, 1.45].map((z) => [z, `${Math.round(z * 100)}%`])} onChange={(v) => editor.set("zoom", v)} />
      <Check label="Show all tracks together" value={editor.allTracks} onChange={(v) => editor.set("allTracks", v)} />
      <h3>Playback</h3>
      <Check label="Metronome" value={editor.metronome} onChange={(v) => editor.set("metronome", v)} />
      <Check label="Count-in" value={editor.countIn} onChange={(v) => editor.set("countIn", v)} />
      <Check label="Loop (the selection, or the whole song)" value={editor.loop} onChange={(v) => editor.set("loop", v)} />
      <Field label={`Speed ${Math.round(editor.speed * 100)}%`}>
        <input type="range" min={25} max={200} step={5} value={Math.round(editor.speed * 100)} onChange={(e) => editor.set("speed", Number(e.target.value) / 100)} />
      </Field>
    </div>
  );
}

function Menu({ editor, files }: { editor: Editor; files: FileActions }) {
  const item = (label: string, run: () => void) => (
    <button
      type="button"
      onClick={() => {
        editor.open(null);
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="tb-menu">
      <h3>File</h3>
      <div className="tb-grid">
        {item("New", files.newFile)}
        {item("Open…", files.openFile)}
        {item("Save as .gp", files.save)}
        {item("Export MIDI", files.exportMidi)}
        {item("Print / PDF", files.print)}
      </div>
      <h3>Song</h3>
      <div className="tb-grid">
        {item("Song info", () => editor.open("song"))}
        {item("Add track", () => editor.open("addTrack"))}
        {item("Track settings", () => editor.open("track"))}
        {item("Bar settings", () => editor.open("bar"))}
        {item("Tempo", () => editor.open("tempo"))}
        {item("View and playback", () => editor.open("view"))}
        {item("Shortcuts", () => editor.open("help"))}
      </div>
      <p className="note">Opens Guitar Pro 3 to 8 and MusicXML files. Saves Guitar Pro 7 / 8 (.gp).</p>
    </div>
  );
}

function Help() {
  const rows: [string, string][] = [
    ["0 – 9", "Fret number (type two digits quickly for 10 and up)"],
    ["← →", "Previous / next beat (→ at the end adds a beat or bar)"],
    ["↑ ↓", "String"],
    ["Ctrl + ← →", "Previous / next bar"],
    ["Home / End", "First / last bar"],
    ["Shift + ← →", "Select"],
    ["Space", "Play / pause from the cursor"],
    ["Ctrl + S / O", "Save / open"],
    ["Esc", "Clear the selection"],
  ];
  const table = (caption: string, list: [string, string][]) => (
    <table key={caption}>
      <caption>{caption}</caption>
      <tbody>
        {list.map(([key, what]) => (
          <tr key={key + what}>
            <th>
              <kbd>{key}</kbd>
            </th>
            <td>{what}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      <p className="note">Tap a string on the tab to put the cursor there, then type or use the keypad. Tap Select, then another beat, for a range.</p>
      {table("Writing", rows)}
      {GROUPS.map((g) => {
        const list = commands().filter((c) => c.group === g.id && c.keys);
        return list.length ? table(g.label, list.map((c) => [c.keys!.map(keyLabel).join(" or "), c.title])) : null;
      })}
    </>
  );
}

const TITLES: Record<DialogName, string> = {
  song: "Song info",
  bar: "Bar settings",
  track: "Track settings",
  addTrack: "Add a track",
  bend: "Bend",
  whammy: "Whammy bar",
  text: "Text and lyrics",
  chord: "Chord",
  tempo: "Tempo",
  help: "How to write",
  menu: "Menu",
  view: "View and playback",
};

export default function Dialogs({ editor, files }: { editor: Editor; files: FileActions }) {
  // a stable function: HelpModal takes focus again whenever it changes, which would pull it out of the inputs
  const close = useCallback(() => editor.open(null), [editor]);
  const name = editor.dialog;
  if (!name) return null;
  const title = name === "bar" ? `Bar ${editor.cursor.bar + 1}` : TITLES[name];
  return (
    <HelpModal open onClose={close} title={title}>
      {name === "song" && <Song editor={editor} />}
      {name === "bar" && <Bar editor={editor} />}
      {name === "track" && <TrackSettings editor={editor} />}
      {name === "addTrack" && <AddTrack editor={editor} />}
      {name === "bend" && <Shapes editor={editor} />}
      {name === "whammy" && <Shapes editor={editor} whammy />}
      {name === "text" && <Text editor={editor} />}
      {name === "chord" && <Chord editor={editor} />}
      {name === "tempo" && <Tempo editor={editor} />}
      {name === "view" && <View editor={editor} />}
      {name === "menu" && <Menu editor={editor} files={files} />}
      {name === "help" && <Help />}
    </HelpModal>
  );
}
