"use server";
import { stashIfAdding } from "@/lib/accounts";

// Right before signing in with a password while adding an account: keep the current one.
export async function keepCurrentAccount() {
  await stashIfAdding();
}
