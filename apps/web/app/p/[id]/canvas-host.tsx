"use client";
import { useEffect, useRef } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { cloudStore } from "@/components/cloud-store";

declare global {
  interface Window {
    RELAY_STORE?: unknown;
  }
}

// Renders the canvas's markup, hands it a cloud store, then starts canvas.js (once:
// the canvas owns this part of the page from then on).
export function CanvasHost(props: { projectId: string; name: string; markup: string; supabaseUrl: string; anonKey: string }) {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const supabase = supabaseBrowser(props.supabaseUrl, props.anonKey);
    window.RELAY_STORE = cloudStore(props.projectId, supabase, { name: props.name });
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/canvas.js";
    document.body.appendChild(script);
  }, [props]);
  return <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: props.markup }} />;
}
