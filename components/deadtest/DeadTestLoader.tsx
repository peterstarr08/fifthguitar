"use client";

import dynamic from "next/dynamic";

// Tone.js touches AudioContext on import, so it only loads in the browser (same pattern as the Composer).
const DeadTest = dynamic(() => import("./DeadTest"), { ssr: false });

export default function DeadTestLoader() {
  return <DeadTest />;
}
