"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import HelpModal from "@/components/HelpModal";
import "./fretboard.css";

// String 1 = high e (drawn at the top, matching standard tab notation) ... string 6 = low E.
const STRINGS = [1, 2, 3, 4, 5, 6] as const;
const STRING_LABEL: Record<number, string> = { 1: "e", 2: "B", 3: "G", 4: "D", 5: "A", 6: "E" };
const OPEN_PITCH_CLASS: Record<number, number> = { 1: 4, 2: 11, 3: 7, 4: 2, 5: 9, 6: 4 };
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const SINGLE_MARKER_FRETS = new Set([3, 5, 7, 9, 15, 17, 19, 21]);
const DOUBLE_MARKER_FRETS = new Set([12, 24]);

// Keep in sync with the .fb-cell width in fretboard.css — marker positions
// are computed from this constant.
const CELL_W = 44;
const MIN_BOARD_FRETS = 15;

type StringMode = "any" | "force";
type Flash = "correct" | "wrong" | "reveal";

function noteAt(stringNum: number, fret: number) {
  return NOTE_NAMES[(OPEN_PITCH_CLASS[stringNum] + fret) % 12];
}
function range(a: number, b: number) {
  const lo = Math.min(a, b),
    hi = Math.max(a, b);
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}
function randInt(a: number, b: number) {
  const lo = Math.min(a, b),
    hi = Math.max(a, b);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}
function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

