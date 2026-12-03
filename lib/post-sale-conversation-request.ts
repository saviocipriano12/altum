import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { normalizePostSaleDraftProof } from "@/lib/post-sale-draft-proof";

export async function requestPostSaleConversation(input: {
  tenantId: string; taskId: string; chatId?: string; signal?: AbortSignal;
}) {
  const { tenantId, taskId, chatId, signal } = input;
  const query = chatId ? `?chatId=${encodeURIComponent(chatId)}` : "";
  const { response, payload } = await fetchInboxJson<{ chatId?: string; draft?: string; proof?: unknown; error?: string }>(
    (deadline) => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/follow-ups/${encodeURIComponent(taskId)}/conversation${query}`,
      { cache: "no-store", signal: signal ? AbortSignal.any([signal, deadline]) : deadline }), 15000);
  const proof = normalizePostSaleDraftProof(payload.proof);
  if (!response.ok || !payload.chatId || (chatId && (payload.chatId !== chatId || !payload.draft || proof?.taskId !== taskId))) {
    throw new Error(payload.error || "Não foi possível confirmar a conversa deste retorno.");
  }
  return { chatId: payload.chatId, draft: payload.draft, proof };
}
