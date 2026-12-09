# 🎸 Fifth Guitar

Free tools for guitarists that run in your web browser. No account and no sign-up.

**🌐 Open it: <https://peterstarr08.github.io/fifthguitar/>**

**✍️ Author: Claude** (the AI model made by Anthropic)

## 🔁 Practice Looper

**What it is for:** learning a part of a song from a YouTube video.

Paste a YouTube link, then:

| Feature | Why you would use it |
| --- | --- |
| 🅰️🅱️ A/B loop | Repeat only the part you are learning |
| 🐢 Speed control (0.25× to 2×) | Slow a fast part down, then bring it back up |
| 🥁 Beat grid and metronome | See and hear where each beat falls |
| 🔍 Zoom | Set the loop points more exactly |
| 📍 Marker | Click the timeline, then press `J` to jump back there |

## 🎼 Composer

**What it is for:** writing down and trying out your own music ideas.

| Feature | Why you would use it |
| --- | --- |
| 🎹 Piano roll | Draw and edit notes |
| 🎚️ Tracks | Layer guitar, bass, synth, drums and audio |
| 🎸 Bends, vibrato, slides, palm mute | Make guitar lines sound played, not typed |
| 📜 Tab view | Read your notes as guitar tab |
| 🧩 Chords, scales and drum grooves | Get a starting point quickly |
| 🎵 Audio import and tempo detection | Write along with a recording |
| ✂️ Stem splitting | Split a song into drums, bass, vocals and the rest |
| 🎛️ Rig for every track | Like a guitar multi-effects unit: the instrument makes a clean sound, then a chain of blocks (EQ, amp, cabinet, drive, compressor, chorus, delay, reverb and more) shapes it. Drag blocks to change their order, turn them with dials, save your own presets in the browser, or export and import them |
| 🎚️ Mixer | Balance the tracks: level, pan, mute and solo |
| 🎸 Natural pick attack | Softer, more natural note starts for guitar and bass (hammer-ons and slurs from a tab play without a pick) |
| 📂 Guitar Pro import | Open `.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx` and `.gp7` files |
| 💾 Save and export | MusicXML project, MIDI file or WAV audio |
| ✨ Show off | Full-screen view of your piece, made for recording a video |
| 🎬 Video export | The Show off picture with sound, as a video: vertical for phones, landscape for YouTube, square and more. Pick the bars or times you want |

## 📄 Tab Editor

**What it is for:** writing, reading and fixing guitar tabs, like in Guitar Pro. It works on phones.

| Feature | Why you would use it |
| --- | --- |
| 🔢 Type fret numbers | Write a tab quickly, with standard notation drawn next to it |
| 📱 On-screen keypad | Fret numbers, piano keys or drum pads, so a phone is enough |
| 🎸 Techniques | Bends, slides, hammer-ons, vibrato, palm mute, harmonics, tapping, strumming and more |
| 🎼 Bars | Time signature, key, tempo changes, repeats, endings and sections |
| 🎚️ Tracks | Guitar, bass, drums, piano and other instruments, each with volume, pan, mute and solo |
| 🎯 Tunings | Other tunings, 7 and 8 strings, capo |
| ▶️ Playback | Loop a part, slow it down, play with a metronome |
| 📂 Open | Guitar Pro 3 to 8 (`.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp`) and MusicXML |
| 💾 Save and export | `.gp` (Guitar Pro 7 and 8), MIDI, or print |

It saves only the new `.gp` format. If you open an older file, keep the original too. Some things in a Guitar Pro file
may not be shown or editable here.

Press `?` inside any tool to see its shortcuts.

## 📝 Good to know

- 🌐 YouTube videos and some instrument sounds need an internet connection.
- ⬇️ Stem splitting downloads about 170 MB the first time. It is slow if your browser cannot use the graphics card.
- 🗂️ The Composer autosaves in your browser. Use **Save** to keep a file of your own, because clearing browser data deletes the autosave.
- 💻 The Composer is easiest to use on a computer.
- 🎨 Pick a theme in **Look** (six dark themes, button style, corners, density and glow). It is saved in your browser.
- 🎧 The Tab Editor also autosaves in your browser. Its instrument sounds are simple.

## 🛠️ Run it on your computer

You need [Node.js](https://nodejs.org) 20.9 or newer.

```bash
npm install
npm run dev
```

Then open <http://localhost:3000>. On Windows you can also double-click `start.bat`.

📱 To try it on a phone, connect it to the same Wi-Fi and open the `Network` address that the terminal prints.
