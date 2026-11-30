import type { Metadata } from "next";
import { Barlow, Barlow_Condensed } from "next/font/google";
import { pageMetadata } from "@/lib/seo";
import "./globals.css";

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
    <html lang="en" className={`${barlow.variable} ${barlowCondensed.variable}`}>
      <body>{children}</body>
    </html>
  );
}
