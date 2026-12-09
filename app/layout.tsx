import type { Metadata } from "next";
import { Barlow, Barlow_Condensed } from "next/font/google";
import { pageMetadata } from "@/lib/seo";
import "./globals.css";
import "./themes.css";
import { DEFAULT_LOOK, LOOK_BOOT_SCRIPT } from "@/lib/look";

const barlow = Barlow({
  variable: "--font-barlow",
  weight: ["400", "500", "600"],
  subsets: ["latin"],
});

const barlowCondensed = Barlow_Condensed({
  variable: "--font-barlow-condensed",
  weight: ["600"],
  subsets: ["latin"],
});

export const metadata: Metadata = pageMetadata(
  "/",
  "Fifth Guitar: Free Online Practice Tools for Guitarists",
  "Free browser tools for guitarists: loop and slow down YouTube videos, and write riffs in a piano roll with tab view. No sign-up.",
);

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-* = the default look; LOOK_BOOT_SCRIPT swaps in the saved one before paint (hence suppressHydrationWarning)
    <html
      lang="en"
      className={`${barlow.variable} ${barlowCondensed.variable}`}
      data-theme={DEFAULT_LOOK.theme}
      data-btn={DEFAULT_LOOK.btn}
      data-radius={DEFAULT_LOOK.radius}
      data-density={DEFAULT_LOOK.density}
      data-glow={DEFAULT_LOOK.glow}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOOK_BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
