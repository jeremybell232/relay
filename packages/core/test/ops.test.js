import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, applyOp, applyOps, invert, validateOp, diff, fromV2, toV2, fromV2Over, orderKeys, Replica, keyBetween, pagesInOrder } from "../src/index.js";

// A small deterministic random source, so failures reproduce.
function rng(seed) {
  let s = seed;
  const next = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return { next, int: (n) => Math.floor(next() * n), pick: (a) => a[Math.floor(next() * a.length)] };
}

const strip = (s) => JSON.parse(JSON.stringify(s));
// What anyone can see: deleted entities (tombstones) read the same as missing ones.
const liveView = (s) => {
  const out = strip(s);
  for (const t of ["pages", "placements", "annotations", "snapshots"]) for (const [id, e] of Object.entries(out[t])) if (e.deleted) delete out[t][id];
  return out;
};
let n = 0;
const mk = (kind, entity, id, fields, clientId = "c") => ({ opId: `${clientId}:${n++}`, clientId, kind, entity, id, ...(fields ? { fields } : {}) });

// Random but valid-ish ops against a state.
function randomOp(r, state, clientId) {
  const pages = Object.keys(state.pages);
  const pls = Object.keys(state.placements);
  const anns = Object.keys(state.annotations);
  const choice = r.int(9);
  if (choice === 0 || !pages.length) return mk("create", "pages", `p${r.int(6)}`, { name: `P${r.int(100)}`, sortKey: keyBetween(null, null) + r.int(9) }, clientId);
  if (choice === 1) return mk("create", "placements", `s${r.int(10)}`, { pageId: r.pick(pages), x: r.int(1000), y: r.int(1000) }, clientId);
  if (choice === 2 && pls.length) return mk("patch", "placements", r.pick(pls), { x: r.int(1000), y: r.int(1000) }, clientId);
  if (choice === 3) return mk("create", "annotations", `a${r.int(10)}`, { pageId: r.pick(pages), type: "note", at: { x: r.int(50), y: r.int(50) }, text: `t${r.int(9)}` }, clientId);
  if (choice === 4 && anns.length) return mk("patch", "annotations", r.pick(anns), { text: r.next() < 0.2 ? null : `t${r.int(99)}` }, clientId);
  if (choice === 5) return mk(r.next() < 0.5 ? "delete" : "restore", r.pick(["pages", "placements", "annotations"]), r.pick([...pages, ...pls, ...anns]), undefined, clientId);
  if (choice === 6 && pages.length) return mk("patch", "pages", r.pick(pages), { name: `R${r.int(100)}` }, clientId);
  if (choice === 7) return mk("patch", "project", "project", { theme: r.pick(["light", "dark", null]) }, clientId);
  return mk("patch", "placements", r.pick(pls.length ? pls : ["sX"]), { sortKey: keyBetween(null, null) }, clientId);
}

test("ops validate", () => {
  assert.equal(validateOp(mk("create", "pages", "p1", { name: "A", sortKey: "V" })), null);
  assert.match(validateOp(mk("create", "pages", "p1", { evil: 1 })), /unknown field/);
  assert.match(validateOp(mk("create", "nope", "x", {})), /bad entity/);
  assert.match(validateOp(mk("patch", "pages", "../x", { name: "x" })), /bad id/);
  assert.match(validateOp(mk("delete", "project", "project")), /only patch/);
});

test("a delete beats later edits, and deleting a page takes its contents", () => {
  const s = emptyState();
  applyOps(s, [
    mk("create", "pages", "p1", { name: "A", sortKey: "V" }),
    mk("create", "placements", "s1", { pageId: "p1", x: 1, y: 2 }),
    mk("create", "annotations", "a1", { pageId: "p1", type: "note", text: "hi" }),
    mk("delete", "pages", "p1"),
    mk("patch", "pages", "p1", { name: "late" }),
  ]);
  assert.equal(s.pages.p1.name, "A");
  assert.ok(s.placements.s1.deleted && s.annotations.a1.deleted);
});

