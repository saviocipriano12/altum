import type { DocumentSnapshot } from "firebase-admin/firestore";
import { conversationMessageContent } from "./customer-content";
import { conversationMessageRemoved, conversationMessageSender } from "./conversation-history";
import { conversationDeliveryStatus, isUnconfirmedConversationTurn } from "./conversation-context";

const words = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]{3,}/g) || [];
const stop = new Set("que uma para como voce tinha falei disse lembra lembrar sobre antes meu minha quero pode qual quais esse essa isso sim nao favor obrigado conversa cliente".split(" "));
// Keep related corrections discoverable even if the customer changed wording.
function termsFor(text: string) {
  const terms = new Set(words(text).filter(word => !stop.has(word)));
  const value = [...terms].join(" ");
  if (/\b(?:orcamento|gastar|gasto|investir|investimento|verba|teto|limite)\b/.test(value)) terms.add("@budget");
  if (/\b(?:tamanho|visto|manequim|numeracao|veste)\b/.test(value)) terms.add("@size");
  return terms;
}
export type HistoricalEvidence = { messageId: string; sender: string; text: string; occurredAt: string | null };

export function needsHistoricalEvidence(text: string, previousAt?: unknown) {
  const value = words(text).join(" ");
  const explicitRecall = /\b(?:lembra|lembrar|falei|disse|conversamos|combinamos|retomar|retomando|voltei|anterior|aquela|aquele|combinado|preferencia)\b/.test(value);
  const personalQuestion = /[?]/.test(text) && /\b(?:meu|minha|meus|minhas|nosso|nossa)\b/.test(value);
  const at = previousAt instanceof Date ? previousAt.getTime() : previousAt && typeof previousAt === "object" && "toMillis" in previousAt && typeof previousAt.toMillis === "function"
    ? previousAt.toMillis() : typeof previousAt === "string" ? Date.parse(previousAt) : NaN;
  const recallByTopic = /\b(?:quanto|qual|quais) (?:era|eram|foi|foram)\b/.test(value) && /\b(?:orcamento|limite|investimento|tamanho|numero|modelo|pedido)\b/.test(value);
  return text.trim().length >= 4 && (explicitRecall || personalQuestion || recallByTopic || Number.isFinite(at) && Date.now() - at >= 6 * 3_600_000);
}

/** Excerpts, never a fabricated summary. Adjacent turns preserve the question
 * behind a short answer. Current turns remain in their normal history window. */
export function selectHistoricalEvidence(rows: DocumentSnapshot[], recentIds: ReadonlySet<string>, inboundText: string, maxSources = 12) {
  const capacity = Math.max(0, Math.min(12, Math.floor(maxSources)));
  const tokens = termsFor(inboundText);
  const old = rows.filter(row => !recentIds.has(row.id));
  const scored = old.map((row, index) => {
    const data = row.data() || {};
    const unconfirmed = isUnconfirmedConversationTurn({ sender: conversationMessageSender(data.sender), deliveryStatus: conversationDeliveryStatus(data) });
    const text = conversationMessageRemoved(data) || unconfirmed ? "" : conversationMessageContent(data, row.createTime);
    const terms = termsFor(text);
    const overlap = [...tokens].filter(word => terms.has(word)).length;
    const correction = conversationMessageSender(data.sender) === "client" && /\b(?:corrigindo|corrigir|correcao|agora|enganei|confundi)\b/.test(words(text).join(" "));
    // A customer's answer carries more information than later repetitions of
    // the same question. Retain both the original and a later correction.
    const assertion = conversationMessageSender(data.sender) === "client" && !text.includes("?");
    const score = overlap ? overlap + (correction ? 3 : assertion ? 1 : 0) : 0;
    return { row, index, text, score };
  });
  // No lexical match means no evidence. A generic "lembra?" must not manufacture
  // a confident memory from an arbitrary old passage.
  const ranked = scored.filter(item => item.text && item.score > 0).sort((a, b) => b.score - a.score || b.index - a.index);
  const selected = new Set<number>();
  for (const item of ranked) {
    if (selected.size >= Math.min(capacity, 9)) break;
    for (const index of [item.index, item.index - 1, item.index + 1]) {
      if (index >= 0 && index < scored.length && scored[index].text && selected.size < capacity) selected.add(index);
    }
  }
  let remaining = 12_000;
  const sources: DocumentSnapshot[] = [], excerpts: HistoricalEvidence[] = [];
  for (const index of [...selected].sort((a, b) => a - b)) {
    const { row, text } = scored[index];
    if (remaining < 200) break;
    const maximum = Math.min(2_000, Math.floor(remaining / (selected.size - excerpts.length)));
    const bounded = text.length > maximum ? `${text.slice(0, maximum - 30)}\n[trecho restante omitido]` : text;
    const time = row.get("createdAt");
    excerpts.push({ messageId: row.id, sender: conversationMessageSender(row.get("sender")), text: bounded,
      occurredAt: typeof time?.toDate === "function" ? time.toDate().toISOString() : null });
    sources.push(row); remaining -= bounded.length;
  }
  return { excerpts, sources, scannedTurns: rows.length, completeHistory: false as const };
}
