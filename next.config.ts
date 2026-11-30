import type { NextConfig } from "next";

// GitHub Pages only (set by .github/workflows/deploy.yml). Local dev and `npm start` leave both unset.
const staticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  // plain HTML / JS in out/, one folder per route
  ...(staticExport ? { output: "export" as const, trailingSlash: true } : {}),
  // the site lives under /<repository name>/ ; code that builds its own public/ URLs reads the same variable
  basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "",
  // The dev badge floats over the bottom of the Composer's track list and animates on every rebuild / Fast Refresh.
  // Compile and runtime errors still show up.
  devIndicators: false,
};

export default nextConfig;
