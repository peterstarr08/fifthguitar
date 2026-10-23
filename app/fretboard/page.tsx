import type { Metadata } from "next";
import Fretboard from "@/components/fretboard/Fretboard";

export const metadata: Metadata = {
  title: "Fretboard Trainer — Fifth Guitar",
  description: "Find every note on the fretboard, restricted to whatever strings and frets you're drilling.",
};

export default function FretboardPage() {
  return <Fretboard />;
}
