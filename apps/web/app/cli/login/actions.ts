"use server";
import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { createLoginCode } from "@relay/server/cli-auth.js";
import { cliParams } from "./params";

// Approve or cancel a `relay login`: either way the browser goes back to the CLI,
// which is listening on 127.0.0.1 (never anywhere else).
export async function answer(form: FormData) {
  const p = cliParams(Object.fromEntries(form) as Record<string, string>);
  if (!p) redirect("/projects");
  const back = new URL(`http://127.0.0.1:${p.port}/callback`);
  back.searchParams.set("state", p.state);
  if (form.get("allow") !== "1") {
    back.searchParams.set("error", "cancelled");
    redirect(back.toString());
  }
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (!data.user) redirect("/login");
  const code = await createLoginCode(db.q, { userId: data.user.id, challenge: p.challenge, name: `relay CLI on ${p.name}` });
  back.searchParams.set("code", code);
  redirect(back.toString());
}
