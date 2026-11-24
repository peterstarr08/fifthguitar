"use client";

import { useSyncExternalStore } from "react";
import { chordName, drumName, noteList } from "./keys";
import type { Store } from "./store";

/** Readout of the keyboard player: what is held (with octaves) and the chord it spells. Subscribes to the held notes only, so a key press re-renders just this. */
export default function KeysHud({ store }: { store: Store }) {
  useSyncExternalStore(store.subscribeHeld, store.getHeldRev, store.getHeldRev);
  const pitches = [...store.held.keys()];
  const drums = store.track.kind === "drums";
  const chord = drums ? null : chordName(pitches);
  const text = !pitches.length ? "" : drums ? pitches.map(drumName).join(" + ") : noteList(pitches);
  return (
    <span className="cp-keys-hud" aria-live="off">
      <span className="cp-keys-notes">{text || (drums ? "A S D F G H J K" : "play…")}</span>
      {chord && <strong className="cp-keys-chord">{chord}</strong>}
    </span>
  );
}
