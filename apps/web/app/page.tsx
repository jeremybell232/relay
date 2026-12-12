import { redirect } from "next/navigation";
import { supabaseForUser } from "@/lib/supabase/server";
import { Landing } from "./landing";

export const metadata = {
  title: "relay: comment on the real thing",
  description: "relay copies live pages onto a canvas your team shares. Pin a comment to the exact button you mean, then hand the fix to your coding agent.",
};

// Signed in: your files. Otherwise what relay is.
export default async function Home() {
  const { data } = await (await supabaseForUser()).auth.getUser();
  if (data.user) redirect("/projects");
  return <Landing />;
}
