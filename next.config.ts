import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  experimental: {
    // Der Build-Cache über Neustarts hinweg führte nach jedem Neustart des Dev-Servers
    // zu einer Endlos-Neuladeschleife im offenen Tab.
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
