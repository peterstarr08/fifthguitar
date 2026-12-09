import type { Metadata } from "next";
import DeadTestLoader from "@/components/deadtest/DeadTestLoader";

// Development-only audition page for dead (x) notes: not linked anywhere, not in the sitemap, empty in production builds.
export const metadata: Metadata = { title: "Dead note tester", robots: { index: false, follow: false } };

export default function DeadTestPage() {
  if (process.env.NODE_ENV === "production") return <p style={{ padding: 24 }}>Development only.</p>;
  return <DeadTestLoader />;
}
