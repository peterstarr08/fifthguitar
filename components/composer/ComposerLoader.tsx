"use client";

import dynamic from "next/dynamic";

// Tone.js touches AudioContext on import, so the composer is client-only (no server render).
// The loading screen is also what the pre-rendered page contains, so it says what the Composer is (search engines read it).
const Composer = dynamic(() => import("./Composer"), {
  ssr: false,
  loading: () => (
    <main className="feature-page">
      <h1>Composer</h1>
      <p>An online piano roll for guitarists, with tab view, drums, synths and a mixer. Loading…</p>
    </main>
  ),
});

export default function ComposerLoader() {
  return <Composer />;
}
