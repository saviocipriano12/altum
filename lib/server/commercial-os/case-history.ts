import { createHash } from "node:crypto";
import type { DocumentData, DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseContextEvent, CommercialCaseContext } from "./case-context";
import type { RelationshipHistory } from "./relationship-history";
import { historyChatAuthority } from "./history-contact-authority";

const maxHumanHistoryEvents = 320;
const maxResults = 5;
const confirmationStatuses = new Set(["delivered", "read", "played"]);
const ignoredWords = new Set("antes agora ainda acordo alguma alguem aquele aquela combinado combinada combinamos como comigo com das dos quem que disse falar falou ficado ficou foi minha meu nossa nosso onde porque pode preciso qual quando quero queria mesmo sobre voce voces vendedor saber lembra lembrar por favor mensagem conversa equipe ontem anteriormente".split(" "));
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

type RelatedHistorySource = { caseId: string; chatId: string; channel: string; authority: string };
export type CaseHistoryEntry = { sourceId: string; messageId: string; version: number; quote: string; related?: RelatedHistorySource };
type AgreementDetail = "date" | "location" | "price";
export type CaseHistoryEvidence = { triggerSourceId: string; entries: CaseHistoryEntry[]; incomplete: boolean;
  agreementDetail?: AgreementDetail };
export type CaseHistoryReplyProof = { triggerSourceId: string; sourceId: string; messageId: string; quote: string;
  related?: RelatedHistorySource; agreementDetail?: AgreementDetail };

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

export function indirectAgreementDetail(text: string): AgreementDetail | undefined {
  const question = normalize(text).trim().replace(/\s+/g, " ").replace(/[.?!]+$/, "")
    .replace(/^(?:e )?(?:(?:voce )?(?:se )?lembra )?/, "");
  if (/^(?:(?:ficou|tinha ficado) (?:pra|para) quando|(?:pra|para) quando (?:ficou|tinha ficado)|(?:que dia|que horas|qual horario) (?:ficou|era))(?:(?: o)? combinado)?(?: mesmo)?$/.test(question)) return "date";
  if (/^(?:onde (?:ficou|era)|ficou (?:em|pra|para) (?:onde|qual lugar)|(?:qual (?:era o )?(?:local|endereco)))(?: combinado)?(?: mesmo)?$/.test(question) &&
      /\b(?:ficou|era|combinado|mesmo)\b/.test(question)) return "location";
  if (/^(?:(?:ficou|tinha ficado) (?:por )?quanto|(?:por )?quanto (?:ficou|tinha ficado)|qual era o valor)(?: combinado)?(?: mesmo)?$/.test(question)) return "price";
}

const agreementSignals: Record<AgreementDetail, RegExp> = {
  date: /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|dia \d{1,2}|\d{1,2}(?:h(?:\d{2})?| horas?|:\d{2}|\/\d{1,2}(?:\/\d{2,4})?))\b/,
  location: /\b(?:na |no |em |pela |pelo )(?:(?:rua|avenida|praca|entrada|portaria|recepcao|loja|unidade|sala|endereco|balcao)(?:\s+[a-z0-9]+)+)\b/,
  price: /r\$\s*\d/,
};
const agreementChange = /\b(?:cancelad[oa]s?|cancelei|cancelamos|desmarcad[oa]s?|desmarcamos|nao vai (?:mais )?(?:dar|acontecer|ser)|mudou|alterad[oa]s?|remarcad[oa]s?)\b/;
const agreementConfirmation = /\b(?:fechamos|combinamos|acertamos|agendamos|confirmamos|marcamos|(?:combinad|agendad|confirmad|marcad)[oa]s?)\b|\bficou (?:pra\b|para\b|na\b|no\b|em\b|as\b|por\b|r\$\s*\d)/;
const tentativeAgreement = /\?|\b(?:se|talvez|poderia|podemos|vamos|precisamos|depende|a confirmar|por confirmar|previst[oa]|pendente|nao)\b/;

export function asksAboutConversationHistory(text: string): boolean {
  const words = normalize(text);
  return Boolean(indirectAgreementDetail(text)) ||
    /\b(combinad[oa]s?|combinamos|acertamos|anteriormente|lembra|lembrar|lembro|falou|disse|conversamos|na ultima conversa|tinha pedido)\b/.test(words) ||
    /\b(ficou|era|tinha ficado)\b[^.!?]{0,65}\bmesmo\b/.test(words) || relatedHistoryRequest(words) !== null;
}

