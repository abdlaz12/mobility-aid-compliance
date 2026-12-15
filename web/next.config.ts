import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import path from "node:path";

// When the website has been built into public/ (node scripts/build-single.mjs), this server also serves it:
// the pages of the website all answer with its index.html and the website's own router takes over.
// Without that build nothing changes. Next's own older pages stay under /dashboard/...
const SPA = ["/", "/login", "/dashboard", "/alerts/:id", "/reports", "/patients/:id", "/home", "/account", "/admin/:path*"];
const hasWebsite = existsSync(path.join(process.cwd(), "public", "index.html"));

const nextConfig: NextConfig = {
  // The test runner builds into its own folder so it never disturbs a running dev server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async rewrites() {
    return { beforeFiles: hasWebsite ? SPA.map((source) => ({ source, destination: "/index.html" })) : [], afterFiles: [], fallback: [] };
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
