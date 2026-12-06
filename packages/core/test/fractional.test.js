import { test } from "node:test";
import assert from "node:assert/strict";
import { keyBetween, keysBetween } from "../src/fractional.js";

test("keys sort between their neighbours", () => {
  let rand = 1;
  const rnd = () => ((rand = (rand * 16807) % 2147483647) / 2147483647);
  const keys = [keyBetween()];
  for (let i = 0; i < 3000; i++) {
    const at = Math.floor(rnd() * (keys.length + 1));
    const k = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
    if (at > 0) assert.ok(keys[at - 1] < k, `${keys[at - 1]} < ${k}`);
    if (at < keys.length) assert.ok(k < keys[at], `${k} < ${keys[at]}`);
    assert.ok(!k.endsWith("0"));
    keys.splice(at, 0, k);
  }
  assert.deepEqual([...keys].sort(), keys);
});

test("appending and prepending repeatedly stays short", () => {
  let k = keyBetween();
  for (let i = 0; i < 1000; i++) k = keyBetween(k, null);
  assert.ok(k.length < 200, k.length);
  let j = keyBetween();
  for (let i = 0; i < 1000; i++) j = keyBetween(null, j);
  assert.ok(j.length < 200);
});

test("keysBetween spreads keys and keeps them short", () => {
  const ks = keysBetween(null, null, 500);
  assert.equal(ks.length, 500);
  assert.deepEqual([...ks].sort(), ks);
  assert.ok(Math.max(...ks.map((k) => k.length)) <= 3);
  const inner = keysBetween("a", "b", 50);
  assert.ok(inner.every((k) => k > "a" && k < "b"));
});

test("refuses an empty range", () => {
  assert.throws(() => keyBetween("b", "a"));
  assert.throws(() => keyBetween("a", "a"));
});
