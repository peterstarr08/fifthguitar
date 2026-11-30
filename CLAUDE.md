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
- `app/_fretboard/page.tsx` — the Fretboard Trainer route, **switched off for now** (`_` folders are not routed). To restore:
  rename to `app/fretboard` and uncomment its card in `app/page.tsx`.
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

Two features are live: the Practice Looper (`/looper`) and the Composer (`/composer`). The Fretboard Trainer is switched off (see Structure).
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

## The Fretboard Trainer (switched off)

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

Piano-roll sketchpad and mini DAW built on **Reaper-style tracks**: a track is a generic container (a new project starts with
none; *Add track* offers **Empty track** first), with an effect chain, EQ, sends and fader, that can hold **audio clips and MIDI
items at the same time**. Its optional **instrument** (`Track.kind`: `guitar | synth | bass | drums | none`) decides whether the MIDI
makes sound: with `kind: "none"` MIDI on the track is silent (the lane shows a "no instrument: silent" tag), audio clips always
play. Undo / redo, clipboard, a velocity strip and a keyboard-first workflow (`?` in the app lists every shortcut).
Dependencies: `tone` (synths, FX, channel strips, time-stretch), `smplr` (General MIDI soundfont samples for
guitars/bass, fetched from a CDN on first use, with a plain-synth fallback) and `fflate` (reading `.mxl`). Drums are
synthesised with Tone (no downloads) or sampled (see the drum rack bullet).

Features beyond the basic roll:

- **Imported audio** (button, or drop a file on the page or **on a lane**): `Project.sources[key]` (`Source`: file name, own `bpm`, `start`,
  `stem` / `of`) + clips on a track. A dropped / imported file makes a new track with one clip; dropping on a lane puts a clip on
  that track at the pointer. Decoded buffers live in `audio.ts` (`audioData`, keyed by **source key** = content hash, shared by every
  clip of that file), the files in IndexedDB (`persist.ts`) under the same SHA-1, so projects reopen without re-importing
  (`restoreAudio` -> `store.attachAudio`); a missing file shows a "Relink" button on any track whose clips need it. Playback rate =
  project tempo / source bpm, pitch-preserving via Tone's `GrainPlayer` when they differ. Each track has the 8-band parametric **EQ**
  (`EqPanel.tsx`, presets in `eq.ts`) with a live spectrum and a "solo band" audition. Old projects (`kind: "audio"` tracks with
  `Track.audio`) are converted by `migrateProject` (`model.ts`, run by `fromSidecar`): the song becomes a source plus a clip, a clip with
  `len: 0` means "to the end of the file" and is fixed by `resolveClips` when the buffer decodes.
- **Audio clips** (Reaper-style): `Track.clips?: Clip[]` (`model.ts`), each a slice of a source (`src`) placed in ticks (`tick`, `off` /
  `len` / fades in source seconds, linear `gain`). Ticks-per-source-second is the source's own tempo (`ticksPerSec`, `clipTps(project, clip)`);
  `store.setSource` shifts / rescales clips when a file's bpm / start change. Edits happen in the **arrangement** (the roll only draws
  faint waveform ghosts): drag a clip (snapped) / its edges (trim) / **vertically onto another lane to move it to that track**
  (`store.moveClipsTo`, one undo step) / **Alt-drag on a clip = slip edit** (`part "slip"` changes `Clip.off` only, clamped to the file, so after **S** both halves still hold the whole source and each can be slipped or trimmed outward) / Alt-drag on empty lane space = every clip of the track / Shift-click multi-select, **S** split at playhead, Delete,
  Ctrl+D, gain / fades in the Song panel's *Clips* section. Undo snapshots include every track's clips. `Engine.startSongs` schedules one
  Player (or GrainPlayer) + gain node per clip on the clip's track strip, with fade ramps; `clipsChanged()` re-anchors playback on edits.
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
- **Note length + ghost note**: the toolbar's *Note* dropdown sets the length of notes you add (`store.noteDiv` + `store.triplet`,
  ticks via `noteTicks()` in `model.ts`); there are no number-key shortcuts for it any more (FL Studio style: `dawMode` is on by default, so the length of the last drawn / resized note is remembered, `store.lastLen`); **T** toggles triplets (two thirds as long). `linkGrid` is off by default; the grid is its own setting (default 1/16 = `gridDiv` 4), saved in localStorage by `store.setGrid` and restored on load. With the link on the snap
  grid follows (`gridFor()`, so triplets land on a triplet grid). The roll draws a dashed *ghost note* under the cursor (Draw tool
  only, never over an existing note / the gutter / a hidden track) at exactly the snapped position, row and length a click would
  add (`ghostAt()` in `RollCanvas.tsx`, label shows the length). Track shortcuts moved to **Alt+number** (select), **Shift+number**
  (mute), **Alt+Shift+number** (solo) because plain digits are note lengths. Gotcha fixed: repaint on `pointerleave` always, since the
  ghost can appear without a mouse move (tool / length change) and was left stranded on screen.
- **DAW-style note length** (toolbar ↔ button, `store.dawMode` + `store.lastLen`): when on, a click adds a note with the length of
  the last note you drew by dragging or resized (`store.remember`, called from `RollCanvas` `up()`), still snapped to the grid;
  `noteLen` returns it and the ghost note shows it (`ticksLabel`). Picking a length from the dropdown / number keys / T
  (`setNote`) clears `lastLen`, so the explicit choice wins until the next drag. Off = the preset-length behaviour above.
