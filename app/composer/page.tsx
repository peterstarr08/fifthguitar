import type { Metadata } from "next";
import ComposerLoader from "@/components/composer/ComposerLoader";

export const metadata: Metadata = {
  title: "Composer — Fifth Guitar",
  description: "A fast piano-roll sketchpad: guitars, synths, bass and drums ready to go.",
};

export default function ComposerPage() {
  return <ComposerLoader />;
}
