import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";

export default async function Home() {
  const { data } = await (await supabaseForUser()).auth.getUser();
  redirect(data.user ? "/projects" : "/login");
}
