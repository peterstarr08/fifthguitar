import type { Metadata } from "next";
import UiLab from "@/components/uilab/UiLab";

// Development-only style playground for the Composer's look: not linked, not in the sitemap, empty in production builds.
export const metadata: Metadata = { title: "UI style lab", robots: { index: false, follow: false } };

export default function UiLabPage() {
  if (process.env.NODE_ENV === "production") return <p style={{ padding: 24 }}>Development only.</p>;
  return <UiLab />;
}
