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
};

export default config;
