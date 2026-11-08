import type { NextConfig } from "next";
import { buildSecurityHeaders } from "./lib/security-headers";
import { LEGACY_ADMIN_REDIRECTS } from "./features/admin/nav-groups";

const nextConfig: NextConfig = {
  output: "standalone",
  // Old flat /admin/* routes moved under group prefixes; Next carries the
  // query string over to the destination.
  async redirects() {
    return LEGACY_ADMIN_REDIRECTS.map(({ source, destination }) => ({
      source,
      destination,
      permanent: false,
    }));
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: buildSecurityHeaders({
          isDev: process.env.NODE_ENV !== "production",
        }),
      },
    ];
  },
};

export default nextConfig;
