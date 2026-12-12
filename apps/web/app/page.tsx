import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { Landing } from "./landing";

export const metadata = {
  title: "relay: one shared canvas for the product you're building",
  description: "Copy real pages onto a shared canvas, comment on the exact element you mean, and hand the fix to your coding agent.",
};

// Signed in: your files. Otherwise what relay is.
export default async function Home() {
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (data.user) redirect("/projects");
  return <Landing />;
}
