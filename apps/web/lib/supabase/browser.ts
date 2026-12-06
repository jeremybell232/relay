"use client";
import { createBrowserClient } from "@supabase/ssr";

export const supabaseBrowser = (url: string, key: string) => createBrowserClient(url, key);
