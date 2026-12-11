import { commercialHref } from "./client-commercial-navigation";
import { conversationSourceHref, scopeConversationSourceHref } from "./conversation-source-link";
import { currentCommercialField } from "./crm-current-facts";
import { crmQualificationFields, type CrmQualificationFieldKey } from "./crm-qualification-fields";
export type CommercialEvidenceFact = {
  key: CrmQualificationFieldKey; label: string; value: string; sourceLabel: string; excerpt: string; conversationHref?: string;
};
const text = (value: unknown, max = 4000) => typeof value === "string" ? value.trim().slice(0, max) : "";
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

// These fields were displayed before additional, directly supported facts were exposed.
const existingDisplayFields = new Set(["servico_interesse", "urgencia", "orcamento", "decisor", "email_para_minuta"]);

export function commercialEvidenceFacts(lead?: { customFields?: unknown; aiFieldEvidence?: unknown } | null): CommercialEvidenceFact[] {
  const evidence = record(lead?.aiFieldEvidence);
  return crmQualificationFields.flatMap(({ label, key: custom, fact: field }) => {
    // The saved CRM value wins over an older model annotation, including manual corrections.
    const current = currentCommercialField(lead, field);
    const customKey = `custom.${custom}`;
    const key = current.authoritative ? customKey : [field, customKey].find(key => text(record(evidence[key]).value));
    const candidate = record(key ? evidence[key] : null);
    // A changed saved value must not display an older quote as its supporting evidence.
    const proof = current.value && text(candidate.value) && current.value !== text(candidate.value) ? {} : candidate;
    const value = current.value;
    if (!value) return [];
    const source = text(proof.source), chatId = text(proof.chatId, 180);
    if (!existingDisplayFields.has(custom) && source !== "manual" && source !== "customer_message" &&
      (!current.authoritative || source)) return [];
    return [{ key: custom, label, value,
      sourceLabel: source === "manual" ? "Registrado pela equipe" : proof.contentKind === "audio_transcription" ? "Extraído de áudio"
        : source === "customer_message" ? "Extraído da conversa" : "",
      excerpt: source === "manual" ? "" : text(proof.excerpt),
      ...(chatId ? { conversationHref: conversationSourceHref(chatId, proof.messageId, proof.sourceOrder, proof.sourceRevision) || undefined } : {}),
    }];
  });
}

export function crmQualificationSourceHref(fact: CommercialEvidenceFact, context: {
  tenantId: string; leadId: string; returnTo: string;
}) {
  const source = scopeConversationSourceHref(fact.conversationHref, context.tenantId);
  if (!source) return null;
  const original = new URLSearchParams(source.split("?", 2)[1]);
  const destination = commercialHref("inbox", { ...context, chatId: original.get("chatId") });
  const params = new URLSearchParams(destination.split("?", 2)[1]);
  if (!params.has("chatId")) return null;
  for (const key of ["messageId", "messageGeneration", "messageRevision"]) {
    const value = original.get(key);
    if (value) params.set(key, value);
  }
  return "/cliente/painel/inbox?" + params.toString();
}
