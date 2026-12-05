"use client";

import dynamic from "next/dynamic";

// The editor needs the browser from the first moment (IndexedDB, media queries, the score engine), so it is
// client-only. The loading screen is also what the pre-rendered page contains, so it says what the tool is.
const TabEditor = dynamic(() => import("./TabEditor"), {
  ssr: false,
  loading: () => (
    <main className="feature-page">
      <h1>Tab Editor</h1>
      <p>A free guitar tab editor that opens and saves Guitar Pro files. Loading…</p>
    </main>
  ),
});

export default function TabEditorLoader() {
  return <TabEditor />;
}
