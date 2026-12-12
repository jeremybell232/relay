import { test } from "node:test";
import assert from "node:assert/strict";
import { splitMentions, findMentions, validMentions } from "../src/index.js";

const sam = { id: "1", name: "Sam" };
const samLee = { id: "2", name: "Sam Lee" };
const ana = { id: "3", name: "Ana (Design)" };

test("tags are found by name: the longest wins, and an email address isn't one", () => {
  assert.deepEqual(splitMentions("Hi @Sam Lee, and @sam!", [sam, samLee]), ["Hi ", { text: "@Sam Lee", id: "2" }, ", and ", { text: "@sam", id: "1" }, "!"]);
  assert.deepEqual(splitMentions("me@sam.com @Samuel", [sam]), ["me@sam.com @Samuel"]);
  assert.deepEqual(splitMentions("(@Ana (Design))", [ana]), ["(", { text: "@Ana (Design)", id: "3" }, ")"]);
  assert.deepEqual(splitMentions("plain", undefined), ["plain"]);
});

test("who a comment tags: picked or typed in full, gone if their name is deleted, never a guess between namesakes", () => {
  assert.deepEqual(findMentions("@Sam Lee hi @Ana (Design)", [samLee], [sam, samLee, ana]), [samLee, ana]);
  assert.deepEqual(findMentions("no one now", [samLee], [samLee]), []);
  const twin = { id: "9", name: "Sam" };
  assert.deepEqual(findMentions("@Sam", [], [sam, twin]), []);
  assert.deepEqual(findMentions("@Sam", [twin], [sam, twin]), [twin]);
  assert.deepEqual(findMentions("@Sam and @Sam", [twin, sam], [sam, twin]), [twin, sam]);
});

test("mentions from a client are checked", () => {
  assert.equal(validMentions([sam]), true);
  for (const bad of ["x", [1], [{ id: "a b", name: "x" }], [{ id: "a", name: "" }], Array(21).fill(sam)]) assert.equal(validMentions(bad), false);
});
