// The canvas's connection to its project. The canvas never fetches anything itself:
// everything goes through a store, so the same canvas can run against this local
// relay server, the cloud (web app) or the desktop app's offline cache, each with its
// own store. A host page can supply one as window.RELAY_STORE; otherwise it's this.
//
// A store provides:
//   state()                       → { state, prefs, seq }   the project (packages/core shape)
//   snapshots()                   → [meta]                  captured snapshots
//   submit(clientId, ops, opts)   → { accepted: [{seq, op}], rejected: [{opId, error}] }
//   since(seq)                    → [{seq, op}] | null      null: too far behind, reload state()
//   savePrefs({ activePage, cameras })
//   subscribe(handlers)           → unsubscribe; handlers: ops(entries), snapshot(meta),
//                                   restored(meta), updated(meta), deleted({id}), off(), reconnect()
//   trash(id, why, opts)  restore(id) → meta|null  duplicate(id) → meta|null  rename(id, label) → meta|null
//   addSnapshot({ id, html, meta, picture }) → uploads it; resolves to create() → meta,
//                                   which puts it on everyone's canvas (no store.addSnapshot: can't add images)
//   here(me, onChange)            → says you're in the file; onChange([{ id, name, color }]) as people
//                                   come and go (no store.here: no avatars beside Share)
//   info()                        → { name?, root? }        shown in the panel header
//   snapshotUrl(id)  pictureUrl(meta)  toolbarSnippet()

export function localStore(base = "") {
  const json = (r) => (r.ok ? r.json() : null);
  const post = (path, body, opts = {}) =>
    fetch(base + path, {
      method: opts.method || "POST",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: !!opts.keepalive,
    });
  return {
    kind: "local",
    state: () => fetch(base + "/api/state").then((r) => r.json()),
    snapshots: () => fetch(base + "/api/snapshots").then((r) => r.json()),
    async submit(clientId, ops, { keepalive = false } = {}) {
      const body = { clientId, ops };
      // keepalive lets a save finish as the tab closes; browsers cap those at 64 KB.
      const res = await post("/api/ops", body, { keepalive: keepalive && JSON.stringify(body).length < 60000 });
      const result = await res.json().catch(() => null);
      if (!result) throw new Error(`HTTP ${res.status}`);
      return result;
    },
    async since(seq) {
      const res = await fetch(`${base}/api/ops?since=${seq}`);
      if (res.status === 410) return null;
      return (await res.json()).entries || [];
    },
    savePrefs: (prefs) => post("/api/prefs", prefs, { method: "PUT", keepalive: true }).catch(() => {}),
    subscribe(handlers) {
      const events = new EventSource(base + "/api/events");
      for (const name of ["ops", "snapshot", "restored", "updated", "deleted", "off"])
        events.addEventListener(name, (e) => handlers[name]?.(JSON.parse(e.data || "{}")));
      // Reconnected (relay restarted, or the laptop slept): the canvas catches up.
      let connectedOnce = false;
      events.addEventListener("open", () => {
        if (connectedOnce) handlers.reconnect?.();
        connectedOnce = true;
      });
      return () => events.close();
    },
    trash: (id, why = "delete", { keepalive = false } = {}) =>
      post(`/api/snapshots/${encodeURIComponent(id)}`, undefined, { method: "DELETE", headers: { "X-Relay-Why": why }, keepalive }).catch(() => {}),
    restore: (id) => post(`/api/snapshots/${encodeURIComponent(id)}/restore`).then(json, () => null),
    duplicate: (id) => post(`/api/snapshots/${encodeURIComponent(id)}/duplicate`).then(json, () => null),
    rename: (id, label) => post(`/api/snapshots/${encodeURIComponent(id)}`, { label }, { method: "PATCH" }).then(json, () => null),
    addSnapshot: async ({ id, html, meta }) => async () => {
      const res = await post("/api/snapshots", { id, quiet: true, html, meta });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    info: () => fetch(base + "/api/info").then(json, () => null),
    snapshotUrl: (id) => `${base}/snaps/${id}.html`,
    pictureUrl: (meta) => `${base}/snaps/${meta.id}.webp?v=${meta.preview.v}`,
    toolbarSnippet: () => `<script src="${base || location.origin}/relay.js" defer></script>`,
  };
}