- **Synth engine** (`synth.ts` + `SynthEditor.tsx`, *Sound* panel): our own polyphonic subtractive synth on raw Web Audio nodes, one
  small graph per note: up to 4 oscillator *layers* (saw / square / triangle / sine, 1-9 detuned + stereo-panned unison voices, pitch ratio
  for octaves and inharmonic bell partials, level), noise, filter (LP / BP / HP, resonance, key-tracked cutoff, own ADSR + amount in
  octaves), amp ADSR, a patch LFO (vibrato + filter mod through `detune`; **never `detune` on buffer sources**, see the soundfont gotcha),
  and an FX tail (drive, chorus, width, delay, reverb, shimmer = reverb into a +12 PitchShift). Factory patches ship with every effect OFF (`FX0`: 0 / neutral width), so all main post-processing happens in the mixer (sends, bus
  effects, Built-in FX); the editor's Effects card is still there to add a little locally. The unison stereo fan is fixed, not tied to `fx.width`.
  `PATCHES` is the factory library (30 modern
  pop / guitarist-producer sounds: a "Riff leads" group of dry, punchy leads (Goose Chords + Goose Lead fitted to the "How To Make A Riff" clip, Buzz Honk, Honk Lead, Riff Square, Zap Pluck, Screech Lead, Talk Lead, Mono Fat; filter-envelope "wah" + resonance, near-zero release), supersaw chords / lead, saw pluck, glass / shimmer / warm / cloud pads, drone, swell, ambient texture,
  vox pad, strings, brass, Rhodes / Wurli / lofi keys, bell, sub and Reese bass); `PATCH_NAMES` are listed first in the synth presets and
  Sub / Reese are also bass presets. A patch is plain data (`Patch`); editing stores an override on the track, `Track.synth = {base, patch}`
  (ignored once `preset` no longer equals `base`, saved in the sidecar), and the engine pushes it to the live voice with `setPatch` (FX apply
  at once, oscillator / filter / envelope values on the next note) instead of rebuilding, so sliders don't glitch. To add a sound, add one
  `patch({...})` entry. Checked headless: no errors, every tried preset produces output through the master. Sound quality itself is by ear.
- **Mixer** (`Mixer.tsx`, toolbar *Mixer* / Shift+M; one bottom panel at a time with the editor, `panel` state in `Composer.tsx`): a channel
  strip per track (level fader + live meter, pan, insert FX, sidechain duck, reverb / delay sends, M / S) and a master section. The
  track list deliberately no longer has level / pan / FX / duck (it only has name, hide, mute, solo and the sound select). Engine: master is
  `Volume -> Limiter -> destination`; per track `channel -> sendR / sendD (post-fader Gains) -> shared revBus / delBus -> returns -> master`,
  plus a `Tone.Meter` per strip read by the mixer on rAF (DOM writes, no React state). Bus settings live in `Project.mix` (`MIX_DEFAULT`,
  `store.setMix`; absent = defaults, saved in the sidecar); track sends are `Track.sendR / sendD`. Fader double-click resets.
- **Synth UI** (the *Sound* panel, not a piano-roll tab): `SynthEditor.tsx` has a preset browser (prev / next + categorised popover, `PATCH_GROUPS` in `synth.ts`), rotary knobs
  (drag / wheel / arrows, double-click = factory value), ADSR graphs and a live filter-response curve. Gotcha fixed: the "loading sounds"
  indicator used to pulse its opacity (read as flicker while big sample sets downloaded); it is a slow spinner now, static under
  `prefers-reduced-motion`. Nothing else re-renders when idle (measured: 0 DOM mutations in the track list over 3 s).
- **Built-in FX switch** (`Track.dry`, mixer strip button; `Voice.setDry`): presets carry their own reverb / delay / chorus (guitar chains in
  `guitarFx`, the legacy synths' `fx` lists, the synth engine's tail). `isSpace()` in `instruments.ts` picks those out (Reverb / FeedbackDelay /
  Chorus) and `wireFx` reconnects the chain without them; tone-shaping (cabinet filters, drive) deliberately stays so a distorted guitar doesn't
  go raw. The synth engine also has per-effect switches (`Patch.fxOff`, chips in the Effects card). Mixer labels: *Sidechain* (= `Track.duck`):
  the track dips on every drum-track kick, then swells back (pumping / kick clarity).
- **CSS gotcha (cost a real outage)**: `composer.css` has TWO `.cp-load` rules; never cut / replace by "from first match to marker". The roll,
  tab strip, dock panels, YouTube strip and narrow-screen rules were deleted once that way and restored from `git show HEAD:` (so uncommitted
  tweaks to them from before are gone; the bend-lane rules were rewritten at the end of the file). Commit more often; edit CSS with exact
  small replacements. `next.config.ts` sets `devIndicators: false` (the dev badge sat over the track list and animates on every rebuild).
- **Sampled orchestral / keys presets** (`SF_KEYS` in `instruments.ts`): synth tracks also offer GM soundfont instruments
  (piano, strings, brass, sax, flute, choir, vibes, organ...) through the same `sampled()` / `loadPitchVoice` path as
  guitars; failure to load falls back to the "Warm Keys" synth. Add an instrument by adding one line to `SF_KEYS`.
  A DAW roadmap (clips, arrangement view, automation, bounce) is in `~/.claude/plans/do-we-have-good-stateful-rabin.md`.
