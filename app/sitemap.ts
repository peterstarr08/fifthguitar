import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export const dynamic = "force-static"; // required by the static export

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/looper/", "/composer/", "/tabs/"].map((path) => ({ url: SITE_URL + path }));
}
