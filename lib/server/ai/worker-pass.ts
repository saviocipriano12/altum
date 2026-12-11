import "server-only";

import { processAiQueue } from "@/lib/server/ai/queue";
import { processConversationCommercialObservationJobs } from "@/lib/server/crm/conversation-observation-queue";

export async function runAiWorkerPass(options: { limit: number; drain?: boolean }) {
  const result = await processAiQueue(options);
  const crmObservations = await processConversationCommercialObservationJobs({ limit: options.limit });
  return { ok: true, result, crmObservations };
}
