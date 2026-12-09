"use client";

import { useState } from "react";
import HelpModal from "./HelpModal";
import { BUTTON_STYLES, CORNERS, DEFAULT_LOOK, DENSITIES, GLOWS, THEMES, applyLook, readLook, type Look } from "@/lib/look";
import "./look-settings.css";

/** "Look" button + dialog: theme, button style, corners, density and glow. Saved in this browser, applies to every page. */
export default function LookSettings({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);

  const show = () => {
    setLook(readLook()); // what is saved (the page may have been rendered with the default)
    setOpen(true);
  };
  const set = <K extends keyof Look>(k: K, v: Look[K]) => {
    const next = { ...look, [k]: v };
    setLook(next);
    applyLook(next);
  };
  const seg = <K extends keyof Look>(k: K, label: string, options: readonly (readonly [string, string])[]) => (
    <div className="lk-row">
      <span className="lk-label">{label}</span>
      <div className="lk-seg" role="radiogroup" aria-label={label}>
        {options.map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={look[k] === v} className={look[k] === v ? "on" : ""} onClick={() => set(k, v as Look[K])}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <>
      <button type="button" className={`lk-open ${className}`} onClick={show} title="Theme, buttons, corners, density and glow" aria-haspopup="dialog">
        Look
      </button>
      <HelpModal open={open} onClose={() => setOpen(false)} title="Look & feel">
        <div className="lk">
          <div className="lk-themes" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={look.theme === t.id} className={`lk-theme${look.theme === t.id ? " on" : ""}`} onClick={() => set("theme", t.id)}>
                <span className="lk-sws" aria-hidden="true">
                  {t.sw.map((c) => <i key={c} style={{ background: c }} />)}
                </span>
                {t.name}
              </button>
            ))}
          </div>
          {seg("btn", "Buttons", BUTTON_STYLES)}
          {seg("radius", "Corners", CORNERS)}
          {seg("density", "Density", DENSITIES)}
          {seg("glow", "Glow", GLOWS)}
          <div className="lk-foot">
            <button type="button" onClick={() => { setLook(DEFAULT_LOOK); applyLook(DEFAULT_LOOK); }}>Reset to default</button>
            <small>Saved in this browser and used on every page.</small>
          </div>
        </div>
      </HelpModal>
    </>
  );
}
