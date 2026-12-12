"use client";
import { useEffect, useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { cloudStore } from "@/components/cloud-store";
import { ShareDialog } from "@/components/sharing";
import { reloadOnSwitch } from "@/lib/account-tabs";

declare global {
  interface Window {
    RELAY_STORE?: unknown;
  }
}

// Renders the canvas's markup, hands it a cloud store, then starts canvas.js (once:
// the canvas owns this part of the page from then on).
export function CanvasHost(props: { projectId: string; name: string; markup: string; supabaseUrl: string; anonKey: string; access: "edit" | "comment" | "link-comment" | "link-view"; toShare?: boolean }) {
  const started = useRef(false);
  const [sharing, setSharing] = useState(false);
  useEffect(() => reloadOnSwitch(), []);
  useEffect(() => {
    if (!props.toShare) return;
    history.replaceState(history.state, "", location.pathname + location.hash);
    if (!props.access.startsWith("link-")) setSharing(true);
  }, []);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const supabase = supabaseBrowser(props.supabaseUrl, props.anonKey);
    window.RELAY_STORE = cloudStore(props.projectId, supabase, { name: props.name }, {
      readOnly: props.access === "link-view",
      commentOnly: props.access === "comment" || props.access === "link-comment",
      poll: props.access.startsWith("link-"),
      // The back arrow; signed out, there are no files to go back to.
      home: props.access === "link-view" ? undefined : "/projects",
      // Sharing is for people with access; through the link you can only copy it.
      share: props.access.startsWith("link-") ? undefined : () => setSharing(true),
    });
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/canvas.js";
    document.body.appendChild(script);
  }, [props]);
  return (
    <>
      <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: props.markup }} />
      {sharing && <ShareDialog projectId={props.projectId} onClose={() => setSharing(false)} onLeft={() => location.assign("/projects")} />}
    </>
  );
}
