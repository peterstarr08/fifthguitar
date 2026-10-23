"use client";

import dynamic from "next/dynamic";

// Tone.js touches AudioContext on import, so the composer is client-only (no server render).
const Composer = dynamic(() => import("./Composer"), { ssr: false });

export default function ComposerLoader() {
  return <Composer />;
}
