import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev badge floats over the bottom of the Composer's track list and animates on every rebuild / Fast Refresh.
  // Compile and runtime errors still show up.
  devIndicators: false,
};

export default nextConfig;
