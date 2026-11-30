import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Looper from "@/components/looper/Looper";

export const metadata: Metadata = pageMetadata(
  "/looper/",
  "YouTube Guitar Looper: Slow Down and Loop Any Section | Fifth Guitar",
  "Loop any part of a YouTube video, slow it down and practise with a beat grid and metronome. Free, in your browser.",
);

export default function LooperPage() {
  return <Looper />;
}
