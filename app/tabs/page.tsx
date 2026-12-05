import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import TabEditorLoader from "@/components/tabs/TabEditorLoader";

export const metadata: Metadata = pageMetadata(
  "/tabs/",
  "Free Online Guitar Tab Editor: Open and Save Guitar Pro Files | Fifth Guitar",
  "Write and play guitar, bass, drum and keyboard tabs in your browser. Opens Guitar Pro 3 to 8, saves .gp, works on phones.",
);

export default function TabsPage() {
  return <TabEditorLoader />;
}
