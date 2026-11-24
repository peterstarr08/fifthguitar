"use client";

import type { RefObject } from "react";
import type { Engine } from "./engine";
import { FADE_SHAPES, PPQ, barTicks, srcLen, type FadeShape } from "./model";
import NumField from "./NumField";
import type { Store } from "./store";

const round = (v: number, d = 100) => Math.round(v * d) / d;

/**
 * Item properties (Reaper-style) for the MIDI items of the active track: name, position, length, whether the content loops and
 * whether the length follows the notes, plus gain and fades (which scale the velocity of the item's notes). Items never overlap;
 * a shorter item keeps its notes (silent until it is stretched again), a longer one repeats them.
 */
export default function ItemPanel({ store, engineRef }: { store: Store; engineRef: RefObject<Engine | null> }) {
  const t = store.track;
  const bar = barTicks(store.project);
  const sel = (t.items ?? []).filter((i) => store.itemSel.has(i.id));
  const ids = new Set(sel.map((i) => i.id));
  const i0 = sel[0];
  const owned = i0 ? store.notesOf(t, i0).length : 0;
  const one = sel.length === 1;
  return (
    <div className="cp-song">
      <section>
        <h4>Items</h4>
        <div className="cp-row">
          <button onClick={() => store.splitItems(engineRef.current?.tick() ?? 0)} title="Split the selected items (or every item under the playhead) at the playhead (S, with the arrangement focused)">Split</button>
          <button disabled={!sel.length} onClick={() => store.duplicateItems(ids)} title="Copy after itself (Ctrl+D). Ctrl-drag copies to where you drop it.">Duplicate</button>
          <button disabled={sel.length < 2} onClick={() => store.mergeItems(ids)} title="Merge the selected items into one (repeats and gain / fades are baked into the notes first). Shift-click items in the arrangement to select several.">Merge</button>
          <button disabled={!sel.length} onClick={() => store.deleteItems(ids)} title="Delete the items and their notes (Delete)">Delete</button>
          <button onClick={() => store.addItem(t, engineRef.current?.tick() ?? 0)} title="New empty one-bar item at the playhead">New</button>
        </div>
        <span className="cp-hint">
          Ctrl-drag on empty lane space draws an item. Drag an item to move it (up or down onto another track), drag its right edge to resize: shorter parks the
          notes (a … marks the item), longer repeats them (hold Ctrl to extend with empty room instead). Double-click opens it in the piano roll, where only its notes show.
        </span>
      </section>
      <section>
        <h4>{sel.length > 1 ? `${sel.length} items selected` : "Item properties"}</h4>
        {i0 ? (
          <>
            <div className="cp-row">
              <label className="cp-field"><span>Name</span>
                <input type="text" value={i0.name ?? ""} placeholder="(no name)" aria-label="Item name" onChange={(e) => store.patchItems(ids, { name: e.target.value || undefined })} />
              </label>
              {one && (
                <>
                  <label className="cp-field"><span>Start (bar)</span>
                    <NumField label="Item start bar" className="w72" value={round(i0.tick / bar + 1)} min={1} max={999} step={0.25} onCommit={(v) => { if (!store.setItemGeometry(t, i0.id, { tick: Math.round((v - 1) * bar) })) store.toast("Another item is in the way there.", 2000); }} />
                  </label>
                  <label className="cp-field"><span>Length (beats)</span>
                    <NumField label="Item length in beats" className="w72" value={round(i0.len / PPQ)} min={0.25} max={4096} step={0.25} onCommit={(v) => store.setItemGeometry(t, i0.id, { len: Math.round(v * PPQ) })} />
                  </label>
                </>
              )}
            </div>
            <div className="cp-row">
              <label className="cp-check" title="When the item is longer than its content, repeat the content from the start (Reaper's Loop source)">
                <input type="checkbox" checked={i0.loop !== false} onChange={(e) => store.patchItems(ids, { loop: e.target.checked })} /> Loop source
              </label>
              <label className="cp-check" title="Auto length: the item grows and shrinks to fit its notes, in whole bars. Resizing it by hand turns this off.">
                <input type="checkbox" checked={!!i0.fit} onChange={(e) => store.patchItems(ids, { fit: e.target.checked })} /> Auto length
              </label>
              <button onClick={() => store.trimToContent(ids)} title="Set the length to what the notes need (whole bars)">Trim to notes</button>
              <button onClick={() => store.bakeLoops(ids)} disabled={!sel.some((i) => i.loop !== false && i.len > srcLen(i))} title="Turn the repeats into real notes you can edit">Bake repeats</button>
              <button onClick={() => store.openRoll?.()} title="Open the piano roll showing only this item's notes (Shift+E)">Piano roll</button>
            </div>
            {one && (
              <span className="cp-hint">
                Content: {round(srcLen(i0) / PPQ)} beats, {owned} note{owned === 1 ? "" : "s"}.
                {i0.hid?.length ? ` ${i0.hid.length} note${i0.hid.length === 1 ? " is" : "s are"} hidden past the end (stretch the item to get them back).` : i0.len > srcLen(i0) && i0.loop !== false ? " The content repeats to fill the item." : ""}
              </span>
            )}
            <div className="cp-row">
              <label className="cp-field"><span>Gain dB</span>
                <NumField label="Item gain dB" className="w72" value={round(20 * Math.log10(i0.gain), 10)} min={-40} max={12} step={0.5} onCommit={(v) => store.patchItems(ids, { gain: Math.pow(10, v / 20) })} />
              </label>
              <label className="cp-field"><span>Fade in beats</span>
                <NumField label="Fade in beats" className="w72" value={round(i0.fadeIn / PPQ)} min={0} max={64} step={0.25} onCommit={(v) => store.patchItems(ids, { fadeIn: Math.min(i0.len - i0.fadeOut, Math.round(v * PPQ)) })} />
              </label>
              <label className="cp-field"><span>Fade out beats</span>
                <NumField label="Fade out beats" className="w72" value={round(i0.fadeOut / PPQ)} min={0} max={64} step={0.25} onCommit={(v) => store.patchItems(ids, { fadeOut: Math.min(i0.len - i0.fadeIn, Math.round(v * PPQ)) })} />
              </label>
              <label className="cp-field"><span>Curve</span>
                <select value={i0.shape ?? "lin"} aria-label="Fade curve" onChange={(e) => { store.patchItems(ids, { shape: e.target.value as FadeShape }); e.target.blur(); }}>
                  {FADE_SHAPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>
            </div>
            <span className="cp-hint">Gain and fades scale the velocity of the item&apos;s notes; nothing rings past the item&apos;s end.</span>
          </>
        ) : (
          <span className="cp-hint">No item selected: click one in the arrangement.</span>
        )}
      </section>
    </div>
  );
}
