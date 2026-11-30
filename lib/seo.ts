import type { Metadata } from "next";

/** Where the site is published. Change it here if the repository or domain changes. */
export const SITE_URL = "https://peterstarr08.github.io/fifthguitar";

/**
 * Title, description, canonical address and link-preview tags for one page. `path` starts and ends with "/".
 * Every page sets the whole set, because Next.js replaces (does not merge) a parent's `openGraph`.
 */
export function pageMetadata(path: string, title: string, description: string): Metadata {
  const url = SITE_URL + path;
  const image = { url: `${SITE_URL}/og.png`, width: 1200, height: 630, alt: "Fifth Guitar: free tools for guitarists" };
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Fifth Guitar", url, title, description, images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
  };
}
