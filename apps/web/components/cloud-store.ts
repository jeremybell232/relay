"use client";
// The canvas's store for a cloud project (see canvas/store-local.js for the interface):
// the project's API routes for reading and writing, and its private Supabase Realtime
// channel for everyone else's changes as they happen.
import type { SupabaseClient } from "@supabase/supabase-js";

// opts.readOnly: view only (opened through its link, signed out); opts.commentOnly: can
// view and add annotations; opts.poll: no live channel (you're here through the link),
// so check for changes every so often; opts.share opens the Share dialog (the canvas
// shows a Share button when there is one); opts.home: where the back arrow goes.
type Opts = { readOnly?: boolean; commentOnly?: boolean; poll?: boolean; share?: () => void; home?: string };
export function cloudStore(projectId: string, supabase: SupabaseClient, info: { name: string }, opts: Opts = {}) {
  const base = `/api/projects/${projectId}`;
  const json = async (res: Response) => (res.ok ? res.json() : null);
  const call = (path: string, method = "POST", body?: unknown, keepalive = false) =>
    fetch(base + path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });

  function poll(handlers: Record<string, (data?: any) => void>) {
    let known: Map<string, string> | null = null;
    const key = (m: any) => JSON.stringify([m.label, m.preview?.v, m.title]);
    const tick = async () => {
      if (document.hidden) return;
      const list = await fetch(`${base}/snapshots`).then((r) => (r.ok ? r.json() : null), () => null);
      if (!Array.isArray(list)) return;
      const next = new Map(list.map((m: any) => [m.id, key(m)]));
      if (known) {
        for (const m of list) {
          if (!known.has(m.id)) handlers.restored?.(m);
          else if (known.get(m.id) !== key(m)) handlers.updated?.(m);
        }
        for (const id of known.keys()) if (!next.has(id)) handlers.deleted?.({ id });
      }
      known = next;
      handlers.reconnect?.();
    };
    tick();
    const timer = setInterval(tick, 10000);
    const onShow = () => !document.hidden && tick();
    document.addEventListener("visibilitychange", onShow);
    return () => (clearInterval(timer), document.removeEventListener("visibilitychange", onShow));
  }

  return {
    kind: "cloud",
    readOnly: !!opts.readOnly,
    commentOnly: !!opts.commentOnly,
    share: opts.share,
    home: opts.home,
    state: () => fetch(`${base}/state`).then((r) => r.json()),
    snapshots: () => fetch(`${base}/snapshots`).then((r) => r.json()),
    // You and everyone's names and avatar colours, for comments.
    people: () => fetch(`${base}/people`).then(json, () => null),
    // Who else is in the file: says you are, and calls back with everyone there (one entry
    // per open tab, the longest here first) as they come and go; nobody while offline.
    // Names and colours are only what each says of themself.
    here(me: { id: string; name: string; color: string }, onChange: (who: any[]) => void) {
      const channel = supabase.channel(`here:${projectId}`, { config: { private: true } });
      const at = Date.now();
      channel.on("presence", { event: "sync" }, () => onChange(Object.values(channel.presenceState<any>()).flat().sort((a, b) => a.at - b.at)));
      supabase.realtime.setAuth().then(() =>
        channel.subscribe((status) => {
          if (status === "SUBSCRIBED") channel.track({ ...me, at });
          else onChange([]);
        }),
      );
    },
    // Which comments you've read: { since, threads }, and saving changes to it.
    reads: () => fetch(`${base}/reads`).then(json, () => null),
    saveReads: (threads: Record<string, string>) => call("/reads", "PUT", { threads }, true).then((r) => r.ok, () => false),
    async submit(clientId: string, ops: unknown[], { keepalive = false } = {}) {
      const body = { clientId, ops };
      const res = await call("/ops", "POST", body, keepalive && JSON.stringify(body).length < 60000);
      const result = await res.json().catch(() => null);
      if (!result || (res.status >= 500 && !result.accepted)) throw new Error(`HTTP ${res.status}`);
      if (res.status === 401) location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      return result;
    },
    async since(seq: number) {
      const res = await fetch(`${base}/ops?since=${seq}`);
      if (res.status === 410) return null;
      return (await res.json()).entries || [];
    },
    savePrefs: (prefs: unknown) => call("/prefs", "PUT", prefs, true).catch(() => {}),
    subscribe(handlers: Record<string, (data?: any) => void>) {
      if (opts.poll) return poll(handlers);
      const channel = supabase.channel(`project:${projectId}`, { config: { private: true } });
      for (const name of ["ops", "snapshot", "restored", "updated", "deleted"])
        channel.on("broadcast", { event: name }, (msg) => handlers[name]?.(msg.payload));
      let joinedOnce = false;
      let lost = false;
      supabase.realtime.setAuth().then(() =>
        channel.subscribe((status) => {
          if (status === "SUBSCRIBED") {
            // Back after a drop (network, sleep): catch up on what was missed.
            if (joinedOnce && lost) handlers.reconnect?.();
            joinedOnce = true;
            lost = false;
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") lost = true;
        }),
      );
      return () => supabase.removeChannel(channel);
    },
    // Changes without the live channel: new, renamed and removed snapshots, then the
    // ops since last time (the canvas's catch-up), every 10 seconds while the tab shows.
    trash: (id: string, why = "delete", { keepalive = false } = {}) => call(`/snapshots/${encodeURIComponent(id)}`, "DELETE", undefined, keepalive).catch(() => {}),
    restore: (id: string) => call(`/snapshots/${encodeURIComponent(id)}/restore`).then(json, () => null),
    duplicate: (id: string) => call(`/snapshots/${encodeURIComponent(id)}/duplicate`).then(json, () => null),
    rename: (id: string, label: string) => call(`/snapshots/${encodeURIComponent(id)}`, "PATCH", { label }).then(json, () => null),
    // A new snapshot made here (an image): its files go straight to storage, then create()
    // puts it on everyone's canvas.
    async addSnapshot({ id, html, meta, picture }: { id: string; html: string; meta: any; picture: Blob | null }) {
      const page = new TextEncoder().encode(html);
      const pic = picture && new Uint8Array(await picture.arrayBuffer());
      const sha = async (b: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");
      const html_sha = await sha(page);
      const picture_sha = pic ? await sha(pic) : null;
      const res = await call("/snapshots/prepare", "POST", { html_sha, picture_sha });
      const { uploads, error } = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(error || `HTTP ${res.status}`);
      const put = async (up: { signedUrl: string } | undefined, body: Uint8Array<ArrayBuffer> | null, type: string) => {
        if (!up || !body) return; // the team already has this file
        const sent = await fetch(up.signedUrl, { method: "PUT", headers: { "content-type": type }, body });
        if (!sent.ok) throw new Error(`Upload failed (${sent.status})`);
      };
      await Promise.all([put(uploads.html, page, "text/html; charset=utf-8"), put(uploads.webp, pic, "image/webp")]);
      const { w, h } = meta.viewport;
      return async () => {
        const made = await call("/snapshots", "POST", { id, quiet: true, meta: { ...meta, pageHeight: h, ...(pic ? { preview: { w, h, r: 2 } } : {}) }, html_sha, picture_sha });
        const body = await made.json().catch(() => ({}));
        if (!made.ok) throw new Error(body.error || `HTTP ${made.status}`);
        return body;
      };
    },
    info: async () => info,
    // Click the project's name in the panel header to rename it.
    renameProject: async (name: string) => {
      const res = await call("", "PATCH", { name });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't rename it");
      info.name = body.name;
      return body.name as string;
    },
    snapshotUrl: (id: string) => `${base}/snaps/${encodeURIComponent(id)}`,
    pictureUrl: (meta: any) => `${base}/pictures/${encodeURIComponent(meta.id)}?v=${meta.preview.v}`,
    toolbarSnippet: () => "Run /relay:relay-on in your project and choose this team project.",
    // What an empty canvas suggests: the browser extension (snaps any site, no setup).
    emptyHint: () => ({ text: "Download the browser extension to get started", link: "browser extension", href: "https://chromewebstore.google.com/detail/hminfifaglcghcbgfkobbpibpkelnfne" }),
  };
}
