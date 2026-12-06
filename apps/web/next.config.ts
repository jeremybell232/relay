import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  // The app imports relay's shared packages (../../packages) as plain ES modules.
  outputFileTracingRoot: path.join(__dirname, "../.."),
  turbopack: { root: path.join(__dirname, "../..") },
};

export default config;
