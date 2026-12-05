"use client";

import { useEffect, useRef } from "react";
import { trackColor, type Track } from "./doc";
import type { Editor } from "./editor";

function Volume({ editor, index, track }: { editor: Editor; index: number; track: Track }) {
  return (
    <input
      type="range"
      className="tb-vol"
      min={1}
      max={16}
      value={Math.max(1, track.playbackInfo.volume)}
      aria-label={`Volume of ${track.name}`}
      title="Volume"
      onChange={(e) => editor.setMix(index, { volume: Number(e.target.value) })}
    />
  );
}

const filledBars = (track: Track) =>
  track.staves[0].bars.map((_, i) => track.staves.some((s) => s.bars[i].voices.some((v) => v.beats.some((b) => b.notes.length > 0))));

/** The song at a glance, like Guitar Pro's global view: a row per track with its mixer and one cell per bar. */
export default function TrackPanel({ editor }: { editor: Editor }) {
  const { score, cursor } = editor;
  const box = useRef<HTMLDivElement>(null);
  const [fromBar, toBar] = editor.selectedBars;

  // keep the current bar in view without moving the page
  useEffect(() => {
    const el = box.current;
    const cell = el?.querySelector<HTMLElement>(".tb-cell.current");
    const names = el?.querySelector<HTMLElement>(".tb-trackhead");
    if (!el || !cell || !names) return;
    const left = cell.offsetLeft - names.offsetWidth;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (cell.offsetLeft + cell.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = cell.offsetLeft + cell.offsetWidth - el.clientWidth;
  }, [cursor.bar]);

  return (
    <div className="tb-tracks" ref={box}>
      <div className="tb-trackrow tb-ruler">
        <div className="tb-trackhead">
          <button type="button" onClick={() => editor.open("addTrack")}>
            + Track
          </button>
          <button type="button" className={editor.allTracks ? "on" : ""} aria-pressed={editor.allTracks} onClick={() => editor.set("allTracks", !editor.allTracks)}>
            All on page
          </button>
        </div>
        {score.masterBars.map((mb, i) => (
          <button type="button" key={i} className="tb-barnum" onClick={() => editor.goTo({ bar: i, beat: 0 })} title={mb.section?.text || `Bar ${i + 1}`}>
            {mb.isRepeatStart ? "𝄆" : ""}
            {mb.section ? mb.section.marker || mb.section.text.slice(0, 3) : i + 1}
            {mb.isRepeatEnd ? "𝄇" : ""}
          </button>
        ))}
      </div>
      {score.tracks.map((track, t) => (
        <div className={`tb-trackrow${t === cursor.track ? " current" : ""}`} key={t}>
          <div className="tb-trackhead">
            <i style={{ background: trackColor(track) }} />
            <button type="button" className="tb-trackname" onClick={() => editor.setTrack(t)} aria-current={t === cursor.track}>
              {track.name || `Track ${t + 1}`}
            </button>
            <button type="button" className={track.playbackInfo.isMute ? "on" : ""} aria-label={`Mute ${track.name}`} aria-pressed={track.playbackInfo.isMute} onClick={() => editor.setMix(t, { isMute: !track.playbackInfo.isMute })}>
              M
            </button>
            <button type="button" className={track.playbackInfo.isSolo ? "on" : ""} aria-label={`Solo ${track.name}`} aria-pressed={track.playbackInfo.isSolo} onClick={() => editor.setMix(t, { isSolo: !track.playbackInfo.isSolo })}>
              S
            </button>
            <Volume editor={editor} index={t} track={track} />
            <button
              type="button"
              aria-label={`Settings of ${track.name}`}
              onClick={() => {
                editor.setTrack(t);
                editor.open("track");
              }}
            >
              ⚙
            </button>
          </div>
          {filledBars(track).map((full, i) => (
            <button
              type="button"
              key={i}
              tabIndex={-1}
              className={`tb-cell${full ? " full" : ""}${t === cursor.track && i === cursor.bar ? " current" : ""}${t === cursor.track && i >= fromBar && i <= toBar && editor.anchor ? " selected" : ""}`}
              style={full ? { background: trackColor(track) } : undefined}
              aria-label={`${track.name}, bar ${i + 1}`}
              onClick={(e) => {
                if (t !== cursor.track) editor.setTrack(t);
                editor.goTo({ bar: i, beat: 0 }, e.shiftKey);
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Track switcher for the status line (phones, where the panel is usually closed). */
export function TrackSelect({ editor }: { editor: Editor }) {
  return (
    <select
      aria-label="Track"
      value={editor.cursor.track}
      onChange={(e) => {
        editor.setTrack(Number(e.target.value));
        e.target.blur();
      }}
    >
      {editor.score.tracks.map((t, i) => (
        <option key={i} value={i}>
          {t.name || `Track ${i + 1}`}
        </option>
      ))}
    </select>
  );
}
