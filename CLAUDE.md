@AGENTS.md

# Fifth Guitar

Practice tools for guitarists. Next.js (App Router) + TypeScript, no CSS framework — plain CSS with a shared dark
theme defined in `app/globals.css`.

Keep this file up to date as the project changes: when you add a feature, rename a route, or change a convention
described below, update the relevant section in the same change.

## Stack

- Next.js 16 (App Router), React 19, TypeScript, ESLint. No Tailwind, no UI kit.
- Styling: plain CSS files imported directly by the component/page that needs them (Next.js app-dir supports
  importing CSS from any component). Shared design tokens (colors, fonts, base button/input styles) live in
  `app/globals.css`; everything feature-specific lives next to the feature.
- No database, no auth, no server state yet — everything so far runs client-side in the browser.

## Structure

- `app/page.tsx` + `app/landing.css` — the landing page. Lists available/upcoming tools as cards.
- `app/looper/page.tsx` — route + metadata for the Practice Looper feature.
- `components/looper/Looper.tsx` — the Practice Looper feature itself (client component).
- `components/looper/looper.css` — its styles.
- `app/fretboard/page.tsx` — route + metadata for the Fretboard Trainer feature.
- `components/fretboard/Fretboard.tsx` — the Fretboard Trainer itself (client component).
- `components/fretboard/fretboard.css` — its styles.
- `app/composer/page.tsx` — route + metadata for the Composer; renders `components/composer/ComposerLoader.tsx`, a
  client wrapper that loads `Composer.tsx` with `next/dynamic({ ssr: false })` (Tone.js touches `AudioContext` on
  import, and `ssr: false` is only allowed from a Client Component).
- `components/composer/` — the Composer (see its section below).
- `components/HelpModal.tsx` + `components/help-modal.css` — reusable bottom-sheet/dialog used for in-app help.
  Any feature can render `<HelpModal open={..} onClose={..} title="...">` with its own content (e.g. a shortcuts
  table) instead of building a new modal from scratch.
- `app/globals.css` also carries a shared "feature page chrome" layer (`.feature-page`, `.feature-header`,
  `.back-link`, `.help-btn`, `.rows`/`.row`/`.numIn`/etc. control-row styles) used by every feature page, not just
  one. Both Looper and Fretboard Trainer build on top of it instead of redefining their own header/control-row
  styles — reuse it for the next feature too rather than reinventing a control row.

## Adding a new feature

This project has three features so far: the Practice Looper (`/looper`), the Fretboard Trainer (`/fretboard`) and the Composer (`/composer`).
More are planned. When adding one:

1. Create `app/<feature>/page.tsx` for the route (server component, sets `metadata`).
2. Put the actual UI in `components/<feature>/<Feature>.tsx` as a client component (`"use client"`) if it needs
   interactivity, with its CSS in a sibling `components/<feature>/<feature>.css` file. Wrap the page in a
   `<div className="feature-page">` with a `<header className="feature-header">` (back link + `help-btn`) so it
   picks up the shared chrome from `app/globals.css` for free.
3. Add a card for it to the `tools` array in `app/page.tsx` (landing page).
4. If it has non-trivial controls, wire up a `HelpModal` with a shortcuts/gestures table, same pattern as the
   other two features.
5. Design for touch first: minimum 44×44px tap targets, avoid hover-only affordances, and check the feature at a
   narrow (~375px) viewport width before calling it done. Prefer Pointer Events (`pointerdown`/`pointermove`/
   `pointerup` with `setPointerCapture`) over mouse-only events so drag interactions work with a finger.
6. If the component computes anything with `Math.random()` (or `Date.now()`, etc.) during render — e.g. picking a
   random practice prompt — make sure the very first render is deterministic (same output on the server and on
   the client). Client components are still server-rendered once for the initial HTML in the App Router; if that
   first pass produces a different random value than the client's hydration pass, React throws a hydration
   mismatch. See how `components/fretboard/Fretboard.tsx` handles its `round === 0` case for the pattern (real
   randomness only kicks in for rounds after mount, which are always client-only).
7. Prefer deriving state during render (`useMemo`, or a `round`/version counter you bump on demand) over calling
   `setState` inside a `useEffect` — the lint config here (`react-hooks/set-state-in-effect`) flags the latter.
8. Update this file's Structure/feature list.

## The Practice Looper (`/looper`)

