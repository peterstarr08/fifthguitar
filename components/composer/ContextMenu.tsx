"use client";

import { useEffect, useRef, useState } from "react";

export interface MenuItem {
  label?: string;
  /** shortcut or note shown on the right */
  hint?: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** a colour swatch before the label */
  swatch?: string;
  /** a divider line (all other fields ignored) */
  sep?: boolean;
  /** shows a tick (a toggle that is currently on) */
  on?: boolean;
  /** a nested list that opens beside this item */
  sub?: MenuItem[];
}

/** Right-click menu: opens at the pointer, stays inside the window, closes on a click elsewhere / Esc / scroll / blur. */
export default function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(-1);

  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 6))}px`;
      el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 6))}px`;
      el.style.visibility = "visible";
    }
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("wheel", onClose);
    };
  }, [x, y, onClose]);

  const render = (list: MenuItem[], nested: boolean) =>
    list.map((it, i) =>
      it.sep ? (
        <div key={i} className="cp-ctx-sep" role="separator" />
      ) : (
        <div key={i} className="cp-ctx-row" onPointerEnter={() => !nested && setOpen(it.sub ? i : -1)}>
          <button
            role={it.on === undefined ? "menuitem" : "menuitemcheckbox"}
            className={`cp-ctx-item${it.danger ? " danger" : ""}`}
            disabled={it.disabled}
            aria-haspopup={it.sub ? "menu" : undefined}
            aria-checked={it.on === undefined ? undefined : it.on}
            onClick={() => {
              if (it.sub) return setOpen(open === i ? -1 : i);
              onClose();
              it.onClick?.();
            }}
          >
            <span className="cp-ctx-tick">{it.on ? "✓" : ""}</span>
            <span className="cp-ctx-label">
              {it.swatch && <span className="cp-ctx-swatch" style={{ background: it.swatch }} />}
              {it.label}
            </span>
            {it.hint && <span className="cp-ctx-hint">{it.hint}</span>}
            {it.sub && <span className="cp-ctx-hint">▸</span>}
          </button>
          {it.sub && open === i && !nested && (
            <div className={`cp-ctx cp-ctx-sub${x > window.innerWidth - 460 ? " left" : ""}`} role="menu">
              {render(it.sub, true)}
            </div>
          )}
        </div>
      ),
    );

  return (
    <div ref={ref} className="cp-ctx" role="menu" style={{ left: x, top: y, visibility: "hidden" }} onContextMenu={(e) => e.preventDefault()}>
      {render(items, false)}
    </div>
  );
}
