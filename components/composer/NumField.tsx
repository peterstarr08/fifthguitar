"use client";

import { useState } from "react";

/**
 * Number input that lets you type freely: the value commits live as soon as what you've typed is
 * inside [min, max], and the field snaps back to the real value on blur. (A plain controlled input
 * that clamps on every keystroke turns "1" into the minimum before you can type "120".)
 */
export default function NumField({
  value,
  min,
  max,
  step = 1,
  onCommit,
  label,
  className,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (v: number) => void;
  label: string;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      className={className}
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && v >= min && v <= max) onCommit(v);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