test("invert undoes any batch exactly (property)", () => {
  for (let seed = 1; seed < 300; seed++) {
    const r = rng(seed);
    const s = emptyState();
    for (let i = 0; i < 15; i++) applyOp(s, randomOp(r, s, "x"));
    const before = strip(s);
    const batch = [];
    for (let i = 0; i < 1 + r.int(5); i++) {
      const op = randomOp(r, s, "x");
      batch.push(op);
    }
    const after = applyOps(structuredClone(before), batch);
    const afterView = liveView(after);
    const undo = invert(batch, before);
    const undone = applyOps(structuredClone(after), undo);
    assert.deepEqual(liveView(undone), liveView(before), `undo, seed ${seed}`);
    const redone = applyOps(structuredClone(undone), invert(undo, after));
    assert.deepEqual(liveView(redone), afterView, `redo, seed ${seed}`);
  }
});

test("undo keeps other people's later edits to other fields", () => {
  const base = emptyState();
  applyOps(base, [mk("create", "pages", "p1", { name: "A", sortKey: "V" }), mk("create", "placements", "s1", { pageId: "p1", x: 0, y: 0 })]);
  const mine = [mk("patch", "placements", "s1", { x: 100, y: 100 })];
  const undo = invert(mine, base);
  const s = structuredClone(base);
  applyOps(s, mine);
  applyOps(s, [mk("patch", "pages", "p1", { name: "Theirs" }, "other")]); // someone renames meanwhile
  applyOps(s, undo);
  assert.deepEqual([s.placements.s1.x, s.placements.s1.y, s.pages.p1.name], [0, 0, "Theirs"]);
});

test("replicas converge on the server's order, whatever each did locally (property)", () => {
  for (let seed = 1; seed < 200; seed++) {
    const r = rng(seed);
    const server = { state: emptyState(), log: [] };
    const clients = ["a", "b", "c"].map((id) => ({ id, rep: new Replica(), outbox: [], cursor: 0 }));
    const deliver = (c) => {
      c.rep.remote(server.log.slice(c.cursor));
      c.cursor = server.log.length;
    };
    for (let step = 0; step < 60; step++) {
      const c = r.pick(clients);
      const roll = r.int(3);
      if (roll === 0) {
        const op = randomOp(r, c.rep.state, c.id);
        c.rep.local([op]);
        c.outbox.push(op);
      } else if (roll === 1 && c.outbox.length) {
        const op = c.outbox.shift(); // sent; the server orders it
        applyOp(server.state, op);
        server.log.push({ seq: server.log.length + 1, op });
      } else deliver(c);
    }
    for (const c of clients) for (const op of c.outbox.splice(0)) (applyOp(server.state, op), server.log.push({ seq: server.log.length + 1, op }));
    for (const c of clients) deliver(c);
    for (const c of clients) {
      assert.equal(c.rep.pending.length, 0);
      assert.deepEqual(strip(c.rep.state), strip(server.state), `seed ${seed} client ${c.id}`);
    }
  }
});

test("replica drops rejected ops", () => {
  const rep = new Replica();
  const op = mk("create", "pages", "p1", { name: "A", sortKey: "V" });
  rep.local([op]);
  assert.ok(rep.state.pages.p1);
  rep.reject([op.opId]);
  assert.equal(rep.state.pages.p1, undefined);
});

const V2 = {
  version: 2,
  theme: "dark",
  activePage: "p2",
  deletedPages: ["p9"],
  pages: [
    { id: "p1", name: "One", camera: { x: 1, y: 2, z: 0.5 }, layout: { s1: { x: 0, y: 0 }, s2: { x: 900, y: 0 } }, order: ["s2", "s1"], annotations: [{ id: "a1", type: "note", at: { snap: "s1", path: [0, 1], dx: 0.5, dy: 0.5 }, text: "Hi" }] },
    { id: "p2", name: "Two", camera: null, layout: { s3: { x: 5, y: 5 } }, annotations: [{ id: "a2", type: "arrow", from: { x: 0, y: 0 }, to: { x: 9, y: 9 } }] },
  ],
};

test("v2 → v3 → v2 round-trips", () => {
  const { state, prefs } = fromV2(V2);
  assert.deepEqual(pagesInOrder(state).map((p) => p.id), ["p1", "p2"]);
  assert.ok(state.pages.p9.deleted);
  assert.equal(prefs.activePage, "p2");
  assert.deepEqual(prefs.cameras, { p1: { x: 1, y: 2, z: 0.5 } });
  const back = toV2(state, prefs);
  assert.deepEqual(strip(back), strip(V2));
});

