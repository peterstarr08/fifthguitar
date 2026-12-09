// Builds samples/dead-notes.gp: a test tab full of dead (x) notes for auditioning them in the Composer or the Tab Editor.
//   node scripts/make-dead-sample.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import * as at from "@coderline/alphatab";

// alphaTex: `x.S` is a dead note on string S (1 = high e ... 6 = low E); `0.6` an open low E; `{d}` etc. omitted for clarity.
const tex = `
\\title "Dead note test"
\\subtitle "x = dead note"
\\tempo 100
\\tuning E4 B3 G3 D3 A2 E2
\\instrument 27
.
\\section "1  Chug: open E, x, open E, x"
0.6.8 x.6.8 0.6.8 x.6.8 3.6.8 x.6.8 5.6.8 x.5.8 |
\\section "2  Funk scratches (16ths)"
0.2.16 x.2.16 x.2.16 3.2.16 x.2.16 0.2.16 x.2.16 x.2.16 0.2.16 x.2.16 x.2.16 3.2.16 x.2.16 0.2.16 x.2.16 x.2.16 |
\\section "3  Dead chord rake (x on 4 strings), then the same chord open"
(x.6 x.5 x.4 x.3).4 (x.6 x.5 x.4 x.3).4 (0.6 2.5 2.4 1.3).2 |
\\section "4  Single dead note between pitched notes (slow, to hear the sound)"
5.3.4 x.3.4 5.3.4 x.3.4 |
\\section "5  Metal gallop: palm-muted E with x"
0.6.8 0.6.16 x.6.16 0.6.8 0.6.16 x.6.16 0.6.8 0.6.16 x.6.16 0.6.8 x.6.8 |
`;

const settings = new at.Settings();
const score = at.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(tex), settings);
const bytes = new at.exporter.Gp7Exporter().export(score, settings);
mkdirSync("samples", { recursive: true });
writeFileSync("samples/dead-notes.gp", bytes);
console.log("samples/dead-notes.gp", bytes.length, "bytes,", score.masterBars.length, "bars");
