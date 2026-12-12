import { test } from "node:test";
import assert from "node:assert/strict";
import { thumbOf } from "../lib/project-thumb.ts";

const sha = (c) => c.repeat(64);
const snap = (id, w, h, full, pic = sha("a")) => ({ id, picture_sha: pic, meta: { viewport: { w, h }, pageHeight: full, preview: { w, h: full } } });
const state = (placed, pages = { p1: { id: "p1", sortKey: "a" } }) => ({
  pages,
  placements: Object.fromEntries(placed.map(([id, x, y, pageId = "p1"]) => [id, { id, x, y, pageId }])),
});

test("pictures are addressed by their hash, and tall pages cropped to the screen", () => {
  const t = thumbOf("proj", state([["one", 0, 0], ["two", 1400, 0]]), [snap("one", 1280, 800, 12000), snap("two", 1280, 800, 800)]);
  assert.equal(t.items.length, 1);
  assert.equal(t.items[0].src, `/api/projects/proj/pictures/one?v=${"a".repeat(12)}`);
  assert.deepEqual([t.w, t.h], [1280, 800]);
});

test("phones sit side by side, left to right", () => {
  const ids = ["c", "a", "b"];
  const t = thumbOf("proj", state([["c", 1000, 0], ["a", 0, 10], ["b", 500, 0]]), ids.map((id) => snap(id, 390, 844, 844)));
  assert.deepEqual(t.items.map((i) => i.src.split("/").pop()[0]), ["a", "b", "c"]);
  assert.ok(t.items[1].x >= 390 && t.items[2].x >= t.items[1].x + 390);
});

test("the first page with frames is used; frames with a picture come first; none is null", () => {
  const pages = { p1: { id: "p1", sortKey: "a" }, p2: { id: "p2", sortKey: "b" } };
  const t = thumbOf("proj", state([["blank", 0, 0, "p2"], ["pic", 0, 2000, "p2"]], pages), [snap("blank", 1280, 800, 800, null), snap("pic", 1280, 800, 800)]);
  assert.match(t.items[0].src, /pic/);
  assert.equal(thumbOf("proj", state([], pages), []), null);
});
