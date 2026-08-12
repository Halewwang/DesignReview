import { QueueClient } from "@vercel/queue";
import { processAiReviewQueueMessage, type AiReviewQueueMessage } from "../server/index.js";

const queue = new QueueClient();

export default queue.handleNodeCallback<AiReviewQueueMessage>(async (message) => {
  const result = await processAiReviewQueueMessage(message);
  if (!result.claimed && result.reason === "busy") {
    throw new Error("AI review job is already running");
  }
}, {
  visibilityTimeoutSeconds: 360,
  retry: () => ({ afterSeconds: 30 })
});
