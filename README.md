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
| 🎛️ Mixer, EQ and effects | Shape the sound |
| 📂 Guitar Pro import | Open `.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx` and `.gp7` files |
| 💾 Save and export | MusicXML project, MIDI file or WAV audio |
| ✨ Show off | Full-screen view of your piece, made for recording a video |

Press `?` inside either tool to see its shortcuts.

## 📝 Good to know

- 🌐 YouTube videos and some instrument sounds need an internet connection.
- ⬇️ Stem splitting downloads about 170 MB the first time. It is slow if your browser cannot use the graphics card.
- 🗂️ The Composer autosaves in your browser. Use **Save** to keep a file of your own, because clearing browser data deletes the autosave.
- 💻 The Composer is easiest to use on a computer.

## 🛠️ Run it on your computer

You need [Node.js](https://nodejs.org) 20.9 or newer.

```bash
npm install
npm run dev
```

Then open <http://localhost:3000>. On Windows you can also double-click `start.bat`.

📱 To try it on a phone, connect it to the same Wi-Fi and open the `Network` address that the terminal prints.

## 🚀 Put it online with GitHub Pages

1. Create a **public** repository on GitHub and push this code to it.
2. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Open the **Actions** tab. If the first run failed because step 2 was not done yet, run it again.

The site will be at <https://peterstarr08.github.io/fifthguitar/>. Every push to `master` or `main` updates it.
