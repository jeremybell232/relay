// What the toolbar's capture (client/relay.js) keeps from a page's form fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { launchChrome, chromePath, REPO } from "./helpers.js";

test("capture keeps typed field values but never a password, even one written in the HTML", { skip: !chromePath && "no Chrome installed" }, async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><body><form>
      <input name="email" value="from-html@example.com">
      <input type="password" name="pw" value="hunter2-in-html">
      <textarea name="note"></textarea>
    </form></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.eval(() => {
      document.querySelector("[name=email]").value = "typed@example.com";
      document.querySelector("[name=pw]").value = "typed-secret";
      document.querySelector("textarea").value = "a note";
    });
    await page.eval(new Function("src", "eval(src)"), await fs.readFile(path.join(REPO, "client/relay.js"), "utf8"));
    const html = await page.eval(() => window.relay.capture());
    assert.match(html, /value="typed@example\.com"/);
    assert.match(html, /<textarea name="note">a note<\/textarea>/);
    assert.doesNotMatch(html, /hunter2|typed-secret/);
    assert.match(html, /<input type="password" name="pw">/);
  } finally {
    await chrome.close();
    server.close();
  }
});
