import type { Metadata } from "next";
import Looper from "@/components/looper/Looper";

export const metadata: Metadata = {
  title: "Practice Looper — Fifth Guitar",
  description: "Loop, slow down, and practice along with any YouTube video.",
};

export default function LooperPage() {
  return <Looper />;
}