export default function Fretboard() {
  const [stringMode, setStringMode] = useState<StringMode>("any");
  const [stringMin, setStringMin] = useState(1);
  const [stringMax, setStringMax] = useState(6);
  const [forceString, setForceString] = useState(6);
  const [fretMin, setFretMin] = useState(0);
  const [fretMax, setFretMax] = useState(12);
  const [round, setRound] = useState(0);
  const [score, setScore] = useState({ correct: 0, attempts: 0 });
  const [flashes, setFlashes] = useState<Record<string, Flash>>({});
  const [helpOpen, setHelpOpen] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const flashTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const allowedStrings = useMemo(
    () => (stringMode === "force" ? [forceString] : range(stringMin, stringMax)),
    [stringMode, forceString, stringMin, stringMax]
  );

  const boardMaxFret = Math.max(MIN_BOARD_FRETS, fretMax);
  const frets = useMemo(() => range(0, boardMaxFret), [boardMaxFret]);

  // Derived, not effect-driven: recomputes whenever the practice constraints
  // change (so the target stays reachable) or `round` is bumped to ask for a
  // fresh one under the same constraints.
  //
  // Round 0 is deterministic (first allowed string, lowest allowed fret)
  // instead of random: this component is server-rendered once for the
  // initial HTML and then hydrated on the client, and Math.random() would
  // pick a different note each time, causing a hydration mismatch. Every
  // later round is client-only (triggered by a tap or a settings change
  // after mount), so real randomness is safe from there on.
  const target = useMemo(
    () => {
      if (round === 0) return noteAt(allowedStrings[0], fretMin);
      const fret = randInt(fretMin, fretMax);
      const string = allowedStrings[randInt(0, allowedStrings.length - 1)];
      return noteAt(string, fret);
    },
    [round, allowedStrings, fretMin, fretMax]
  );
  const nextTarget = useCallback(() => setRound((r) => r + 1), []);

  // Bring the active fret range into view (not the answer — just the window
  // the user is meant to be searching in) when it changes.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ left: Math.max(0, fretMin * CELL_W - CELL_W), behavior: "smooth" });
  }, [fretMin]);

  useEffect(() => {
    const timers = flashTimers.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
    };
  }, []);

  function flashCell(key: string, type: Flash, ms: number) {
    clearTimeout(flashTimers.current[key]);
    setFlashes((f) => ({ ...f, [key]: type }));
    flashTimers.current[key] = setTimeout(() => {
      setFlashes((f) => {
        const next = { ...f };
        delete next[key];
        return next;
      });
    }, ms);
  }

  function isActive(stringNum: number, fret: number) {
    return fret >= fretMin && fret <= fretMax && allowedStrings.includes(stringNum);
  }

  function onCellTap(stringNum: number, fret: number) {
    const key = `${stringNum}-${fret}`;
    if (noteAt(stringNum, fret) === target) {
      flashCell(key, "correct", 500);
      setScore((s) => ({ correct: s.correct + 1, attempts: s.attempts + 1 }));
      advanceTimer.current = setTimeout(nextTarget, 350);
    } else {
      flashCell(key, "wrong", 400);
      setScore((s) => ({ correct: s.correct, attempts: s.attempts + 1 }));
    }
  }

  function showAnswer() {
    for (const s of allowedStrings) {
      for (let f = fretMin; f <= fretMax; f++) {
        if (noteAt(s, f) === target) flashCell(`${s}-${f}`, "reveal", 1100);
      }
    }
    advanceTimer.current = setTimeout(nextTarget, 1100);
  }

  function resetScore() {
    setScore({ correct: 0, attempts: 0 });
  }

  function onFretMinChange(v: number) {
    setFretMin(clamp(v, 0, 24));
  }
  function onFretMaxChange(v: number) {
    setFretMax(clamp(v, 0, 24));
  }

  return (
    <div className="feature-page">
      <header className="feature-header">
        <Link href="/" className="back-link">
          ← Fifth Guitar
        </Link>
        <button
          type="button"
          className="help-btn"
          onClick={() => setHelpOpen(true)}
          aria-label="Help for the fretboard trainer"
        >
          ?
        </button>
      </header>

      <h1>Fretboard Trainer</h1>

      <div className="fb-prompt">
        <div className="fb-target">
          <span className="fb-target-label">Find</span>
          <span className="fb-target-note">{target ?? "–"}</span>
        </div>
        <div className="fb-score">
          <span className="num">
            {score.correct} / {score.attempts}
          </span>
          <span className="lbl">correct</span>
        </div>
      </div>

      <div className="fb-scroll" ref={scrollRef}>
        <div className="fb-board">
          <div className="fb-fretnums">
            <div className="fb-corner" />
            {frets.map((f) => (
              <div key={f} className="fb-fretnum">
                {f}
              </div>
            ))}
          </div>

          <div className="fb-markers" aria-hidden="true">
            {frets.map((f) =>
              SINGLE_MARKER_FRETS.has(f) ? (
                <span key={f} className="fb-marker" style={{ left: (f + 0.5) * CELL_W }} />
              ) : DOUBLE_MARKER_FRETS.has(f) ? (
                <span key={f} className="fb-marker-pair" style={{ left: (f + 0.5) * CELL_W }}>
                  <span className="dot" />
                  <span className="dot" />
                </span>
              ) : null
            )}
          </div>

          {STRINGS.map((s) => (
            <div key={s} className={`fb-row string-${s}`}>
              <div className="fb-string-label">{STRING_LABEL[s]}</div>
              {frets.map((f) => {
                const key = `${s}-${f}`;
                const active = isActive(s, f);
                const flash = flashes[key];
                return (
                  <button
                    key={f}
                    type="button"
                    className={`fb-cell${f === 0 ? " open" : ""}${flash ? " " + flash : ""}`}
                    disabled={!active}
                    onClick={() => onCellTap(s, f)}
                    aria-label={`String ${STRING_LABEL[s]}, fret ${f}`}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="rows">
        <div className="row">
          <span className="name">Strings</span>
          <button className={stringMode === "any" ? "on" : ""} onClick={() => setStringMode("any")}>
            Any string
          </button>
          <button className={stringMode === "force" ? "on" : ""} onClick={() => setStringMode("force")}>
            Force string
          </button>
          <span className="sep"></span>
          {stringMode === "any" ? (
            <>
              <span className="lbl">From</span>
              <select
                className="numIn"
                value={stringMin}
                onChange={(e) => setStringMin(parseInt(e.target.value, 10))}
              >
                {STRINGS.map((s) => (
                  <option key={s} value={s}>
                    {STRING_LABEL[s]}
                  </option>
                ))}
              </select>
              <span className="lbl">To</span>
              <select
                className="numIn"
                value={stringMax}
                onChange={(e) => setStringMax(parseInt(e.target.value, 10))}
              >
                {STRINGS.map((s) => (
                  <option key={s} value={s}>
                    {STRING_LABEL[s]}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <span className="lbl">String</span>
              <select
                className="numIn"
                value={forceString}
                onChange={(e) => setForceString(parseInt(e.target.value, 10))}
              >
                {STRINGS.map((s) => (
                  <option key={s} value={s}>
                    {STRING_LABEL[s]}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <div className="row">
          <span className="name">Frets</span>
          <span className="lbl">Min</span>
          <input
            className="numIn"
            type="number"
            min={0}
            max={24}
            step={1}
            value={fretMin}
            onChange={(e) => onFretMinChange(parseInt(e.target.value, 10) || 0)}
          />
          <span className="lbl">Max</span>
          <input
            className="numIn"
            type="number"
            min={0}
            max={24}
            step={1}
            value={fretMax}
            onChange={(e) => onFretMaxChange(parseInt(e.target.value, 10) || 0)}
          />
        </div>

        <div className="row">
          <span className="name">Round</span>
          <button onClick={showAnswer}>Show answer</button>
          <button onClick={resetScore}>Reset score</button>
        </div>
      </div>

      <p className="hint">
        Tap the fret where <strong>{target ?? "the note"}</strong> lives. Scroll the neck sideways to reach frets
        that don&apos;t fit on screen. Tap <kbd>?</kbd> above for details.
      </p>

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} title="Fretboard Trainer help">
        <table>
          <caption>How it works</caption>
          <tbody>
            <tr>
              <th>Find</th>
              <td>Shows the note you need to locate on the fretboard.</td>
            </tr>
            <tr>
              <th>Tap a fret</th>
              <td>Marks it. Green means correct (a new note is picked); red means wrong, try again.</td>
            </tr>
            <tr>
              <th>Any string</th>
              <td>The note can be found on any string inside the From/To range — there may be more than one
                correct spot.</td>
            </tr>
            <tr>
              <th>Force string</th>
              <td>Restricts practice to a single string, useful for memorizing one string at a time.</td>
            </tr>
            <tr>
              <th>Fret range</th>
              <td>Only frets between Min and Max are active (tappable); the rest of the neck is shown for context
                but disabled.</td>
            </tr>
            <tr>
              <th>Show answer</th>
              <td>Reveals every matching fret briefly, then moves on. Doesn&apos;t count as a wrong attempt.</td>
            </tr>
          </tbody>
        </table>
        <table>
          <caption>Mobile</caption>
          <tbody>
            <tr>
              <th>Swipe the neck</th>
              <td>Scroll horizontally to reach frets off-screen; it snaps gently to each fret.</td>
            </tr>
            <tr>
              <th>String labels</th>
              <td>Stay pinned to the left edge while you scroll, so you always know which string is which.</td>
            </tr>
          </tbody>
        </table>
      </HelpModal>
    </div>
  );
}