- **MIDI items, fades, crossfades, EQ on every track** (DAW roadmap, Reaper-style). `Track.items?: Item[]` (`model.ts`): boxes
  that *own the notes starting inside them* (`itemAt`); absent = notes are implicit phrases (a gap over a bar) and the first
  item edit materialises real ones (`store.itemsFor`, bar-aligned). Items on a track MAY overlap (Reaper-style; drawn topmost-last). Each note carries `Note.item` (its owner's id; `ownerOf` in `model.ts`, range fallback for untagged / older notes), so overlapping items keep separate notes; the tag is saved in the XML as `<other-technical>fg-item:<id></other-technical>` (items ride in the sidecar with the same ids). `store.fitItems()` (run by `sort()` / `end()`) tags new notes (the item being edited first) and grows or creates items so no note is ever outside one. Selecting an item never selects its notes; with the roll open Esc deselects, then closes. Items made automatically are not auto-length. Arrangement
  (`Arrange.tsx`): click selects (Shift adds), drag moves items + notes, edges trim (never past a note
  start: split instead), Ctrl-drag copies, double-click empty lane space adds an item, **S** splits at the playhead / **Delete** /
  **Ctrl+D** / **Ctrl+A** act on items while the arrangement was the last thing clicked (`store.arrFocus`, so the same keys still edit
  notes in the roll). Dock tab *Items* (`ItemPanel.tsx`): split / duplicate / delete / new, gain, fades (beats), curve. In
  `Engine.range` an item's gain and fades scale each note's velocity (`itemFactor`) and no note rings past the item's end.
  **Fades** are drawn with draggable white-square handles on the top corners of a selected clip or item; curves are
  `Clip.shape` / `Item.shape` (`FadeShape`: linear / equal-power / S, `fadeCurve`). **Crossfades**: clips that partially overlap on
  one track crossfade automatically over the overlap (`withCrossfades` in `model.ts`, used by both the engine and the drawing;
  equal-power unless the clip picked a curve). Web Audio only has linear / exponential ramps, so curves are scheduled as short linear
  segments. **EQ on every track** (dock *EQ* tab; MIDI and audio alike), as a device in the effect chain (next bullet). Verified headless
  (a 6 kHz high-pass takes the synth's level down ~20 dB, an overlap crossfade measured smooth with the expected +3 dB bump). Gotchas fixed:
  the first click on a freshly imported song's implicit clip hit-tested id 0 and then materialised new ids (nothing selected, first
  drag / split did nothing: `clipsFor` now runs before the hit test), and the mixer's "FX: none" `<option>` had no `value`. Not done:
  moving a clip / item to another track, overlapping MIDI items, a gain handle on the canvas, per-clip pitch / rate.
- **Effect chain (Ableton-style) + layout** (`fxchain.ts`, `FxPanel.tsx`, **Shift+F**, the *FX* button on every track row / mixer strip).
  `Track.chain?: FxDevice[]` replaces the old fixed insert preset: an ordered list of devices (EQ, compressor, drive, filter, chorus,
  phaser, delay, reverb, widener, auto-filter), each with `on` (bypass) and parameter values `p`, defined by `FX_DEFS` (add a device =
  one entry there + a `case` in `buildDevice`). The strip is `voice / song clips -> duck -> chain in order -> channel -> sends`; the
  **EQ is a device too** (it is the strip's own 8-band filter block, edited in the EQ tab, wired wherever the "eq" device sits, so
  EQ-before-compressor vs after is a drag away). No `chain` = derived by `chainOf` from the legacy `fx` preset + a trailing EQ with
  stable negative ids; the first edit materialises it (`store.chainFor`; all `store.*Device` methods map the UI's id to a position
  first). `Engine.applyChain` rebuilds the wiring only when the active ids / types / order change (bypass = left out) and otherwise
  just pushes parameter values (`Built.set`), so sliders never glitch. Reordering is ◀ ▶ buttons (no drag yet).
  **Layout**: the piano roll (`.cp-editor.cp-full`) is an overlay covering the whole arrangement area (Esc / "Arrangement" returns); sound /
  mixer / FX remain bottom panels (`.cp-bottom`) that share height with the arrangement. The **track list is a Reaper-style panel**:
  every row is the same fixed height (the arrangement's lane height, `--lane`), two lines (name / eye / M / S, then sound / FX / open
  roll / edit sound / remove), and it is kept beside its lanes by `store.setLaneSync` (Arrange reports scroll + lane height, the list
  translates itself; wheel over the list scrolls the arrangement via `setScrollLanes`). Rows align with lanes only while the YouTube
  strip is closed. Selecting a track (click anywhere on its row) makes whichever panel is open show that track.
- **Show-off follows the arrangement + stays light**: songs get their own band under the notes (one row per song track in arrangement order, `songs` in `Showcase.tsx`), each *clip* drawn where the arrangement puts it with its trim, gain and fades (`clipsOf` + `withCrossfades`), never superimposed on the notes; the loudness that feeds the grade / sparks comes from the clip under the playhead. Entering / leaving the view no longer rewinds (it pauses where the playhead is). **Perf rule**: the backdrop, glows, soft-light wash and vignette are painted into 1/5-resolution canvases (~16x/s) and stretched with one `drawImage` each; the main canvas is capped at 1.5 dpr and ~2.4 MP, particles at 650. Reason: nine full-screen composites per frame starved the main thread, which also runs the scheduler (`setInterval`, `LOOKAHEAD` is now 0.35 s) and Tone's `GrainPlayer` (songs whose BPM differs from the project's), so the music stuttered. Keep new full-screen effects out of the per-frame path.
- **Right-click menus** (`ContextMenu.tsx`, `menus.ts`): `store.contextMenu(x, y, trackId, pre)` is registered by `Composer.tsx` (`openTrackMenu`, which appends the track items: rename, duplicate track, mute / solo / hide, move up / down, roll, FX chain, remove); the track rows call it directly and `Arrange.tsx`'s `ctx` (right-button pointerdown is ignored in `down`) selects what is under the pointer and passes clip / item items built by `menus.ts` (`audioClipMenu`, `midiItemMenu`). Audio ops live in the store: `chopClips(t, ids, step, spread)` cuts at every multiple of `step` ticks and, with `spread` > 1, deals the pieces alternately over that many tracks; `sendClips` moves / copies clips to a new track or to another audio track with the same `audio.key`; `duplicateTrack` / `cloneTrack` copy a track and share its decoded `audioData` (both tracks reload the same IndexedDB file by key). These track-creating ops are not undo steps (`restore` is index-based), so move clips back by hand. Don't name menu classes `cp-menu*`: the Open / Export dropdown owns them (menu styles are `cp-ctx*`).
- **Instrument slot, moving MIDI between tracks, drum rack (GM pads)**: `store.setInstrument(id, kind, preset)` (track row select and the *Instrument*
  card at the head of the FX chain) sets the instrument; the engine builds a voice only when `kind !== "none"` and drops it when it is
  removed. MIDI items are dragged between lanes the same way as clips (`store.moveItemsTo`, items carry their notes, refused when it would
  overlap an item on the destination). The empty project works because `store.track` falls back to `EMPTY_TRACK` (hidden, so every
  editor shows its nothing-here state). **Drums are a rack of pads** (`Track.pads?: Pad[]`, default `GM_PADS`, the General MIDI percussion
  map, channel 10: kick 36, rim 37, snare 38, clap 39, closed hat 42, pedal hat 44, open hat 46, toms 41-50, crash 49 / 57, ride 51, kick 2 35,
  electric snare 40): a pad is `{note, name, sound, tune?, level?, decay?}` and `sound` is one of eight voices (`DrumSound`); toms are one
  sound at several tunes. Voices (`drumVoice` in `instruments.ts`, `loadDrumKit` in `drumsampler.ts`) resolve `note -> pad -> sound` per hit
  (`setPads`), notes without a pad are silent but still get an "unmapped" roll row (`drumRowsOf`); `drumRows.list` (model.ts) is kept
  current by `Store.emit` for the active drum track and is what `rowCount` / `pitchOfRow` read. Edit pads in the roll dock *Drums* tab
  (*Pads* section); `Track.drums` tweaks are keyed by pad note. MusicXML export writes one percussion instrument per pad, import maps any
  GM number through `toDrumRow` (nearest pad for the ones we don't have). Keyboard-player drum keys keep using the eight base notes.
- **MIDI item model v2 (Reaper-like item properties)**: `Item` gained `name`, `src` (length of its *content*, absent = `len`), `loop` (repeat the
  content when `len > src`, on unless `false`) and `fit` (auto length: `len = src` = the notes' extent in whole bars, growing and shrinking).
  An item owns the notes inside `[tick, tick + len)` (`itemSpan` = `len`: nothing is reserved beyond the visible box, so other items can be placed right
  after you shrink one). Resizing never forgets notes: shortening goes through `store.resizeItem`, which parks the notes it no longer covers in `Item.hid`
  (ticks relative to the item, saved with it, copied / split / moved with it, undo-safe) and stretching takes back the ones that fit again; longer than the
  content (`src`) it repeats (`Engine.range` schedules the repeats, the arrangement draws them with dotted dividers and a ↻, a "(+n hidden)" tag shows parked
  notes). Dragging the right edge is free (turns `fit` off; hold **Ctrl** to extend with empty room, `src` grows with `len`, instead of looping); the left edge still stops at the first note. `migrateProject` converts the older "kept silent tail"
  items. `store.fitItems` keeps everything consistent: a note drawn past the end of the *selected* item with a free way extends that item
  (no new bar-sized item), auto-length items follow their notes. `splitItems` / `mergeItems` /
  `bakeLoops` bake repeats first (merge also bakes gain / fades into velocities and drops silent-tail notes, one undo step). **Item properties**: `ItemPanel.tsx`
  (F2 or right-click > Item properties opens it as a bottom panel, also the roll's *Items* tab): name, start bar, length, loop source, auto length, gain, fades,
  trim to notes, bake repeats, merge, split, duplicate. **Dragging items / clips between lanes**: the dragged thing is drawn in the lane under the pointer at its moved position (`drawMidi` / `drawAudio` take `only` / `skip` id sets), no lane highlight. **Ctrl+drag on empty lane space** draws an item (`drag.mode "draw"`, `store.addItemAt`), Ctrl-drag on an item copies.
  **Piano roll shows the whole track** (Reaper-style: no per-item scope, no dimming, no header chip; `store.scopeNotes()` just returns every note, `focusItems()` is only used for drawing loop repeats and thin boundary lines of selected items). A note drawn / moved / pasted outside every item makes the selected item that ends before it (else the nearest item before it) simply grow to hold it; a new bar-aligned item is made only when there is no item before it. FL Studio style editing in the roll: Ctrl+drag empty space = marquee (any tool), Ctrl+drag
  a note copies it, Ctrl+C / X / V paste at the playhead, Ctrl+B (and Ctrl+D) clone the selection after itself. **Play from**: toolbar toggle (`store.playFrom`,
  `engine.editTick`): "here" continues from the playhead; "marker" starts from the last clicked / seeked position and Stop returns there.
- **Free movement + track reorder**: in the roll and the arrangement `free(e, altOk)` (a closure helper next to `snapT` / `snap`) bypasses snapping while Alt is held, or Shift when it was *not* already down at pointer-down (Shift at the start is multi-select). Clip drags pass `altOk=false` because Alt at the start means "whole song", so there only Alt / Shift pressed mid-drag count. Track order: the grip in each row (`.cp-grip`, `startReorder` in `Composer.tsx`, pointer events so touch works) drags a row; the amber line is the drop slot; `store.moveTrack(id, to)` reorders `project.tracks` (not an undo step; ids don't change so the engine is untouched, the lanes, mixer and Alt+number follow the order). The Show-off view also reads imported songs' loudness from the waveform peaks (energy, mood, transient sparks), not just notes.
- **Audio dropouts**: `engine.ts` replaces Tone's default context with `latencyHint: "playback"` (bigger output buffer, ~100 ms more
  latency, far fewer underruns with many tracks); it must run before any Tone node exists, so never create Tone nodes at module load.
  Known costs still open: clips whose source bpm differs from the project tempo use `Tone.GrainPlayer`, which schedules grains from the
  main thread (stutters when the UI is busy; fix = pre-render stretched clips offline), and every track runs 8 EQ biquads + an FFT analyser
  even when flat. A newly imported file gets `bpm = project tempo` (rate 1, plain `Player`).
- **Keyboard player** (toolbar *Keys*, **Shift+K**; `keys.ts`, `KeysHud.tsx`): the computer keyboard plays the selected guitar / synth / bass /
  drum track. Notes **sound while the key is held** (polyphonic, so chords work): `Voice.hold(pitch, vel)` returns a release function
  (synth engine = amp / filter envelopes enter release, soundfont sampler = release ramp, Tone synths = `triggerAttack` / `triggerRelease`,
  drums = one-shot), `engine.noteOn` wraps it. Lower row Z S X D C V G B H N J M , L . ; / = C..E, upper row Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P
  one octave higher (`KEYS_MAP`); ← → shift the octave (`store.keys`). Drums: A kick, S snare, D clap, F hat, G open hat, H tom, J rim, K crash
  (`DRUM_KEYS`; Z X C V B N M , repeat them). Held pitches live in `store.held` (refcounted) and bump `store.heldRev`; the roll repaints on that
  (lit key + row tint, drum icons light up; every roll key is named in the gutter, and the reachable range (`reachLo`..+28) gets an amber edge bar + faint tint with the computer key's letter chip on each row) and `KeysHud` subscribes to it alone (`subscribeHeld`), so a key press
  re-renders nothing else; it names the chord (`chordName`, with slash bass). Keys release on key up / window blur / switching it off. While
  it is on, the mapped keys (incl. digits 2 3 5 6 7 9 0) don't trigger their usual shortcuts; Shift-chords still do. Not recorded into the roll.
- **Drum sound editor + drum sampler** (roll dock *Drums* tab, section "Drum sounds"; `Track.drums` = per-drum `DrumTweak` {tune st, decay x, level dB, cymbal `layers` / `spread`}, applied live via `Voice.setDrums`). Synth kits (`drumVoice` in `instruments.ts`) build cymbals as stacked metallic layers from cached pre-rendered buffers (Tone's MetalSynth stacks made fast hat rolls choppy: 6 oscillators per layer, 3-4 layers per hit). **Sampled kits** (`drumsampler.ts`): preset names TR-808 / Casio RZ1 / LM-2 / MFB-512 / Roland CR-8000 / **My Kit** pull the free smpldsnds drum-machine samples (manifest + one file per drum picked by `pickSamples`, cached with the Cache API like the guitars; offline = falls back to the synth Trap Kit) into a one-buffer-source-per-hit voice with the same tune / decay (can only shorten) / level / layers, and a closed hat chokes the open one. My Kit starts from the TR-808 and lets any drum be replaced by an audio file (`store.setDrumSample`, file in IndexedDB under `drumsample:<sha1>`, `Track.drumSamples`, pushed with `Voice.setDrumSamples`); exported project files don't carry those files yet.
- **Arrangement view = the main view; the piano roll is an editor panel over it** (`Arrange.tsx`; DAW roadmap phase 3). Layout of `.cp-main`:
  the arrangement fills it (every track a lane on one timeline, `.cp-arr-slot`) and ONE bottom panel can be open under it, sharing the
  height (it never covers the arrangement; the slot keeps at least 130 px, panels are capped at `100% - 140px`). Panels (`panel` state in
  `Composer.tsx`): **Piano roll** (`.cp-editor`: roll + velocity / bend / tab / chords / drums / song / EQ dock; toolbar button, **Shift+E**,
  or double-click a track item / clip; its top edge is a splitter, `edH`), **Sound** (`SynthEditor`, **Shift+I**, the track row's *Edit sound*;
  no piano roll) and **Mixer** (**Shift+M**). **Esc** closes whichever is open. The toolbar is context-sensitive: with only the arrangement
  showing it has transport, tempo / meter / bars, grid + snap, click / loop / follow and the three panel buttons; the draw / select / erase
  tools, note length, triplet, key / scale / lock and row zoom appear only while the piano roll is open (and not for audio / drums where
  they make no sense). The top app bar is deliberately slim (24 px controls on fine pointers). The editor is *always mounted* and hidden
  with `visibility` (not `display:none`), because the roll's scroller owns the shared horizontal view (`store.view` x / ppt) and
  `display:none` would reset `scrollLeft`; never conditionally render `RollCanvas`. Same architecture as the roll (closure state + rAF,
  repaints only when `store.version` / view / playhead change); the lane header is `GUTTER` wide so bar lines line up with the roll.
  Audio lanes draw clips (drag / trim / Alt-drag whole song / Shift multi-select, same rules as the roll). MIDI lanes draw *items* = notes
  grouped into phrases (`regionsOf`, a gap over a bar starts a new one): click selects the item's notes (and the track), drag moves them.
  Header buttons M / S / H. Wheel = scroll tracks, Shift+wheel = sideways, Ctrl+wheel = zoom (`store.view.zoomH`, registered by the roll),
  Alt+wheel = lane height. Clip drag maths is duplicated between `Arrange.tsx` and `RollCanvas.tsx` (candidate for a shared helper).
  Checked headless: import, split, move, play, open / close the editor.
- **Composing helpers**: key + scale in the project (`scales.ts`; the roll shades in-key rows and tints roots) with a
  **scale lock** (`store.lock`) that snaps drawn / moved / nudged notes to the scale; a **chord stamp**
  (`chords.ts`, `ChordPanel.tsx`: typed symbols like Em9 / F#m7b5 / A/C#, diatonic degree chips, block / strum /
  arpeggio / octave-bounce / scale-run styles, writes at the playhead then advances it); **drum grooves + hat rolls**
  (`DrumPanel.tsx`, patterns in `actions.ts`). Stamps are one undo step each. `buildChordNotes` is pure.
- **Henson-style sound**: per-track insert **FX** presets (`makeFx` in `instruments.ts`) and a **sidechain duck**
  (every drum-track kick schedules a gain dip on the track's `duck` gain node in `engine.range`). FX / duck ride in
  the sidecar.
- **Guitar / bass articulations** (`sampler.ts`): the sampled guitars and basses no longer go through smplr's
  `Soundfont` (it keeps each voice's source node private, so a note can't change pitch once started). `loadPitchVoice`
  fetches the same MusyngKite soundfont files (same cache) and plays each note as ONE buffer source with automated
  pitch, so these are continuous curves with no re-attack: **bend** (`Note.bend`, a `{t, semis}[]` curve; key **U** /
  Shift+U cycles `BEND_PRESETS` in `model.ts`: ½, 1, 1½, 2, bend + release, pre-bend + release), **vibrato**
  (`Note.vib`, key **W**) and **glide** (`Note.glide`, key G: one real slide into the next note, which is then not
  re-picked, see `isSlideTarget` in `engine.ts`). Voices opt in with `Voice.bendable`; synth voices ignore bends and
  vibrato and keep the old chromatic-staircase glide. Gotcha found in a real browser: Tone's wrapped context gives
  sources **no `detune`** (smplr guards for it too), so pitch is automated on `playbackRate`, where an
  `exponentialRampToValueAtTime` is exactly linear in cents. Saved in the XML as a standard `<bend>` (other programs)
  plus the exact curve in `<other-technical>fg-bend:t:semis,...</other-technical>` / `fg-vib`, and `<slide>` for glide.
  Guitar Pro import (`gp.ts`) maps alphaTab `bendPoints` (value = half-semitones, offset 0-60 along the note) and
  vibrato / palm mute onto these fields (untested against a real tab with bends). **Palm mute** (`Note.pm`, key **X**): a
  low-pass (900 Hz + velocity) and a short release in the sampler, a dot on the note in the roll, `fg-pm` in the XML. Not
  done yet: harmonics, multi-velocity samples. Dead notes are supported (see the Tab view below).
  **Bend tab** (`BendLane.tsx`, guitar / bass only): presets plus a lane sharing the roll's horizontal view; the first
  selected note gets draggable handles (click in the note adds a point, Alt-click / double-click a handle deletes it,
  pitch snaps to quarter tones, range 0-3 semitones, first point pinned to the note's start). It always *replaces*
  `note.bend` instead of editing the array, because undo snapshots (`store.clone`) copy notes shallowly and share it.
  Overdrive / Distortion guitars get a cabinet (85 Hz high-pass, 900 Hz bump, 5 kHz low-pass) in `guitarFx`.
  **Pluck realism** (`loadPitchVoice`, guitars + basses only, detected from the instrument name; piano / strings / brass keep the old path):
  +-3 cents / +-0.6 dB random per note (identical samples sound like a machine gun), velocity-dependent low-pass (the soundfont has one velocity
  layer: soft = darker), exponential note-off damping (0.12 s guitar / 0.2 s bass instead of a 0.3 s linear
  fade) and a same-pitch choke (replaying a pitch damps the previous note still ringing); a pick-click noise burst on the attack was tried and removed (annoying on every note). The cab for Overdrive / Distortion also has a 115 Hz thump
  and 2.6 kHz presence peak. **Legato + strum** (same file, constants `LEGATO_SEMIS` / `STRUM_GAP` ...): a new note within 3 semitones of one still ringing (any distance on a bass) damps it over 20 ms (same-string feel; chord tones, which start together, are exempt); guitar notes that start together are staggered ~9 ms each, low -> high (a down-strum, max 45 ms). Both are O(1) per note (a small Map, no extra nodes). **Sample kits**: `Track.kit` picks the soundfont (MusyngKite default | FluidR3_GM | FatBoy, `SOUND_KITS` in `instruments.ts`), cycled by the mixer strip's *Samples* button for any track whose preset uses samples (`usesSamples`); the engine voice key includes it so a change reloads the voice, and a kit that fails to download falls back to the default one. All by numbers, not auditioned: tune the constants at the top of `sampler.ts` by ear.
- **Tab view** (dock tab *Tab* on guitar / bass / synth tracks; `TabView.tsx` + `tab.ts` + `fretting.ts`): the track drawn as a
  Guitar Pro style score (staff + tab, or tab only) by alphaTab, fed with alphaTex that `buildTabText` generates from the notes, so it
  follows edits. Notes carry `str` / `fret` (1 = highest string, fret counted from the capo as in a printed tab) when they came from
  a Guitar Pro file; `positionsFor` uses them only while they still match the track's `tuning` (open-string MIDI, highest first) +
  `capo` and otherwise picks the nearest comfortable fret chord by chord, so changing the tuning in the tab bar re-fingers the
  tab instead of corrupting it. Rhythm is transcribed: simultaneous notes = one beat lasting to the next group (rest when shorter),
  lengths that are not one note value become tied pieces (`splitLength`, triplets and dots included), onsets snap to 10 ticks.
  **Dead notes** (`Note.dead`, `x` in the tab) and **grace notes** (`Note.grace`: `"before"` = acciaccatura, steals from the previous
  note; `"on"` = appoggiatura, steals from the next) are kept by the GP import (alphaTab already moves grace beats' playbackStart, so
  they are ordinary short notes in the roll) and written as `x.s` / `{gr}` / `{gr ob}` beats that take no room in the bar. Dead notes
  sound through `Voice.dead`: sampled guitar / bass = a dull muted pluck + band-passed noise scratch (`PitchVoice.dead` in
  `sampler.ts`), synths = a short noise tick, anything else a 30 ms quiet blip. Everything else plays exactly as before. Saved in
  the XML as `<string>/<fret>`, `<notehead>x</notehead>` + `fg-dead`, `fg-grace:before|on`; tuning / capo ride in the sidecar.
  Tuning and string count come from the tab itself (`Track.tuning` = the GP staff's strings, any count, e.g. 7-string; the tab bar's dropdown
  only overrides it). The tab is one horizontal line whose scroll follows the piano roll (`store.view`, mapped tick -> x through the beats'
  positions); wheel / drag on the tab drives the roll back through `store.view.scrollTo`.
  alphaTab leaves the tuning / capo header out of its horizontal layout, so `TabView` pins the open-string names (and capo) beside the tab
  itself (`placeNames`, from the tab staff's bounds). A stored position counts as valid when it matches the pitch modulo 12 (notes folded
  into the roll's range, e.g. a 5-string bass's low B, keep their string / fret). Checked end to end on real 6/7/8-string, Eb and drop-D files.
  The playhead is found through alphaTab's `boundsLookup` using `TabText.beats` (our own bar / beat index -> tick table, never
  alphaTab's tick clock); a click on a beat seeks. alphaTab runs without workers or player; its Bravura font is copied to
  `public/alphatab/font` by `scripts/copy-alphatab.mjs` (before `dev` / `build`, git-ignored). Limits: the tab shares the project's one
  tempo / meter (a tab with changing time signatures draws on the first one, as the roll does); drums have no tab; harmonics and
  other GP effects we don't import aren't drawn. Checked headless against a Gp7Exporter-made file (tuning, capo, bend, dead, grace,
  triplets) and the exact positions round-trip.
- **Keyboard note editing** (`Composer.tsx` key handler + `actions.ts`): arrows move the selection by grid / semitone (Shift = bar /
  octave, Alt+← → = a quarter grid), **Ctrl+← →** selects the previous / next note (from the playhead when nothing is selected,
  Shift extends; `selectStep`), **Ctrl+↑ ↓** walks through the notes of a chord (`selectVertical`), `[ ]` resize (Shift = fine,
  Alt = move the start with the end fixed, `moveStart`). The roll scrolls to keep the note on screen (`store.view.reveal`, set by
  `RollCanvas` via `store.setReveal`). Pressing on the roll blurs any focused toolbar control so sliders / selects don't eat the
  arrows, and a focused range input keeps its own arrows. Hit testing: the right ~40 % of a short note (max `EDGE` px) plus
  `EDGE_OUT` px past its end resize it, and rows thinner than 12 px accept 3 px of vertical slack.
- **Vertical zoom** (toolbar: shorter rows / **Fit** / taller rows, key **Z**, Alt+wheel): row height is closure state in `RollCanvas.tsx` (5-48 px;
  drums / audio rows are fixed), reached from the toolbar through `store.view.rows` (registered by `store.setRowControls`). Fit sizes the
  rows so the pitch range of the selected notes (else all notes; an empty track shows C3-C5) fills the roll.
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
  swing < 0.01, 0 flashes/s). **Mood + grading**: `mood` (weighted note onsets per second from half a bar back to a bar ahead, log-scaled) and `bright` (mean pitch) are smoothed over seconds and drive a hue ramp (calm blue -> violet -> magenta -> hot orange-red), saturation / lightness, a horizon glow, a soft-light wash, a vignette that opens up when busy, and the particle budget: sparks (more and faster when dense), trails off sounding notes, ambient dust motes and big soft bokeh in the grade colour (sine fade-in/out so nothing pops); a small word (Calm / Flowing / Driving / Intense) shows under the title. Everything that changes colour or brightness is low-passed, so the flicker rule below still holds.
Keep it that way when tweaking visuals; the exit button (top-right, or Esc) comes back on mouse move. It is **portalled to
  `document.body`**: rendered inside `.cp` it inherited the Composer's compact button styles and broke. Hidden
  tracks stay hidden and muted ones dim. Editing keys are inert while it is up (see `showRef` in `Composer.tsx`).
- **Copy / paste**: in the roll Ctrl+C / X / V work on notes (`actions.ts`; the clipboard drops `Note.item` so the landing item owns the notes). With the arrangement as the last thing clicked (`store.arrFocus`) or clips selected they work on audio clips and MIDI items with their notes (`store.copyArrangement` / `pasteArrangement`, `arrClipboard`; paste goes to the playhead on the active track, one undo step). `fitItems` re-resolves a note's owner when it ends up outside its item, and only extends the item being edited when the note starts less than a bar past its end (otherwise a new item).
- **Loop region** (`store.loopRange`, set by Shift+drag on the arrangement ruler, Shift+click clears; not saved in the project): while Loop is on, `Engine.bounds()` makes the transport cycle through it (`play` starts inside it, `pump` wraps to its start, `tick` wraps by its length); drawn as an amber band on the ruler / lanes (grey when Loop is off).
- **Bounce to WAV** (Export > Audio mix, `Engine.bounce` + `bounceWav` in `session.ts`): plays the project once from the start in real time (loop off, 2.5 s tail so reverb / delay aren't cut) and captures the limiter's output with a tiny AudioWorklet (`fg-rec`, from a Blob URL; Tone's wrapped context has no ScriptProcessor), then writes a 16-bit stereo WAV. A global job (`kind: "bounce"`) shows progress / Cancel in the status bar. Not an offline render, so it takes as long as the song. Gotcha fixed: `Engine.tick()` used to wrap a slightly negative position (the 50 ms anchor lead after Play) to the END of the project, which threw the followed view there for a frame (the "flash on play"); it only wraps after a real loop wrap now (`wrapped`).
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
  roll does (`store.drawn`). It appears under instrument tracks; the EQ is its own dock tab on every track.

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
- `engine.ts` — Tone channel strip per track (voice only when the track has an instrument; every strip has the EQ filter chain + analyser) and a
  look-ahead scheduler on `setInterval` (works in background tabs). It reads `store.project` live every pump, so
  edits during playback just work. Songs are (re)started with `startSongs` whenever playback is anchored.
  `instruments.ts` — presets.
- `RollCanvas.tsx` follows the Looper's architecture: closure state in one `useEffect`, a rAF loop that repaints a
  viewport-sized canvas only when dirty, native scroller + empty spacer for scrolling, CSS-transform playhead. Don't
  put per-frame values in React state. `actions.ts` holds the editing commands the keyboard handler calls.
- **Canvas flicker gotcha** (fixed in every canvas: roll, arrangement, velocity, bend, EQ, Show-off): assigning `cv.width` /
  `cv.height` clears the canvas, and a `ResizeObserver` callback runs after this frame's rAF but *before paint*, so a
  `resize()` that only marks the canvas dirty paints one blank frame (strobing while the editor splitter drags, flashes when
  panels open). `resize()` must return early when the size is unchanged and otherwise redraw synchronously. Second cause: any
  function prop in a canvas component's effect deps must be stable (`useCallback`); an inline `onOpen` arrow re-ran
  `Arrange`'s whole effect on every Composer render (canvas cleared, lane height / scroll reset, drags dropped).
- Browsers need a gesture before audio starts: pointer handlers and `play()` call `engine.unlock()`.
- Layout gotcha: `<input type="range">` has a wide intrinsic size; inside a grid it must sit in a `minmax(0, 1fr)`
  column or it stretches the whole sidebar row (this pushed the M/S/eye buttons off-screen once).
- To check UI visually, Playwright + Chromium work headless against `npm run dev` (launch with `--disable-gpu`; a
  synthetic WAV can be imported through the file input). Keep such tooling outside the repo.
- Not built yet (planned): a 6-stem model (separate guitar / piano), self-hosting the stem model, `.mxl` export with embedded
  audio, MIDI import, Guitar Pro tempo / meter maps.

## Hosting (GitHub Pages)

`.github/workflows/deploy.yml` builds and publishes on every push to `master` / `main`. It sets `STATIC_EXPORT=1` (static
export to `out/`, trailing slashes) and `NEXT_PUBLIC_BASE_PATH=/<repo>`; local dev leaves both unset. So:

- Nothing server-only (route handlers using the request, server actions, headers, default `next/image` loader).
- Any URL built by hand for a file in `public/` must start with `process.env.NEXT_PUBLIC_BASE_PATH ?? ""`
  (`next/link` adds it itself).
- To build it locally in Git Bash, prefix `MSYS_NO_PATHCONV=1` or the leading `/` is turned into a Windows path.
- SEO: each page's `metadata` comes from `pageMetadata()` in `lib/seo.ts` (title, description, canonical, link preview with
  `public/og.png`); the public address is `SITE_URL` there. A new route also goes in `app/sitemap.ts`. The Composer's
  loading screen is its only pre-rendered text.
- `README.md` is the public page of the repository (author: Claude, simple English); update it with feature changes.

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
