import { ICONS } from "./icons";

/** Inline SVG from the shared icon set; inherits the text colour. */
export default function Icon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  const def = ICONS[name];
  if (!def) return null;
  return (
    <svg
      className={className ?? "cp-ico"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {def.d.map((d, i) => (
        <path key={i} d={d} fill={def.fill ? "currentColor" : "none"} stroke={def.fill ? "none" : undefined} />
      ))}
    </svg>
  );
}