function relatedHistoryRequest(words: string, currentChannel?: string): string | null {
  const named = words.match(/\b(?:no|pelo|via)\s+(instagram|messenger|whatsapp)\b/i);
  const otherCase = /\b(?:outr[oa]|anterior|passad[oa])\s+(?:compra|pedido|negociacao|atendimento|conversa|canal)\b|\b(?:compra|pedido|negociacao|atendimento|conversa|canal)\s+(?:anterior|passad[oa])\b/.test(words);
  if (named && (otherCase || named[1] !== currentChannel && /\b(?:combin\w*|conversamos|falou|disse|informou|lembra|era|ficou|anterior|passado|pedi|acert\w*)\b/.test(words))) return named[1];
  return otherCase ? "any" : null;
}

function topicWords(text: string) {
  return [...new Set((normalize(text).match(/[\p{L}\p{N}]+/gu) || []).filter((word) => word.length >= 3 &&
    !ignoredWords.has(word)))].slice(0, 24);
}

function topicMatches(question: string, reply: string) {
  const replyTerms = new Set(topicWords(reply));
  return topicWords(question).filter((term) => replyTerms.has(term)).length;
}

function isHiddenHistoryMessage(message: DocumentData) {
  return message.contentUnavailable === true || message.isInternal === true || message.internal === true ||
    message.deletedAt || message.deleted === true || message.isDeleted === true;
}

function safeDeliveredHumanText(message: DocumentData | undefined, tenantId: string, chatId: string) {
  if (!message || message.tenantId !== tenantId || message.chatId !== chatId || message.sender !== "agent" ||
      message.type !== "text" || message.aiGenerated === true || message.automationGenerated === true ||
      isHiddenHistoryMessage(message) ||
      !confirmationStatuses.has(String(message.deliveryStatus || message.status || "").toLowerCase()) ||
      typeof message.text !== "string") return null;
  const text = message.text.trim();
  if (text.length < 8 || text.length > 460 || /[\p{Cc}\p{Cf}]/u.test(text) || /(?:https?:\/\/|www\.)/i.test(text)) return null;
  return text;
}

function isHumanSource(row: DocumentData, tenantId: string, caseId: string) {
  return row.tenantId === tenantId && row.caseId === caseId && row.kind === "human_message" &&
    row.requiresHumanReview !== true && typeof row.sourceId === "string" && row.sourceId &&
    typeof row.referenceId === "string" && row.referenceId && !row.referenceId.includes("/");
}

function time(value: FirebaseFirestore.Timestamp | undefined) { return value?.toMillis?.() ?? Number.NaN; }

async function searchHistory(db: Firestore, input: { tenantId: string; caseId: string; chatId: string;
  beforeVersion: number; query: string; limit: number; beforeMs?: number; related?: RelatedHistorySource;
  agreementDetail?: AgreementDetail }, tx?: Transaction) {
  const { tenantId, caseId, chatId, query, limit, related, agreementDetail } = input;
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const recentEvents = caseRef.collection("events").where("version", "<", input.beforeVersion)
    .orderBy("version", "desc").limit(limit + 1);
  const humanEvents = recentEvents.where("kind", "==", "human_message");
  const read = (query: typeof recentEvents) => tx ? tx.get(query) : query.get();
  const events = await read(humanEvents).catch((error: unknown) => {
    // Preserve the former search window while the composite index is building.
    if (!(error instanceof Error) || !/\bquery requires an index\b/i.test(error.message)) throw error;
    return read(recentEvents);
  });
  const incomplete = events.size > limit;
  if (agreementDetail && incomplete) return { entries: [], lastRevision: 0, incomplete };

  const eligible = events.docs.slice(0, limit).map((row) => row.data())
    .filter((row) => isHumanSource(row, tenantId, caseId) && (input.beforeMs === undefined || time(row.createdAt) < input.beforeMs));
  const entries: Array<CaseHistoryEntry & { score: number }> = [];
  let lastRevision = 0;
  for (let offset = 0; offset < eligible.length; offset += 50) {
    const batch = eligible.slice(offset, offset + 50);
    const refs = batch.map((row) => db.collection("messages").doc(row.referenceId));
    const messages = await (tx ? tx.getAll(...refs) : db.getAll(...refs));
    for (const [index, snapshot] of messages.entries()) {
      const row = batch[index];
      const quote = safeDeliveredHumanText(snapshot.data(), tenantId, chatId);
      if (!quote) continue;
      const words = agreementDetail ? normalize(quote) : "";
      if (agreementDetail && agreementChange.test(words)) {
        lastRevision = Math.max(lastRevision, row.version);
        continue;
      }
      const score = agreementDetail
        ? Number(agreementSignals[agreementDetail].test(words) && agreementConfirmation.test(words) && !tentativeAgreement.test(words))
        : topicMatches(query, quote);
      if (score > 0) entries.push({ sourceId: row.sourceId, messageId: snapshot.id, version: row.version,
        quote, score, ...(related ? { related } : {}) });
    }
  }
  return { entries, lastRevision, incomplete };
}