test("v1 canvases become Page 1", () => {
  const { state } = fromV2({ version: 1, camera: null, layout: { s1: { x: 1, y: 1 } }, annotations: [] });
  assert.equal(state.pages.p1.name, "Page 1");
  assert.equal(state.placements.s1.pageId, "p1");
});

test("diff between documents is minimal and applies cleanly", () => {
  const base = fromV2(V2).state;
  const doc = structuredClone(V2);
  doc.pages[0].layout.s1 = { x: 50, y: 60 }; // move
  doc.pages[1].name = "Renamed";
  doc.pages[0].annotations[0].text = "Edited";
  doc.pages.push({ id: "p3", name: "New", layout: {}, annotations: [] });
  const next = fromV2Over(base, doc);
  const ops = diff(base, next);
  assert.deepEqual(
    ops.map((o) => `${o.kind} ${o.entity} ${o.id} ${Object.keys(o.fields || {}).join(",")}`).sort(),
    ["create pages p3 name,sortKey", "patch annotations a1 text", "patch pages p2 name", "patch placements s1 x,y"],
  );
  assert.deepEqual(strip(applyOps(structuredClone(base), ops)), strip(next));
});

test("deleting a page in the document is one op", () => {
  const base = fromV2(V2).state;
  const doc = structuredClone(V2);
  doc.pages.shift();
  doc.deletedPages.push("p1");
  const ops = diff(base, fromV2Over(base, doc));
  assert.deepEqual(ops.map((o) => `${o.kind} ${o.entity} ${o.id}`), ["delete pages p1"]);
});

test("reordering re-keys only what moved", () => {
  const keys = orderKeys(["b", "c", "d", null]);
  assert.deepEqual(keys.slice(0, 3), ["b", "c", "d"]);
  assert.ok(keys[3] > "d");
  const moved = orderKeys(["c", "b", "d"]); // b moved before c... or c after b
  assert.equal(moved.filter((k, i) => k !== ["c", "b", "d"][i]).length, 1);
  assert.ok(moved[0] < moved[1] && moved[1] < moved[2]);
});

test("theme is each person's own: in their prefs, never a change to the project", () => {
  const { state, prefs } = fromV2({ version: 2, theme: "dark", pages: [{ id: "p1", name: "Page 1", layout: {}, annotations: [] }] });
  assert.equal(prefs.theme, "dark"); // a local canvas's saved theme is its one user's
  // Someone else's view of the same project, with their own theme.
  const theirs = toV2(state, { theme: "light" });
  assert.equal(theirs.theme, "light");
  // Their document going back as ops never touches the project.
  assert.deepEqual(diff(state, fromV2Over(state, theirs)), []);
});

test("project links: the live prototype and repo round-trip, become one op, and must be web addresses", () => {
  const base = fromV2({ pages: [{ id: "p1", name: "Page 1", layout: {} }] }).state;
  const doc = toV2(base, {});
  assert.equal(doc.links, undefined, "no links, no field (older documents look the same)");
  doc.links = { prototype: "https://proto.example.com/", repo: "https://github.com/me/proto" };
  const ops = diff(base, fromV2Over(base, doc), "t");
  assert.deepEqual(ops.map((o) => [o.kind, o.entity, o.fields]), [["patch", "project", { prototypeUrl: "https://proto.example.com/", repoUrl: "https://github.com/me/proto" }]]);
  for (const op of ops) assert.equal(validateOp(op), null);
  const after = structuredClone(base);
  applyOps(after, ops);
  assert.deepEqual(toV2(after, {}).links, doc.links);
  // A document without links (older canvases) leaves them alone; clearing one unsets it.
  assert.deepEqual(diff(after, fromV2Over(after, { ...toV2(after, {}), links: undefined }), "t"), []);
  const cleared = diff(after, fromV2Over(after, { ...toV2(after, {}), links: { prototype: null, repo: "https://github.com/me/proto" } }), "t");
  assert.deepEqual(cleared.map((o) => o.fields), [{ prototypeUrl: null }]);
  // Never script or other schemes, from a client or anywhere else.
  for (const bad of ["javascript:alert(1)", "data:text/html,hi", "ftp://x", "https://has space", "x".repeat(3000)])
    assert.match(validateOp({ opId: "o", kind: "patch", entity: "project", id: "project", fields: { prototypeUrl: bad } }), /bad link/);
  assert.deepEqual(fromV2Over(base, { ...toV2(base, {}), links: { prototype: "javascript:alert(1)" } }).project, {});
});
