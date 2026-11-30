import type { Metadata } from "next";
import Link from "next/link";
import { pageMetadata } from "@/lib/seo";
import "./landing.css";

export const metadata: Metadata = pageMetadata(
  "/",
  "Fifth Guitar: Free Online Practice Tools for Guitarists",
  "Free browser tools for guitarists: loop and slow down YouTube videos, and write riffs in a piano roll with tab view. No sign-up.",
);

const tools = [
  {
    href: "/looper",
    title: "Practice Looper",
    blurb:
      "Paste a YouTube link, loop any A/B section, slow it down, and practice along with a beat grid and metronome.",
    status: "Available",
  },
  // Fretboard Trainer is switched off for now. To bring it back, uncomment this and rename app/_fretboard to app/fretboard.
  // {
  //   href: "/fretboard",
  //   title: "Fretboard Trainer",
  //   blurb:
  //     "Get a note, find it on the neck. Restrict practice to any string range, force a single string, or narrow the fret range.",
  //   status: "Available",
  // },
  {
    href: "/composer",
    title: "Composer",
    blurb:
      "A fast piano-roll sketchpad with guitars, synths, bass and drums ready to go. Write riffs and arrangements in seconds.",
    status: "Available",
  },
];

export default function Home() {
  return (
    <main className="landing">
      <section className="hero">
        <h1>Fifth Guitar</h1>
        <p className="tagline">Practice tools for guitarists, built around the songs you actually want to learn.</p>
      </section>

      <section className="tools">
        {tools.map((tool) => (
          <Link key={tool.href} href={tool.href} className="tool-card">
            <div className="tool-card-head">
              <h2>{tool.title}</h2>
              <span className="badge">{tool.status}</span>
            </div>
            <p>{tool.blurb}</p>
          </Link>
        ))}
        <div className="tool-card tool-card-placeholder">
          <p>More practice tools are on the way.</p>
        </div>
      </section>
    </main>
  );
}