async function recoverIndirectAgreement(db: Firestore, input: { tenantId: string; caseId: string; chatId: string;
  beforeVersion: number; query: string; agreementDetail: AgreementDetail }, tx?: Transaction) {
  const result = await searchHistory(db, { ...input, limit: maxHumanHistoryEvents }, tx);
  const distinct = new Set(result.entries.map((entry) => normalize(entry.quote)));
  const first = result.entries[0];
  const entries: CaseHistoryEntry[] = [];
  if (!result.incomplete && distinct.size === 1 && first && first.version > result.lastRevision) {
    const { sourceId, messageId, version, quote } = first;
    entries.push({ sourceId, messageId, version, quote });
  }
  return { entries, incomplete: result.incomplete };
}

/** Historical evidence is separate from the events that can initiate new work. */
export async function recoverCaseHistory(context: CommercialCaseContext, chatId: string, request: CaseContextEvent,
  relationship?: RelationshipHistory, db: Firestore = adminDb): Promise<CaseHistoryEvidence | undefined> {
  const { tenantId, caseId } = context;
  const query = request.message?.text || "";
  const firstAfterReturn = context.agentReturnVersion !== undefined && context.hasEarlierEvents &&
    !context.events.some((event) => event.kind === "customer_message" && event.requiresHumanReview !== true &&
      event.version > context.agentReturnVersion! && event.version < request.version);
  if (!chatId || request.kind !== "customer_message" || request.requiresHumanReview === true ||
      !(asksAboutConversationHistory(query) || firstAfterReturn)) return undefined;
  const agreementDetail = indirectAgreementDetail(query);
  if (agreementDetail) {
    const result = await recoverIndirectAgreement(db, { tenantId, caseId, chatId,
      beforeVersion: request.version, query, agreementDetail });
    return { triggerSourceId: request.sourceId, agreementDetail, ...result };
  }
  if (!topicWords(query).length) return { triggerSourceId: request.sourceId, entries: [], incomplete: false };
  const requestedChannel = relatedHistoryRequest(normalize(query), relationship?.currentChannel);
  const related = requestedChannel ? (relationship?.relatedCases || [])
    .filter((row) => requestedChannel === "any" || row.channel === requestedChannel) : [];
  const beforeMs = requestedChannel ? time((await db.collection("commercial_cases_v1").doc(digest(tenantId, caseId))
    .collection("events").doc(digest(request.sourceId)).get()).get("createdAt")) : undefined;
  const results = requestedChannel ? await Promise.all(related.slice(0, 2).map((row) => searchHistory(db, {
    tenantId, caseId: row.caseId, chatId: row.chatId, beforeVersion: row.version + 1, beforeMs, query, limit: 120,
    related: { caseId: row.caseId, chatId: row.chatId, channel: row.channel, authority: row.historyAuthority },
  }))) : [await searchHistory(db, { tenantId, caseId, chatId, beforeVersion: request.version, query, limit: maxHumanHistoryEvents })];
  const entries = results.flatMap((result) => result.entries);
  entries.sort((a, b) => b.score - a.score || (a.related?.caseId === b.related?.caseId ? b.version - a.version : 0));
  const seen = new Set<string>();
  const distinct = entries.filter((entry) => {
    const key = normalize(entry.quote);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { triggerSourceId: request.sourceId, entries: distinct.slice(0, maxResults).map(({ sourceId, messageId, version, quote, related }) =>
    ({ sourceId, messageId, version, quote, ...(related ? { related } : {}) })),
    incomplete: results.some((result) => result.incomplete) || distinct.length > maxResults ||
      Boolean(requestedChannel && (relationship?.incomplete || related.length > 2)) };
}

export function renderCaseHistoryReply(quote: string, related = false) {
  return `Encontrei este registro da nossa equipe ${related ? "em outro atendimento" : "na conversa"}. “${quote}” Se quiser seguir agora, podemos conferir se a condição continua valendo.`;
}

/** Rechecks the original customer request and the exact delivered team text before releasing an external send. */
export async function verifyCaseHistoryReply(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: { tenantId: string; caseId: string; chatId: string; caseVersion: number; agentReturnVersion?: number;
    proof: CaseHistoryReplyProof; text?: string }) {
  const { tenantId, caseId, chatId, proof } = input;
  for (const id of [proof.sourceId, proof.triggerSourceId, proof.messageId,
    ...(proof.related ? [proof.related.caseId, proof.related.chatId] : [])]) {
    if (typeof id !== "string" || !id || id.length > 240 || id.includes("/")) throw new Error("invalid_case_history_reply");
  }
  const related = proof.related;
  const sourceCase = related ? db.collection("commercial_cases_v1").doc(digest(tenantId, related.caseId)) : caseRef;
  const [source, trigger, message] = await tx.getAll(sourceCase.collection("events").doc(digest(proof.sourceId)),
    caseRef.collection("events").doc(digest(proof.triggerSourceId)), db.collection("messages").doc(proof.messageId));
  const entry = source.data(), request = trigger.data();
  if (!entry || !isHumanSource(entry, tenantId, related?.caseId || caseId) || entry.sourceId !== proof.sourceId || entry.referenceId !== proof.messageId ||
      !request || request.tenantId !== tenantId || request.caseId !== caseId || request.kind !== "customer_message" ||
      request.sourceId !== proof.triggerSourceId || request.requiresHumanReview === true ||
      !(request.version <= input.caseVersion) ||
      !(related ? time(entry.createdAt) < time(request.createdAt) : entry.version < request.version) ||
      (input.agentReturnVersion !== undefined && request.version <= input.agentReturnVersion) ||
      typeof request.referenceId !== "string" || !request.referenceId || request.referenceId.includes("/")) {
    throw new Error("stale_case_history_reply");
  }
  const question = (await tx.get(db.collection("messages").doc(request.referenceId))).data();
  const quote = safeDeliveredHumanText(message.data(), tenantId, related?.chatId || chatId);
  if (!quote || quote !== proof.quote || input.text !== renderCaseHistoryReply(quote, Boolean(related)) || question?.tenantId !== tenantId ||
      question.chatId !== chatId || question.sender !== "client" || isHiddenHistoryMessage(question) ||
      typeof question.text !== "string" || !asksAboutConversationHistory(question.text)) throw new Error("stale_case_history_reply");
  const agreementDetail = indirectAgreementDetail(question.text);
  if (agreementDetail !== proof.agreementDetail) throw new Error("stale_case_history_reply");
  if (agreementDetail) {
    if (related) throw new Error("stale_case_history_reply");
    const { entries } = await recoverIndirectAgreement(db, { tenantId, caseId, chatId,
      beforeVersion: request.version, query: question.text, agreementDetail }, tx);
    if (entries[0]?.sourceId !== proof.sourceId || entries[0]?.messageId !== proof.messageId || entries[0]?.quote !== quote) {
      throw new Error("stale_case_history_reply");
    }
  } else if (!topicMatches(question.text, quote)) {
    throw new Error("stale_case_history_reply");
  }
  if (related) {
    const requested = relatedHistoryRequest(normalize(question.text), "whatsapp");
    const [sourceCaseState, ...chats] = await tx.getAll(sourceCase, db.collection("chats").doc(chatId), db.collection("chats").doc(related.chatId));
    if (related.caseId === caseId || !requested || (requested !== "any" && requested !== related.channel) ||
        sourceCaseState.get("tenantId") !== tenantId || sourceCaseState.get("caseId") !== related.caseId ||
        sourceCaseState.get("primaryChatId") !== related.chatId || !(entry.version <= sourceCaseState.get("version")) ||
        String(chats[1].get("channel")).toLowerCase() !== related.channel ||
        !related.authority || await historyChatAuthority(tenantId, [chats[0], chats[1]], (ref) => tx.get(ref)) !== related.authority) {
      throw new Error("stale_case_history_reply");
    }
  } else if (relatedHistoryRequest(normalize(question.text), "whatsapp")) {
    throw new Error("stale_case_history_reply");
  }
}
