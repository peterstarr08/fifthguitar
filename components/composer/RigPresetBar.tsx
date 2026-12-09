"use client";

import { useRef, useState } from "react";
import { FACTORY_RIGS, deleteUserRigPreset, exportUserRigPresets, importUserRigPresets, saveUserRigPreset, userRigPresets, type RigPreset } from "./rigpresets";
import type { FxDevice, Track } from "./model";

const eqKey = (b: Track["eq"]) => JSON.stringify((b ?? []).map((x) => [x.type, x.freq, x.gain, x.q, x.slope, x.on]));
const devKey = (d: { type: string; on: boolean; p: Record<string, number> }[]) => JSON.stringify(d.map((x) => [x.type, x.on, x.type === "eq" ? {} : x.p]));

/** Preset menu for the track's WHOLE chain (every device in order + the EQ bands): factory + yours (saved in this browser), save / delete, export / import. */
export default function RigPresetBar({ track, chain, onLoad, onNotice }: { track: Track; chain: FxDevice[]; onLoad: (p: RigPreset) => void; onNotice: (msg: string) => void }) {
  const [rev, setRev] = useState(0);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const file = useRef<HTMLInputElement>(null);
  void rev;
  const mine = userRigPresets();
  const all = [...FACTORY_RIGS, ...mine];
  const sameAs = (x: RigPreset) => devKey(x.devices) === devKey(chain) && eqKey(x.eq) === eqKey(track.eq);
  const current = mine.find(sameAs) ?? FACTORY_RIGS.find(sameAs);
  const groups = [...new Set(FACTORY_RIGS.map((x) => x.group))];

  const run = (fn: () => void) => {
    try {
      fn();
      setRev((n) => n + 1);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : "Something went wrong.");
    }
  };
  const save = () =>
    run(() => {
      const p = saveUserRigPreset(name, chain, track.eq);
      setNaming(false);
      setName("");
      onNotice(`Saved chain preset “${p.name}”`);
    });

  return (
    <div className="cp-fx-presets cp-rig-presets">
      <span className="cp-rig-presets-label">Chain preset</span>
      <select
        value={current?.id ?? ""}
        aria-label="Whole-chain preset"
        onChange={(e) => {
          const pr = all.find((x) => x.id === e.target.value);
          if (pr) onLoad(pr);
          e.target.blur();
        }}
      >
        <option value="" disabled>{current ? "" : "Load a chain… (current is edited)"}</option>
        {groups.map((g) => (
          <optgroup key={g} label={g}>
            {FACTORY_RIGS.filter((x) => x.group === g).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </optgroup>
        ))}
        {mine.length > 0 && (
          <optgroup label="My chains">
            {mine.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </optgroup>
        )}
      </select>
      {naming ? (
        <span className="cp-fx-save">
          <input
            type="text"
            value={name}
            autoFocus
            maxLength={40}
            placeholder="Chain name"
            aria-label="Chain preset name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") save();
              else if (e.key === "Escape") setNaming(false);
            }}
          />
          <button className="cp-mini" onClick={save} disabled={!name.trim()}>Save</button>
          <button className="cp-mini" onClick={() => setNaming(false)}>Cancel</button>
        </span>
      ) : (
        <>
          <button className="cp-mini" onClick={() => { setName(current?.user ? current.name : ""); setNaming(true); }} title="Save the whole chain (all devices, their settings and the EQ) as a named preset in this browser">Save chain as…</button>
          {current?.user && <button className="cp-mini" onClick={() => run(() => deleteUserRigPreset(current.id))} title="Delete this chain preset from this browser">Delete</button>}
          <button
            className="cp-mini"
            title="Download all your chain presets as a file"
            onClick={() =>
              run(() => {
                const a = document.createElement("a");
                a.href = URL.createObjectURL(new Blob([exportUserRigPresets()], { type: "application/json" }));
                a.download = "fifthguitar-chains.json";
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 2000);
              })
            }
          >
            Export
          </button>
          <button className="cp-mini" onClick={() => file.current?.click()} title="Add chain presets from a file">Import</button>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const text = await f.text();
              run(() => {
                const r = importUserRigPresets(text);
                onNotice(`Imported ${r.added} new, ${r.replaced} replaced`);
              });
            }}
          />
        </>
      )}
    </div>
  );
}
