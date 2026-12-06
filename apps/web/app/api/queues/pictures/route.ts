import { handleCallback } from "@vercel/queue";
import { renderPicture } from "@/lib/pictures";

// Consumer for the "pictures" topic (registered in vercel.json). At-least-once: a
// snapshot that already has its picture is skipped.
export const maxDuration = 120;

export const POST = handleCallback(
  async (message: { projectId: string; snapshotId: string }) => {
    const result = await renderPicture(message.projectId, message.snapshotId);
    console.log(`[relay] picture ${message.snapshotId}: ${result}`);
  },
  {
    retry: (_error, metadata) => (metadata.deliveryCount > 4 ? { acknowledge: true } : { afterSeconds: 30 * metadata.deliveryCount }),
  },
);
