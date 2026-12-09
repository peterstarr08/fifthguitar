"use client";

import { useRef, useState } from "react";
import { FX_DEFS } from "./fxchain";
import { deleteUserPreset, exportUserPresets, factoryPresets, importUserPresets, matches, saveUserPreset, userPresets } from "./fxpresets";
import type { FxDevice } from "./model";

/** Preset menu for one effect device: factory + your own (saved in this browser), save / delete, export / import as a file. */
export default function FxPresetBar({ device, onLoad, onNotice }: { device: FxDevice; onLoad: (p: Record<string, number>) => void; onNotice: (msg: string) => void }) {
  const [rev, setRev] = useState(0); // bumped after a save / delete / import so the lists re-read
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const file = useRef<HTMLInputElement>(null);
  void rev;
  const type = device.type;
  const factory = factoryPresets(type);
  const mine = userPresets(type);
  const all = [...factory, ...mine];
  const current = mine.find((x) => matches(x, device.p, type)) ?? factory.find((x) => matches(x, device.p, type)); // yours first, so it can be deleted
  const groups = [...new Set(factory.map((x) => x.group))];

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
      const p = saveUserPreset(type, name, device.p);
      setNaming(false);
      setName("");
      onNotice(`Saved preset “${p.name}”`);
    });

  return (
    <div className="cp-fx-presets">
      <select
        value={current?.id ?? ""}
        aria-label={`${FX_DEFS[type].label} preset`}
        onChange={(e) => {
          const pr = all.find((x) => x.id === e.target.value);
          if (pr) onLoad(pr.p);
          e.target.blur();
        }}
      >
        <option value="" disabled>{current ? "" : "Preset… (edited)"}</option>
        {groups.map((g) => (
          <optgroup key={g} label={factory.length && groups.length > 1 ? g : "Factory"}>
            {factory.filter((x) => x.group === g).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </optgroup>
        ))}
        {mine.length > 0 && (
          <optgroup label="My presets">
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
            placeholder="Preset name"
            aria-label="Preset name"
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
          <button className="cp-mini" onClick={() => { setName(current?.user ? current.name : ""); setNaming(true); }} title="Save these settings as a named preset in this browser">Save as…</button>
          {current?.user && <button className="cp-mini" onClick={() => run(() => deleteUserPreset(current.id))} title="Delete this preset from this browser">Delete</button>}
          <button
            className="cp-mini"
            title="Download all your presets as a file"
            onClick={() =>
              run(() => {
                const a = document.createElement("a");
                a.href = URL.createObjectURL(new Blob([exportUserPresets()], { type: "application/json" }));
                a.download = "fifthguitar-presets.json";
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 2000);
              })
            }
          >
            Export
          </button>
          <button className="cp-mini" onClick={() => file.current?.click()} title="Add presets from a file">Import</button>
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
                const r = importUserPresets(text);
                onNotice(`Imported ${r.added} new, ${r.replaced} replaced`);
              });
            }}
          />
        </>
      )}
    </div>
  );
}
