import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import ComposerLoader from "@/components/composer/ComposerLoader";

export const metadata: Metadata = pageMetadata(
  "/composer/",
  "Online Piano Roll for Guitarists with Tab View | Fifth Guitar",
  "Write riffs in a free online piano roll with guitar, bass, synth and drum tracks, tab view, mixer and Guitar Pro import.",
);

export default function ComposerPage() {
  return <ComposerLoader />;
}