Paste a YouTube link/ID, then:

- Loop an A/B section of the video, nudge the loop edges, and slide the whole loop without resizing it.
- Slow down/speed up playback (0.25×–2×).
- Overlay a beat/bar grid derived from a BPM + time signature + offset, with optional snapping and an audio
  metronome.
- Zoom/pan the timeline (independent of the loop region) with an overview strip for navigating a zoomed-in view.
- Drop a one-off marker by clicking/tapping the timeline; `J` jumps back to it.

Implementation notes:

- The YouTube IFrame Player API is loaded imperatively (a `<script>` tag appended to `<head>`, guarded so it's only
  added once) rather than via `next/script`, so the existing `window.onYouTubeIframeAPIReady` callback pattern
  keeps working across dev-mode double-mounts.
- Almost all state (`A`/`B` loop points, zoom window, playhead, BPM/grid, etc.) is plain closure state inside one
  `useEffect`, not React state — the UI is updated by direct DOM writes on a `requestAnimationFrame` loop (~60x/s),
  the same architecture as the original vanilla-JS prototype. This is intentional: putting `currentTime` in React
  state would re-render the whole tree every frame. Only the Help modal's open/closed flag is real React state.
  If you touch this component, keep new frequently-changing values (anything updated inside `tick()`) out of
  `useState` — write them to the DOM directly the way `render()` does.
- Element lookups go through a small typed `$(id)` helper scoped to the component's root ref, not
  `document.getElementById`, so multiple instances (or remounts) never collide.

## The Fretboard Trainer (`/fretboard`)

Shows a note name; you tap every fret on the neck where that note occurs (there can be more than one correct
spot). Settings:

- **Any string** (default): the note can be anywhere within the From/To string range — accepts any matching cell.
- **Force string**: restricts practice (both the prompt and what counts as correct) to a single string.
- **Fret range** (Min/Max): only frets in range are tappable; the rest of the neck still renders (for context,
  with real fret markers) but is disabled/dimmed. The board itself always renders at least 15 frets even if the
  practice range is narrower.
- **Show answer**: reveals every matching fret for ~1s, doesn't count as a wrong attempt, then moves on.

Implementation notes:

- Unlike the Looper, this feature uses ordinary React state (`useState`/`useMemo`) — interactions here are
  discrete taps, not a continuous timeline, so there's no reason to bypass React's render cycle. Match state
  strategy to the interaction model; don't force one house style onto every feature.
- The fretboard is one big horizontally-scrollable flex layout (`.fb-scroll` → `.fb-board`), not a `<table>`,
  so the string-name column can use `position: sticky; left: 0` and stay pinned while scrolling. `scroll-snap-type:
  x proximity` gives the "smooth scroll to the next fret" feel on mobile without a JS scroll-snapping
  implementation.
- Fret/marker/cell pixel widths are driven by the `CELL_W` constant in `Fretboard.tsx`; the CSS comment next to
  `.fb-cell` calls out that its width must stay in sync with that constant (marker `left` offsets are computed in
  JS from `CELL_W`, so if you change one, change both).
- Note-name math: strings are numbered 1 (high e, drawn at the top, matching tab notation) through 6 (low E,
  drawn at the bottom); `OPEN_PITCH_CLASS` gives each open string's pitch class, and `noteAt(string, fret)` is just
  `NOTE_NAMES[(open + fret) % 12]`.

## The Composer (`/composer`)

Piano-roll sketchpad with a fixed 5-track template (2 guitars, synth, bass, drums), per-track presets and mixer,
undo/redo, clipboard, a velocity strip and a keyboard-first workflow (`?` in the app lists every shortcut).
Dependencies: `tone` (synths, FX, channel strips, time-stretch), `smplr` (General MIDI soundfont samples for
guitars/bass, fetched from a CDN on first use, with a plain-synth fallback) and `fflate` (reading `.mxl`). Drums are
synthesised with Tone, so they need no downloads.

Features beyond the basic roll:

- **Imported songs** (button, or drop a file on the page): become `kind: "audio"` tracks with a waveform drawn in the
  roll (drag it to align), a per-song BPM (playback rate = project tempo / song BPM, pitch-preserving via Tone's
  `GrainPlayer` when they differ) and an 8-band parametric **EQ** (`EqPanel.tsx`, presets in `eq.ts`) with a live
  spectrum, plus a "solo band" audition. Decoded buffers live in `audio.ts` (`audioData`, keyed by track id), the
  files themselves in IndexedDB (`persist.ts`) keyed by SHA-1, so projects reopen without re-importing; a missing
  file shows a "Relink" button.
