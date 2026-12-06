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

test("a picture shows the page at rest: entrance animations and transitions finished", { skip: !chromePath && "no Chrome installed" }, async () => {
  const chrome = await launchChrome();
  try {
    const page = await chrome.newPage();
    const html = `<!doctype html><html><head><style>
      @keyframes enter { from { transform: translateY(300px); opacity: 0 } }
      .item { height: 40px; animation: enter 20s both; }
      .spin { width: 10px; height: 10px; animation: enter 1s infinite; }
    </style></head><body style="margin:0"><div class="item" id="a">One</div><div class="spin"></div></body></html>`;
    await takePicture(page.cdp, { html, meta: { viewport: { w: 800, h: 600 } } });
    const state = await page.eval(() => ({
      top: document.getElementById("a").getBoundingClientRect().top,
      opacity: getComputedStyle(document.getElementById("a")).opacity,
      plays: document.getAnimations().map((a) => a.playState).sort(),
    }));
    assert.equal(state.top, 0); // where the canvas outlines it, not 300px down
    assert.equal(state.opacity, "1");
    assert.deepEqual(state.plays, ["finished", "paused"]); // the endless one is stopped at its start
  } finally {
    await chrome.close();
  }
});
