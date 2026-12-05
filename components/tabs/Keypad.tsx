"use client";

import { useState } from "react";
import { GROUPS, command, commands, type Command, type GroupId } from "./commands";
import { DRUM_PADS, drumMidi, pitchName } from "./doc";
import type { Editor } from "./editor";

/** One command as a button. Keeps focus off itself so the keyboard keeps driving the score. */
export function Cmd({ editor, cmd, label, className = "" }: { editor: Editor; cmd: Command | string; label?: string; className?: string }) {
  const c = typeof cmd === "string" ? command(cmd) : cmd;
  const on = c.on?.(editor) ?? false;
  return (
    <button
      type="button"
      className={`tb-cmd${c.music ? " tb-music" : ""}${on ? " on" : ""} ${className}`}
      title={c.title}
      aria-label={c.title}
      aria-pressed={c.on ? on : undefined}
      disabled={c.disabled?.(editor)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => c.run(editor)}
    >
      {label ?? c.face}
    </button>
  );
}

export function CommandGroup({ editor, group }: { editor: Editor; group: GroupId }) {
  return (
    <>
      {commands()
        .filter((c) => c.group === group)
        .map((c) => (
          <Cmd key={c.id} editor={editor} cmd={c} />
        ))}
    </>
  );
}

function Key({ onPress, children, label, className = "" }: { onPress: () => void; children: React.ReactNode; label: string; className?: string }) {
  return (
    <button type="button" className={`tb-key ${className}`} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={onPress}>
      {children}
    </button>
  );
}

/** Arrows, delete and rest: shared by all three note pads. */
function Moves({ editor }: { editor: Editor }) {
  return (
    <div className="tb-moves">
      <Key label="Delete" onPress={() => editor.remove()}>
        ⌫
      </Key>
      {editor.kind === "strings" ? (
        <Key label="String up" onPress={editor.up}>
          ▲
        </Key>
      ) : (
        <Cmd editor={editor} cmd="insertbeat" className="tb-key" />
      )}
      <Cmd editor={editor} cmd="rest" className="tb-key" />
      {editor.kind === "strings" ? (
        <Key label="String down" onPress={editor.down}>
          ▼
        </Key>
      ) : (
        <Cmd editor={editor} cmd="tie" className="tb-key" />
      )}
      <Key label="Previous beat" onPress={() => editor.left()}>
        ◀
      </Key>
      <Key label="Next beat" className="tb-next" onPress={() => editor.right()}>
        ▶
      </Key>
    </div>
  );
}

function Frets({ editor }: { editor: Editor }) {
  const [tens, setTens] = useState(0);
  const press = (digit: number) => {
    if (tens) editor.enterFret(tens * 10 + digit);
    else editor.typeDigit(digit);
    setTens(0);
  };
  return (
    <div className="tb-notepad">
      <div className="tb-digits">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <Key key={n} label={`Fret ${tens ? tens * 10 + n : n}`} className="tb-digit" onPress={() => press(n)}>
            {tens ? tens * 10 + n : n}
          </Key>
        ))}
        <Key label="Add ten to the next fret number" className={tens ? "on" : ""} onPress={() => setTens((t) => (t + 1) % 3)}>
          {tens === 2 ? "+20" : "+10"}
        </Key>
        <Key label={`Fret ${tens * 10}`} className="tb-digit" onPress={() => press(0)}>
          {tens * 10}
        </Key>
        <Cmd editor={editor} cmd="tie" className="tb-key" />
      </div>
      <Moves editor={editor} />
    </div>
  );
}

const WHITE = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
const BLACK: Record<number, number> = { 0: 1, 2: 3, 5: 6, 7: 8, 9: 10, 12: 13, 14: 15 };

function Piano({ editor }: { editor: Editor }) {
  const [octave, setOctave] = useState(4);
  const base = (octave + 1) * 12;
  const held = new Set(editor.beat?.notes.map((n) => n.octave * 12 + n.tone));
  const key = (midi: number, black: boolean) => (
    <button
      type="button"
      key={midi}
      className={`tb-pkey${black ? " black" : ""}${held.has(midi) ? " on" : ""}`}
      aria-label={pitchName(midi)}
      aria-pressed={held.has(midi)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => editor.enterPitch(midi)}
    >
      {!black && midi % 12 === 0 ? pitchName(midi) : ""}
    </button>
  );
  return (
    <div className="tb-notepad tb-notepad-piano">
      <div className="tb-pianowrap">
        <div className="tb-octave">
          <Key label="Octave down" onPress={() => setOctave((o) => Math.max(1, o - 1))}>
            Oct −
          </Key>
          <span>
            Octave {octave}. Tap keys to build a chord, then ▶
          </span>
          <Key label="Octave up" onPress={() => setOctave((o) => Math.min(6, o + 1))}>
            Oct +
          </Key>
        </div>
        <div className="tb-piano">
          {WHITE.map((w) => (
            <div className="tb-pslot" key={w}>
              {key(base + w, false)}
              {BLACK[w] !== undefined && key(base + BLACK[w], true)}
            </div>
          ))}
        </div>
      </div>
      <Moves editor={editor} />
    </div>
  );
}

function Drums({ editor }: { editor: Editor }) {
  const hit = new Set(editor.beat?.notes.map((n) => drumMidi(n, editor.track)));
  return (
    <div className="tb-notepad">
      <div className="tb-pads">
        {DRUM_PADS.map((p) => (
          <Key key={p.midi} label={p.label} className={hit.has(p.midi) ? "on" : ""} onPress={() => editor.enterPitch(p.midi)}>
            {p.label}
          </Key>
        ))}
      </div>
      <Moves editor={editor} />
    </div>
  );
}

const TABS: { id: string; label: string; groups: GroupId[] }[] = [
  { id: "notes", label: "Notes", groups: [] },
  { id: "effects", label: "Effects", groups: ["note", "slide", "harmonic"] },
  { id: "beat", label: "Beat", groups: ["beat"] },
  { id: "bar", label: "Bar", groups: ["bar", "duration"] },
  { id: "edit", label: "Edit", groups: ["edit", "app"] },
];

/** The on-screen keyboard: note values on top, then the pad for this kind of instrument or one group of effects. */
export default function Keypad({ editor, onHide }: { editor: Editor; onHide: () => void }) {
  const [tab, setTab] = useState("notes");
  const current = TABS.find((t) => t.id === tab)!;
  return (
    <div className="tb-keypad">
      <div className="tb-durations">
        {["dur1", "dur2", "dur4", "dur8", "dur16", "dur32", "dot", "triplet"].map((id) => (
          <Cmd key={id} editor={editor} cmd={id} />
        ))}
      </div>
      <div className="tb-tabs" role="tablist">
        {TABS.map((t) => (
          <button type="button" role="tab" key={t.id} aria-selected={t.id === tab} className={t.id === tab ? "on" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
        <Cmd editor={editor} cmd="select" />
        <button type="button" onClick={onHide} aria-label="Hide the keypad" title="Hide the keypad">
          ▾
        </button>
      </div>
      <div className="tb-keybody">
        {tab === "notes" ? (
          editor.kind === "strings" ? (
            <Frets editor={editor} />
          ) : editor.kind === "drums" ? (
            <Drums editor={editor} />
          ) : (
            <Piano editor={editor} />
          )
        ) : (
          current.groups.map((g) => (
            <section key={g}>
              <h3>{GROUPS.find((x) => x.id === g)!.label}</h3>
              <div className="tb-grid">
                <CommandGroup editor={editor} group={g} />
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
