import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  // The app imports relay's shared packages (../../packages) as plain ES modules.
  outputFileTracingRoot: path.join(__dirname, "../.."),
  turbopack: { root: path.join(__dirname, "../..") },
  // Headless Chromium for cloud pictures (lib/pictures.ts): loaded from node_modules at
  // runtime, with its compressed browser binary shipped alongside the functions that use it.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  outputFileTracingIncludes: {
    "/api/queues/pictures": ["./node_modules/@sparticuz/chromium/bin/**", "./fonts/**"],
    "/api/projects/\\[id\\]/snapshots/\\[sid\\]/picture": ["./node_modules/@sparticuz/chromium/bin/**", "./fonts/**"],
  },
  async headers() {
    return [
      // The Connect popup hands out capture tokens: never inside another site's frame.
      { source: "/capture/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      // The toolbar script is loaded by other websites; keep it fresh.
      { source: "/relay.js", headers: [{ key: "Cache-Control", value: "public, max-age=300" }] },
    ];
  },
};

export default config;
