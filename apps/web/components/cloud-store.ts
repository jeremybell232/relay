"use client";
// The canvas's store for a cloud project (see canvas/store-local.js for the interface):
// the project's API routes for reading and writing, and its private Supabase Realtime
// channel for everyone else's changes as they happen.
import type { SupabaseClient } from "@supabase/supabase-js";

// opts.readOnly: you can only view this project (the canvas is view-only); opts.share
// opens the Share dialog (the canvas shows a Share button when there is one).
export function cloudStore(projectId: string, supabase: SupabaseClient, info: { name: string }, opts: { readOnly?: boolean; share?: () => void } = {}) {
  const base = `/api/projects/${projectId}`;
  const json = async (res: Response) => (res.ok ? res.json() : null);
  const call = (path: string, method = "POST", body?: unknown, keepalive = false) =>
    fetch(base + path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });

  return {
    kind: "cloud",
    readOnly: !!opts.readOnly,
    share: opts.share,
    state: () => fetch(`${base}/state`).then((r) => r.json()),
    snapshots: () => fetch(`${base}/snapshots`).then((r) => r.json()),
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
    trash: (id: string, why = "delete", { keepalive = false } = {}) => call(`/snapshots/${encodeURIComponent(id)}`, "DELETE", undefined, keepalive).catch(() => {}),
    restore: (id: string) => call(`/snapshots/${encodeURIComponent(id)}/restore`).then(json, () => null),
    duplicate: (id: string) => call(`/snapshots/${encodeURIComponent(id)}/duplicate`).then(json, () => null),
    rename: (id: string, label: string) => call(`/snapshots/${encodeURIComponent(id)}`, "PATCH", { label }).then(json, () => null),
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
