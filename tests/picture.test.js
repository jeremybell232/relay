// Pictures of snapshots (packages/server/src/picture.js), as relay cloud takes them:
// from the page's HTML, with nothing loaded from anywhere and no scripts run.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { launchChrome, chromePath } from "./helpers.js";
import { takePicture } from "../packages/server/src/picture.js";

test("a picture from HTML: full height, offline, no scripts", { skip: !chromePath && "no Chrome installed" }, async () => {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests++;
    res.end("x");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const elsewhere = `http://127.0.0.1:${server.address().port}`;
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    const html = `<!doctype html><html><head><link rel="stylesheet" href="${elsewhere}/a.css"></head>
      <body style="margin:0;background:rgb(255,0,0)">
        <div style="height:1500px;background:rgb(0,0,255)"></div>
        <img src="${elsewhere}/b.png">
        <script>document.body.style.background = "lime"; fetch("${elsewhere}/c")</script>
      </body></html>`;
    const pic = await takePicture(page.cdp, { html, meta: { viewport: { w: 800, h: 600 } } });
    assert.equal(pic.w, 800);
    assert.ok(pic.h >= 1500 && pic.h < 1600, `height ${pic.h}`);
    assert.equal(pic.data.subarray(0, 4).toString(), "RIFF");
    assert.equal(pic.data.subarray(8, 12).toString(), "WEBP");
    assert.equal(requests, 0, "nothing should be fetched");
    // The script didn't run: the page is as captured.
    assert.equal(await page.eval(() => getComputedStyle(document.body).backgroundColor), "rgb(255, 0, 0)");
  } finally {
    await chrome.close();
    server.close();
  }
});
