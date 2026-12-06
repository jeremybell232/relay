import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fontConfig } from "../lib/font-config.ts";

test("cloud pictures: our fonts are there, and common UI font names point at them", () => {
  const xml = fontConfig(["/tmp/fonts", "/var/task/apps/web/fonts"], "/tmp/fonts-cache");
  assert.match(xml, /<dir>\/var\/task\/apps\/web\/fonts<\/dir>/);
  const prefers = (name) => xml.match(new RegExp(`<family>${name}</family><prefer><family>([^<]+)</family>`))?.[1];
  assert.equal(prefers("system-ui"), "Inter");
  assert.equal(prefers("-apple-system"), "Inter");
  assert.equal(prefers("Segoe UI"), "Inter");
  assert.equal(prefers("ui-monospace"), "JetBrains Mono");
  assert.equal(prefers("Georgia"), "Noto Serif");
  assert.equal(prefers("Apple Color Emoji"), "Noto Emoji");
  for (const f of ["Inter.ttf", "Inter-Italic.ttf", "JetBrainsMono.ttf", "NotoSerif.ttf", "NotoSansSymbols.ttf", "NotoSansSymbols2.ttf", "NotoEmoji.ttf"])
    assert.ok(fs.existsSync(new URL(`../fonts/${f}`, import.meta.url)), f);
});
