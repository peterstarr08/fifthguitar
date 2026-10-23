"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";

export interface MenuItem {
  label: string;
  icon: string;
  onClick: () => void;
  title?: string;
  disabled?: boolean;
  divider?: boolean; // draws a rule above this item
}

/** A button that opens a small dropdown; closes on pick, outside click or Escape. */
export default function MenuButton({ label, icon, title, items }: { label: string; icon: string; title?: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="cp-dd" ref={ref}>
      <button aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
        <Icon name={icon} />
        {label}
        <Icon name="chevDown" size={12} />
      </button>
      {open && (
        <div className="cp-menu cp-menu-down" role="menu" aria-label={label}>
          {items.map((it) => (
            <div key={it.label} className="cp-menu-item">
              {it.divider && <hr />}
              <button
                role="menuitem"
                disabled={it.disabled}
                title={it.title}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
              >
                <Icon name={it.icon} size={16} />
                {it.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
