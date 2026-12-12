import { handleCallback } from "@vercel/queue";
import { sendBatch } from "@/lib/comment-emails";

// Someone's batch of comment emails is due (lib/comment-emails.ts sends the message,
// delayed). Only Vercel's queue can call this. An email that didn't go is tried again.
export const POST = handleCallback(async (message: { projectId: string; userId: string; origin: string }) => {
  await sendBatch(message);
});