- **YouTube reference strip** (`YouTubeStrip.tsx`, shared helpers in `lib/youtube.ts`, also used by the Looper).
  Reference only: the iframe audio can't go through Web Audio, so no EQ/mixer. It follows the transport by polling
  (`engine.anchorVersion` tells it when to re-seek) and "Sync here" sets which video moment is bar 1.
- **Tempo detection** (`tempo.ts`, UI in `SongPanel.tsx`): log-band spectral flux (max-filtered, so vibrato and
  sustained notes don't count) -> outlier-clipped onset envelope -> autocorrelation per 10 s window, averaged with
  energy weights so an intro, count-in, break or stray hit only affects its own windows -> harmonic enhancement +
  a flat-topped prior over usual counting tempos (fixes the half-tempo error 4/4 grooves cause) -> each candidate
  refined by fitting a beat comb over the whole song (~0.03 BPM) -> beat phase, kick-weighted downbeat and the first
  stretch where the grid really locks (bar 1 goes there, not at the first noise). If the tempo drifts (live drummer)
  it anchors on the start instead and says so. Half/double readings are offered as chips. Pure functions, no
  DOM: when changing the algorithm, re-check it against synthetic signals (steady grooves, stray hits and a
  count-in at another tempo before the beat, swing, half-time, a silent break, jitter + drift, plain noise).
- **Composing helpers**: key + scale in the project (`scales.ts`; the roll shades in-key rows and tints roots) with a
  **scale lock** (`store.lock`) that snaps drawn / moved / nudged notes to the scale; a **chord stamp**
  (`chords.ts`, `ChordPanel.tsx`: typed symbols like Em9 / F#m7b5 / A/C#, diatonic degree chips, block / strum /
  arpeggio / octave-bounce / scale-run styles, writes at the playhead then advances it); **drum grooves + hat rolls**
  (`DrumPanel.tsx`, patterns in `actions.ts`). Stamps are one undo step each. `buildChordNotes` is pure.
- **Henson-style sound**: per-track insert **FX** presets (`makeFx` in `instruments.ts`) and a **sidechain duck**
  (every drum-track kick schedules a gain dip on the track's `duck` gain node in `engine.range`), plus a per-note
  **glide** flag (key G) that the engine plays as a chromatic slide into the next note. Both ride in the sidecar
  (FX / duck) or the XML (`<slide>`).
- **Hide a track on the roll** (eye icon, key H, Alt-click = show only this track): `Track.hidden` drops it from the
  roll, its ghost notes and waveform, and blocks editing it; the sound is untouched. Persisted in the sidecar.
- **Icons**: one set (`icons.ts`, SVG path data) drawn by `Icon.tsx` in the UI and by `drawIcon` (Path2D) on the
  canvas, so the drum kit icons are identical in the roll gutter, the Drums panel and anywhere else. Add new icons
  there instead of using emoji / unicode glyphs.
- **Show-off player** (`Showcase.tsx` + `showcase.css`; button / key P): the finished piece as a full-screen,
  chrome-free visual for filming: notes scroll to a fixed playhead, glow and burst into sparks as they sound, drums
  get their own lane, an ambient glow follows the energy, an imported song's waveform ghosts behind. It requests
  browser fullscreen, covers everything, plays once (loop is switched off and restored on exit), and its controls
  fade out while playing, and its light is deliberately gentle: the glow energy is low-passed (slow attack, slower release),
  glow/halo alphas are small and the base is lifted, so brightness never flickers faster than ~1/s (measured: whole-frame
  swing < 0.01, 0 flashes/s). Keep it that way when tweaking visuals; the exit button (top-right, or Esc) comes back on mouse move. It is **portalled to
  `document.body`**: rendered inside `.cp` it inherited the Composer's compact button styles and broke. Hidden
  tracks stay hidden and muted ones dim. Editing keys are inert while it is up (see `showRef` in `Composer.tsx`).
- **MIDI export** (`midi.ts`): format-1 SMF, one conductor track + one per instrument, drums on channel 10.
- **Touch**: the roll's one finger edits like the mouse but waits ~90 ms before starting, so a second finger can
  turn it into a pinch-zoom / two-finger pan instead of leaving a stray note (`pending` in `RollCanvas.tsx`). The Pan
  tool (Y, or middle-drag) scrolls with a mouse. Guitar/bass soundfont samples are cached via the Cache API
  (smplr `CacheStorage`), which needs a secure context (localhost / https), so repeat visits and offline work.
- **Guitar Pro import** (`gp.ts`; .gp .gpx .gp3 .gp4 .gp5 .gp7) through alphaTab (`@coderline/alphatab`, loaded with a
  dynamic `import()` only when a tab is opened; it is big). Mirrors the reference Piano Roll's conversion: 960 -> 480
  ticks, ties merged, drum articulations mapped onto our eight kit rows, slides -> the glide flag, GM program ->
  guitar / bass / synth kind + preset. Two explicit paths (never guessed from the project's contents): **Open** (button,
  or dropping a file) always *replaces* the project; the **Add track** menu's "Guitar Pro tab…" *adds* the tab's tracks
  to the current project, keeping its tempo and meter (with a warning when they differ). Not kept: mid-song tempo /
  meter changes and repeats (the toast says so).
- **Unsaved-changes warning**: Open / drop / New replace the project, so they ask first, but only if it is dirty.
  `store.isDirty()` compares the project's serialised form (`toSidecar`) with `store.savedSig`, which is reset by
  Save, Open and New (`store.load`, `markSaved`). Undoing back to the saved state is clean again. A restored
  autosave is deliberately *not* marked saved (it was never saved to a file).
- **Tracks**: the sidebar's *Add track* menu adds Guitar / Synth / Bass / Drums tracks (`store.addTrack`), a song, or
  a tab; double-click a name to rename; the selected track shows a remove button beside FX / Duck (a project always
  keeps at least one track). `1`-`9` still select the first nine; click for the rest.
- **Stem splitting** (Song panel -> Stems): HTDemucs v4 as ONNX (MIT; `huggingface.co/webnn/stem-separator`, 2.3 MB graph +
  168 MB weights, downloaded on first use and kept in the Cache API, so repeat use needs a secure context: localhost /
  https). `stemsDsp.ts` is the pure maths (STFT/iSTFT around the network, global standardisation, 50 % triangular
  overlap-add, streaming 16-bit WAV output so memory stays flat, silence padding so Demucs' lossy segment edges land
  on silence); `stems.worker.ts` runs it off the main thread with onnxruntime-web (WebGPU if a real adapter exists,
  else single-threaded WASM, slow; cross-origin isolation for threads would break the YouTube strip); `stems.ts` is
  the main-thread API (resample to 44.1 kHz stereo, cancel = terminate the worker). Result = four audio tracks
  (`audio.stem`, `audio.of`) inserted under the song with the original muted. The runtime's `.wasm`/`.mjs` files are
  copied to `public/ort/` by `scripts/copy-ort.mjs` (runs before `dev`/`build`; git-ignored, and excluded from lint).
  Verified: stems sum back to the mix (32.7 dB on a synthetic mix, 29.4 dB on a real 3:36 song), and the whole flow in
  a real browser on the CPU path. **The WebGPU path could not be tested in the headless browser used here.**
  The split is a **global background job** (`store.job`, started by `startStemSplit` in `session.ts`, shown in the
  status bar along the bottom with Show / Cancel): job state must never live in a panel's own `useState`, because
  switching track / tab unmounts the panel (that was a real bug: progress and Cancel vanished while it kept
  running). One job at a time; finishing only follows the new tracks if you're still on the song; leaving the page
  cancels it. The status bar also hosts all notices (`.cp-notice`); `startAutosave` ignores `"job"` emits.
  Muted songs are not decoded / stretched at all (`engine.startSongs`), and un-muting during playback restarts them.
- **Project folders** (`projectFolder.ts`, MenuButton `Open` / `Export`, Save): a project with audio saves as
  `Name/Name.musicxml` + `audio/` (originals, byte-for-byte) + `stems/` through the File System Access API
  (`showDirectoryPicker`; later saves rewrite the same folder without asking, `store.projectDir`), or as a `.zip` with
  the same layout where folders aren't available. Opening matches audio files to tracks by SHA-1 content hash, so
  renamed files still relink. A project with no audio still saves as a plain MusicXML file. To test the picker
  headlessly, replace `window.showDirectoryPicker` with one returning `navigator.storage.getDirectory()` (same handle API).
- **Save / load = MusicXML** (`musicxml.ts`). Notes are real MusicXML parts (voices, ties, drums as unpitched) so the
  file opens in MuseScore etc.; app settings (presets, mixer, EQ, song alignment, YouTube) ride in a
  `<miscellaneous-field name="fifthguitar">` JSON. Import takes notes from the XML and settings from that field, and
  guesses tracks for files from other programs. `session.ts` holds import/open/save/autosave; the project autosaves
  to IndexedDB (notes included) and is restored on load.
- **Velocity strip** (`VelocityLane.tsx`) shares the roll's horizontal view through `store.view` and repaints when the
  roll does (`store.drawn`). It appears under instrument tracks; audio tracks show the EQ there instead.

Implementation notes:

- Layout is full-bleed (`.cp`, `100dvh`), deliberately **not** the centred `.feature-page` column. Hierarchy: app
  bar (project name + file actions) > toolbar (transport, time, tools, toggles) > tracks | roll > tab strip > dock.
  The global `button`/input styles are sized for touch content pages (40px, 16px); `composer.css` re-scales every
  control inside `.cp` to `--h` (28px, 36px on coarse pointers) / 12.5px, so don't add controls that bypass it. Amber
  fill is reserved for Play and "do it" actions; on/selected state is the amber outline. Numeric fields that are
  typed into use `NumField` (commits live, reverts on blur) because a controlled number input that clamps on every
  keystroke turns "1" into the minimum before you can type "120".
- `model.ts` — data types; time is in **ticks** (`PPQ = 480`), never seconds. `store.ts` — external store mutated in
  place; chrome re-renders via `useSyncExternalStore` on `version`. Note edits are grouped into undo steps with
  `store.begin()/end()` (snapshot diff) or `store.edit(fn)`; mixer/preset/EQ changes are not undoable. Child
  components receive `store` as a prop, and the React-compiler lint forbids assigning to its fields there, so
  mutations that children need go through `Store` methods (`setYoutube`, `setEqSolo`, `removeTrack`, ...).
- `engine.ts` — Tone channel strip + voice per track (audio tracks get an EQ filter chain + analyser instead) and a
  look-ahead scheduler on `setInterval` (works in background tabs). It reads `store.project` live every pump, so
  edits during playback just work. Songs are (re)started with `startSongs` whenever playback is anchored.
  `instruments.ts` — presets.
- `RollCanvas.tsx` follows the Looper's architecture: closure state in one `useEffect`, a rAF loop that repaints a
  viewport-sized canvas only when dirty, native scroller + empty spacer for scrolling, CSS-transform playhead. Don't
  put per-frame values in React state. `actions.ts` holds the editing commands the keyboard handler calls.
- Browsers need a gesture before audio starts: pointer handlers and `play()` call `engine.unlock()`.
- Layout gotcha: `<input type="range">` has a wide intrinsic size; inside a grid it must sit in a `minmax(0, 1fr)`
  column or it stretches the whole sidebar row (this pushed the M/S/eye buttons off-screen once).
- To check UI visually, Playwright + Chromium work headless against `npm run dev` (launch with `--disable-gpu`; a
  synthetic WAV can be imported through the file input). Keep such tooling outside the repo.
- Not built yet (planned): a 6-stem model (separate guitar / piano), self-hosting the stem model, `.mxl` export with embedded
  audio, MIDI import, Guitar Pro tempo / meter maps.

## Running on your local network

`next dev` and `next start` both default to hostname `0.0.0.0` in this Next.js version, so the dev/prod server is
already reachable from other devices on the same Wi-Fi/LAN — no extra setup needed. When you run `npm run dev` (or
`npm run build && npm run start`), the terminal prints both:

```
- Local:    http://localhost:3000
- Network:  http://<your-lan-ip>:3000
```

Open the `Network` URL on a phone/tablet connected to the same network to test the mobile experience on a real
device. On first run, Windows may prompt to allow Node.js through the firewall for private networks — allow it,
or LAN devices won't be able to connect.

## Conventions / preferences

- Don't reach for Tailwind or a component library; the app has one visual theme (`app/globals.css`) and that's
  enough so far.
- Don't add a state-management library — there's no cross-page state to share yet.
- Prefer plain CSS files co-located with the feature over CSS-in-JS or CSS modules, matching the pattern above.
