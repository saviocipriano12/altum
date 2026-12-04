import { createHash } from "node:crypto";
import type { DocumentData, Firestore, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { canAccessAssignedCommercialRecord, hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { conversationSourceHref, isConversationMessageId } from "@/lib/conversation-source-link";
import type { TenantMembership } from "@/lib/server/tenant";
import { actionMatchesCommercialOsActivation, commercialOsActivationRefs } from "./activation-readiness";
import { handoffNoticeCollection } from "./handoff-notice";
import { appointmentTimeZone } from "./appointment-wall-time";
import type { CommercialAction } from "./action-store";

export type CommercialOperationItem = {
  itemId: string;
  kind: "approval" | "fulfillment" | "fulfillment_notice" | "proposal_delivery" | "proposal_response" | "proposal_outcome" | "proposal_negotiation" | "proposal_question" | "delivery" |
    "case_work" | "observation" | "repair" | "commitment" | "handoff_notice";
  severity: "critical" | "high" | "normal";
  title: string;
  detail: string;
  contactName?: string;
  assigneeName?: string | null;
  sourceMessageId?: string;
  sourceText?: string;
  suggestedMediaUrl?: string;
  requiresMediaPreview?: boolean;
  recommendedAction: string;
  caseId: string | null;
  chatId: string | null;
  actionId: string | null;
  taskId: string | null;
  responseId?: string | null;
  outcomeReviewId?: string | null;
  negotiationReviewId?: string | null;
  answerReviewId?: string;
  proposedAnswer?: string;
  proposalSummary?: string | null;
  proposalValidUntil?: string | null;
  proposalOutcome?: "accepted" | "declined" | null;
  proposalResponseClassification?: "accept" | "decline" | "question" | "negotiate" | "unrelated" | "unclear" | null;
  reviewRevision: string | null;
  fulfillmentKind: "appointment" | "proposal" | null;
  offerName: string | null;
  suggestedValue: number | null;
  commitmentId: string | null;
  occurredAtMs: number;
  dueAtMs: number | null;
  href: string | null;
};

export type CommercialOperationInbox = {
  generatedAt: string;
  appointmentTimeZone: string | null;
  items: CommercialOperationItem[];
  counts: { total: number; critical: number; approvals: number; fulfillments: number; overdue: number };
  coverageComplete: boolean;
};

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function clean(value: unknown, max = 240): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function sourceMessageId(value: unknown) {
  return isConversationMessageId(value) ? value : undefined;
}

export async function getApprovalSource(action: CommercialAction, db: Firestore = adminDb) {
  const { tenantId, caseId, chatId, actionId } = action;
  if (!chatId) return undefined;
  let messageId = sourceMessageId(action.proposalQuestionAnswerProof?.customerMessageId);
  const eventId = /^decision-([a-f0-9]{64})$/.exec(actionId)?.[1];
  if (!messageId && eventId) {
    // The coordinator derives the action ID from the exact event document key.
    const event = (await db.collection("commercial_cases_v1").doc(digest(tenantId, caseId))
      .collection("events").doc(eventId).get()).data();
    if (event?.tenantId !== tenantId || event.caseId !== caseId || event.kind !== "customer_message"
        || !Number.isSafeInteger(event.version) || event.version >= action.caseVersion
        || digest(event.sourceId) !== eventId) return undefined;
    messageId = sourceMessageId(event.referenceId);
  }
  if (!messageId) return undefined;
  const message = (await db.collection("messages").doc(messageId).get()).data();
  if (message?.tenantId !== tenantId || message.chatId !== chatId || message.sender !== "client") return undefined;
  const text = typeof message.text === "string" && message.text.length <= 6000 ? message.text : undefined;
  return { sourceMessageId: messageId, sourceText: text, href: conversationSourceHref(chatId, messageId) };
}

function time(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "toMillis" in value &&
      typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return (value as { toMillis: () => number }).toMillis();
  }
  return 0;
}

function previewMedia(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch { return undefined; }
  return undefined;
}

function scoped(row: QueryDocumentSnapshot, tenantId: string): DocumentData {
  const data = row.data();
  if (data.tenantId !== tenantId) throw new Error("commercial_operation_scope_conflict");
  return data;
}

function href(chatId: string | null): string | null {
  return chatId ? `/cliente/painel/inbox?chatId=${encodeURIComponent(chatId)}` : null;
}

/** One read model for every condition that requires a person to decide, repair or follow through. */
export async function getCommercialOperationInbox(input: { tenantId: string; limit?: number; nowMs?: number;
  viewer?: TenantMembership },
  db: Firestore = adminDb): Promise<CommercialOperationInbox> {
  const tenantId = clean(input.tenantId), limit = input.limit ?? 80, nowMs = input.nowMs ?? Date.now();
  if (!tenantId || tenantId.includes("/") || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isSafeInteger(nowMs)) throw new Error("invalid_operation_inbox_query");
  const perSource = Math.min(limit + 1, 101);
  const [activationSnapshot, settings] = await Promise.all([
    commercialOsActivationRefs(db, tenantId).headRef.get(), db.collection("tenant_settings").doc(tenantId).get(),
  ]);
  const activation = activationSnapshot.data();
  const suspended = activation?.status === "suspended";
  const inspectStaleWork = suspended || activation?.requiresActionCertificate === true;
  const proposedActions = db.collectionGroup("actions").where("commercialActionSchema", "==", 1)
    .where("tenantId", "==", tenantId).where("status", "==", "proposed");
  const caseWork = db.collection("commercial_os_case_work_v1").where("tenantId", "==", tenantId);
  const [approvals, fulfillments, fulfillmentNotices, proposalDeliveries, proposalResponses, proposalOutcomes, proposalNegotiations, proposalQuestions, deliveries, work, observations,
    repairs, commitments, handoffNotices] =
    await Promise.all([
    (inspectStaleWork ? proposedActions : proposedActions.where("authority", "==", "propose")).limit(perSource).get(),
    db.collection("commercial_os_fulfillment_reviews_v1").where("tenantId", "==", tenantId)
      .where("status", "==", "pending").limit(perSource).get(),
    db.collection("commercial_os_fulfillment_notice_jobs_v1").where("tenantId", "==", tenantId)
      .where("status", "in", ["needs_attention", "projection_pending"]).limit(perSource).get(),
    db.collection("commercial_os_proposal_delivery_jobs_v1").where("tenantId", "==", tenantId)
      .where("status", "in", ["needs_attention", "projection_pending"]).limit(perSource).get(),
    db.collection("commercial_os_proposal_responses_v1").where("tenantId", "==", tenantId)
      .where("status", "in", ["needs_review", "needs_attention"]).limit(perSource).get(),
    db.collection("commercial_os_proposal_outcome_reviews_v1").where("tenantId", "==", tenantId)
      .where("status", "in", ["pending", "approved_for_apply", "needs_attention"]).limit(perSource).get(),
    db.collection("commercial_os_proposal_negotiation_reviews_v1").where("tenantId", "==", tenantId)
      .where("status", "==", "pending").limit(perSource).get(),
    db.collection("commercial_os_proposal_question_reviews_v1").where("tenantId", "==", tenantId)
      .where("status", "in", ["pending", "needs_human_answer", "approved_for_send", "needs_attention"])
      .limit(perSource).get(),
    db.collectionGroup("actions").where("commercialActionSchema", "==", 1).where("tenantId", "==", tenantId)
      .where("status", "in", ["uncertain", "failed", "rejected"]).limit(perSource).get(),
    (inspectStaleWork ? caseWork.where("status", "in", ["needs_attention", "pending", "retry", "processing"])
      : caseWork.where("status", "==", "needs_attention")).limit(perSource).get(),
    db.collection("commercial_os_observation_jobs_v1").where("tenantId", "==", tenantId)
      .where("status", "==", "needs_attention").limit(perSource).get(),
    db.collection("commercial_os_repairs_v1").doc(tenantId).collection("items")
      .where("status", "==", "needs_attention").limit(perSource).get(),
    db.collectionGroup("commitments").where("commercialCommitmentSchema", "==", 1)
      .where("tenantId", "==", tenantId)
      .where("status", "in", ["open", "reported_done", "escalated"])
      .where("dueAtMs", "<=", nowMs).limit(perSource).get(),
    db.collection(handoffNoticeCollection).where("tenantId", "==", tenantId)
      .where("status", "in", ["failed", "uncertain", "unconfirmed"]).limit(perSource).get(),
  ]);
  const rows: CommercialOperationItem[] = [];
  const pausedActionCases = new Set<string>();
  for (const row of approvals.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), actionId = clean(item.actionId);
    const parked = suspended || !actionMatchesCommercialOsActivation(item, activation);
    if (!caseId || !actionId || (!parked && (item.approvalStatus || item.authority !== "propose"))) continue;
    const chatId = clean(item.chatId) || null;
    if (parked) {
      if (pausedActionCases.has(caseId)) continue;
      pausedActionCases.add(caseId);
      rows.push({ itemId: digest("case_work", tenantId, caseId), kind: "case_work", severity: "high",
        title: "Resposta precisa de atendimento humano",
        detail: "A autorização do envio foi interrompida.",
        recommendedAction: "Abra a conversa, confira as últimas mensagens e assuma o atendimento.",
        caseId, chatId, actionId, taskId: null, reviewRevision: null, fulfillmentKind: null,
        offerName: null, suggestedValue: null, commitmentId: null,
        occurredAtMs: time(item.updatedAt), dueAtMs: null, href: href(chatId) });
      continue;
    }
    rows.push({ itemId: digest("approval", tenantId, caseId, actionId), kind: "approval", severity: "normal",
      title: item.kind === "send_media" ? "Aprovar envio de imagem" : "Aprovar resposta ao cliente",
      detail: "Um colaborador de IA preparou uma ação que exige conferência humana antes do envio.",
      recommendedAction: "Confira o conteúdo e o destinatário; aprove ou rejeite com um motivo.",
      proposedAnswer: typeof item.text === "string" && item.text.length <= 16_000 ? item.text : undefined,
      sourceMessageId: sourceMessageId(item.proposalQuestionAnswerProof?.customerMessageId),
      ...(item.kind === "send_media" ? { requiresMediaPreview: true, suggestedMediaUrl: previewMedia(item.catalogMediaProof?.mediaUrl) } : {}),
      caseId, chatId, actionId, taskId: null,
      reviewRevision: `${row.updateTime.seconds}:${row.updateTime.nanoseconds}`, fulfillmentKind: null,
      offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: href(chatId) });
  }
  for (const row of fulfillments.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), taskId = clean(item.taskId);
    if (!caseId || !taskId || !["appointment", "proposal"].includes(item.fulfillmentKind)) continue;
    const chatId = clean(item.chatId) || null, linked = Boolean(clean(item.leadId));
    const appointment = item.fulfillmentKind === "appointment";
    const evidence = item.evidence && typeof item.evidence === "object" ? item.evidence : {};
    const customerRequest = "customerRequest" in evidence ? clean(evidence.customerRequest, 280) : "";
    const offerName = clean(item.offerName, 140) || null;
    const draft = "draft" in evidence && evidence.draft && typeof evidence.draft === "object"
      ? evidence.draft as Record<string, unknown> : {};
    const priceFrom = "priceFrom" in draft && typeof draft.priceFrom === "number" ? draft.priceFrom : null;
    const priceTo = "priceTo" in draft && typeof draft.priceTo === "number" ? draft.priceTo : null;
    const proposalSummary = [draft.serviceScope, draft.deliverables].map(value => clean(value, 1800)).filter(Boolean).join("\n\n");
    rows.push({ itemId: digest("fulfillment", tenantId, caseId, taskId), kind: "fulfillment",
      severity: linked ? "normal" : "high",
      title: appointment ? "Confirmar horário com o cliente" : "Concluir rascunho de proposta",
      detail: linked && customerRequest ? `${offerName || "Oferta selecionada"}. Cliente pediu “${customerRequest}”`
        : linked ? `${offerName || "Oferta selecionada"} está aguardando conferência humana.`
        : "A conversa ainda precisa ser vinculada a um cliente antes de concluir esta etapa.",
      recommendedAction: appointment
        ? "Confira o pedido, escolha um horário disponível e confirme na Agenda."
        : "Confira escopo, valor e validade antes de criar a proposta em Rascunho.",
      caseId, chatId, actionId: null, taskId,
      reviewRevision: `${row.updateTime.seconds}:${row.updateTime.nanoseconds}`,
      fulfillmentKind: item.fulfillmentKind as "appointment" | "proposal",
      offerName,
      suggestedValue: priceFrom !== null && priceTo !== null && priceFrom === priceTo ? priceFrom : null,
      ...(!appointment && proposalSummary ? { proposalSummary } : {}),
      commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: null, href: href(chatId) });
  }
  for (const row of fulfillmentNotices.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), taskId = clean(item.taskId);
    if (!caseId || !taskId) continue;
    const chatId = clean(item.chatId) || null, actionId = clean(item.actionId) || null;
    const projection = item.status === "projection_pending";
    const change = item.proof?.appointmentChange;
    const changeTitle = change?.kind === "canceled" ? "Aviso de cancelamento pendente"
      : change?.kind === "rescheduled" ? "Aviso de remarcação pendente" : null;
    rows.push({ itemId: digest("fulfillment_notice", tenantId, caseId, taskId, ...(change ? [row.id] : [])),
      kind: "fulfillment_notice", severity: projection ? "high" : "critical",
      title: projection ? "Aviso enviado, registro pendente" : changeTitle || "Confirmação ao cliente não concluída",
      detail: projection
        ? "O WhatsApp aceitou o aviso, mas a conversa ainda precisa refletir esse envio."
        : "A etapa foi confirmada internamente, mas o aviso correspondente não foi concluído com segurança.",
      recommendedAction: projection
        ? "Repare somente o registro interno; não reenvie a mensagem."
        : "Não reenvie automaticamente; confira o canal, a autoridade e o registro confirmado primeiro.",
      caseId, chatId, actionId, taskId, reviewRevision: null,
      fulfillmentKind: ["appointment", "proposal"].includes(item.fulfillmentKind)
        ? item.fulfillmentKind as "appointment" | "proposal" : null,
      offerName: clean(item.proof?.offerName, 140) || null, suggestedValue: null,
      commitmentId: null, occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: href(chatId) });
  }
  for (const row of proposalDeliveries.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), taskId = clean(item.taskId);
    if (!caseId || !taskId) continue;
    const chatId = clean(item.chatId) || null, actionId = clean(item.actionId) || null;
    const projection = item.status === "projection_pending";
    rows.push({ itemId: digest("proposal_delivery", tenantId, clean(item.proposalId)),
      kind: "proposal_delivery", severity: projection ? "high" : "critical",
      title: projection ? "Proposta aceita pelo canal, registro pendente" : "Envio da proposta exige conferência",
      detail: projection
        ? "O WhatsApp aceitou a proposta, mas a conversa e o CRM ainda precisam refletir o envio."
        : "A proposta aprovada não recebeu uma confirmação segura de envio.",
      recommendedAction: projection
        ? "Repare somente a projeção interna; não envie a proposta outra vez."
        : "Confira o recibo do canal antes de preparar uma nova tentativa.",
      caseId, chatId, actionId, taskId, reviewRevision: null, fulfillmentKind: "proposal",
      offerName: clean(item.proof?.content?.title, 140) || null, suggestedValue: null,
      commitmentId: null, occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: href(chatId) });
  }
  for (const row of proposalResponses.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), responseId = clean(item.responseId);
    if (!caseId || !responseId) continue;
    const classification = clean(item.classification);
    const labels: Record<string, string> = { accept: "Possível aceite da proposta",
      decline: "Possível recusa da proposta", question: "Pergunta sobre a proposta",
      negotiate: "Pedido de negociação", unclear: "Resposta à proposta precisa de leitura" };
    rows.push({ itemId: digest("proposal_response", tenantId, responseId), kind: "proposal_response",
      severity: item.status === "needs_attention" ? "high" : classification === "accept" ? "high" : "normal",
      title: labels[classification] || "Cliente respondeu à proposta",
      detail: clean(item.customerMessage, 300) || "O cliente respondeu à proposta enviada.",
      sourceText: clean(item.customerMessage, 6000) || undefined,
      sourceMessageId: sourceMessageId(item.customerMessageId),
      recommendedAction: classification === "accept"
        ? "Confira a mensagem antes de registrar sua interpretação do aceite."
        : "Abra a conversa, confira a mensagem original e responda como responsável comercial.",
      caseId, chatId: clean(item.chatId) || null, actionId: null, taskId: null, responseId,
      proposalResponseClassification: ["accept", "decline", "question", "negotiate", "unrelated", "unclear"]
        .includes(classification) ? classification as "accept" | "decline" | "question" | "negotiate" | "unrelated" | "unclear" : "unclear",
      reviewRevision: `${row.updateTime.seconds}:${row.updateTime.nanoseconds}`,
      fulfillmentKind: "proposal", offerName: null, suggestedValue: null,
      commitmentId: null, occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: href(clean(item.chatId) || null) });
  }
  for (const row of proposalOutcomes.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), outcomeReviewId = clean(item.outcomeReviewId);
    if (!caseId || !outcomeReviewId || !["accepted", "declined"].includes(String(item.outcome))) continue;
    const accepted = item.outcome === "accepted", applying = item.status === "approved_for_apply";
    const attention = item.status === "needs_attention";
    rows.push({ itemId: digest("proposal_outcome", tenantId, outcomeReviewId), kind: "proposal_outcome",
      severity: applying || attention ? "high" : "normal",
      title: attention ? "Resultado comercial precisa de nova conferência"
        : applying ? "Atualização comercial aguardando conclusão"
        : accepted ? "Confirmar aceite comercial" : "Confirmar proposta perdida",
      detail: accepted
        ? "A resposta foi revisada como aceite, mas a proposta ainda não foi aprovada no CRM."
        : "A resposta foi revisada como recusa, mas a proposta ainda não foi marcada como perdida.",
      recommendedAction: attention ? "Confira as mensagens mais recentes e a proposta vigente na conversa."
        : applying
        ? "Não repita a decisão; aguarde a retomada do trabalho registrado."
        : accepted
          ? "Confirme separadamente para marcar a proposta como aprovada e aplicar os efeitos comerciais existentes."
          : "Confirme separadamente para marcar a proposta como perdida, ou descarte se a negociação continuar.",
      caseId, chatId: null, actionId: null, taskId: null, responseId: clean(item.responseId) || null,
      outcomeReviewId, reviewRevision: item.status === "pending"
        ? `${row.updateTime.seconds}:${row.updateTime.nanoseconds}` : null,
      proposalOutcome: accepted ? "accepted" : "declined",
      fulfillmentKind: "proposal", offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: null, href: null });
  }
  for (const row of proposalNegotiations.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId);
    const negotiationReviewId = clean(item.negotiationReviewId);
    if (!caseId || !negotiationReviewId) continue;
    const originalValue = Number(item.content?.totalValue);
    rows.push({ itemId: digest("proposal_negotiation", tenantId, negotiationReviewId),
      kind: "proposal_negotiation", severity: "normal", title: "Preparar contraproposta",
      detail: clean(item.customerMessage, 300) ||
        "O cliente pediu uma mudança na proposta e a interpretação foi conferida pela equipe.",
      sourceText: clean(item.customerMessage, 6000) || undefined,
      recommendedAction: "Defina pessoalmente valor, validade e escopo. A proposta enviada será preservada e uma nova versão ficará em rascunho.",
      caseId, chatId: null, actionId: null, taskId: null, responseId: clean(item.responseId) || null,
      negotiationReviewId, reviewRevision: `${row.updateTime.seconds}:${row.updateTime.nanoseconds}`,
      fulfillmentKind: "proposal", offerName: clean(item.content?.title, 180) || null,
      suggestedValue: Number.isFinite(originalValue) ? originalValue : null,
      proposalSummary: clean(item.content?.summary, 4000) || null,
      proposalValidUntil: clean(item.content?.validUntil, 10) || null,
      commitmentId: null, occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: null });
  }
  for (const row of proposalQuestions.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), answerReviewId = clean(item.answerReviewId);
    if (!caseId || row.id !== answerReviewId) continue;
    const approved = item.status === "approved_for_send", attention = item.status === "needs_attention";
    const proposedAnswer = item.status === "pending" && typeof item.answerText === "string" && item.answerText.length <= 16_000
      ? item.answerText : "";
    rows.push({ itemId: digest("proposal_question", tenantId, answerReviewId), kind: "proposal_question",
      severity: attention ? "high" : "normal",
      title: approved ? "Resposta aprovada aguardando envio" : attention ? "Conferir envio da resposta"
        : proposedAnswer ? "Conferir resposta à pergunta" : "Responder pergunta da proposta",
      detail: clean(item.customerMessage, 6000),
      sourceText: clean(item.customerMessage, 6000) || undefined,
      sourceMessageId: sourceMessageId(item.proof?.customerMessageId ?? item.customerMessageId),
      recommendedAction: approved ? "Acompanhe o envio pela conversa."
        : attention ? "Confira a conversa e o recibo do canal antes de encerrar a pendência."
        : proposedAnswer ? "Confira o texto e as últimas mensagens antes de autorizar o envio."
        : "Abra a conversa, responda com as condições confirmadas e conclua a pendência.",
      caseId, chatId: null, actionId: null, taskId: null, fulfillmentKind: "proposal",
      reviewRevision: approved ? null : `${row.updateTime.seconds}:${row.updateTime.nanoseconds}`,
      answerReviewId, ...(proposedAnswer ? { proposedAnswer } : {}),
      offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt), dueAtMs: null, href: null });
  }
  for (const row of handoffNotices.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), chatId = clean(item.chatId);
    if (!caseId || !chatId) continue;
    const failed = item.status === "failed";
    rows.push({ itemId: digest("handoff_notice", tenantId, row.id), kind: "handoff_notice", severity: "high",
      title: failed ? "Aviso ao vendedor não entregue" : "Aviso ao vendedor sem confirmação",
      detail: failed ? "A conversa já está com a equipe, mas o aviso pelo WhatsApp falhou."
        : "A conversa já está com a equipe. O WhatsApp ainda não confirmou a entrega do aviso.",
      recommendedAction: "Abra a conversa e confirme o atendimento diretamente com o vendedor.",
      caseId, chatId, actionId: null, taskId: null, reviewRevision: null, fulfillmentKind: null,
      offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: null, href: href(chatId) });
  }
  for (const row of deliveries.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), actionId = clean(item.actionId);
    if (!caseId || !actionId) continue;
    const chatId = clean(item.chatId) || null, uncertain = item.status === "uncertain";
    rows.push({ itemId: digest("delivery", tenantId, caseId, actionId), kind: "delivery",
      severity: uncertain ? "critical" : "high",
      title: uncertain ? "Envio sem confirmação" : item.status === "rejected" ? "Envio rejeitado" : "Envio falhou",
      detail: uncertain ? "O provedor não confirmou se a mensagem chegou; reenviar pode duplicar o contato."
        : "A ação não foi entregue ao cliente e precisa de revisão.",
      recommendedAction: uncertain ? "Confira o WhatsApp e os recibos antes de qualquer novo envio."
        : "Revise canal, conteúdo e destino antes de preparar uma nova ação.",
      caseId, chatId, actionId, taskId: null, reviewRevision: null, fulfillmentKind: null,
      offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt),
      dueAtMs: null, href: href(chatId) });
  }
  for (const row of work.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId);
    const parked = suspended || item.lastOutcome === "commercial_os_suspended" ||
      !actionMatchesCommercialOsActivation(item, activation);
    if (!caseId || pausedActionCases.has(caseId) || (!parked && item.status !== "needs_attention")) continue;
    rows.push({ itemId: digest("case_work", tenantId, caseId), kind: "case_work", severity: "high",
      title: parked ? "Atendimento precisa da equipe" : "Atendimento interrompido",
      detail: parked ? "A autorização da IA para este trabalho foi interrompida."
        : "O motor não conseguiu concluir a próxima etapa com segurança.",
      recommendedAction: "Abra a conversa, assuma o atendimento e confira a pendência registrada.",
      caseId, chatId: null, actionId: null, taskId: null, reviewRevision: null,
      fulfillmentKind: null, offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt), dueAtMs: null, href: null });
  }
  for (const row of observations.docs) {
    const item = scoped(row, tenantId), chatId = clean(item.chatId) || null;
    const inbound = item.kind === "customer_message";
    rows.push({ itemId: digest("observation", tenantId, row.id), kind: "observation", severity: "critical",
      title: inbound ? "Mensagem recebida precisa de atendimento" : "Autoria de mensagem não confirmada",
      detail: inbound ? "A mensagem chegou à conversa, mas o atendimento automático não pôde ser iniciado."
        : "Não foi possível provar se uma mensagem do número conectado veio da equipe ou da automação.",
      recommendedAction: inbound ? "Abra a conversa e confira a última solicitação do cliente."
        : "Confira a conversa no WhatsApp antes de permitir que a IA continue.",
      caseId: null, chatId, actionId: null, taskId: null, reviewRevision: null,
      fulfillmentKind: null, offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: null, href: href(chatId) });
  }
  for (const row of repairs.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), actionId = clean(item.actionId);
    if (!caseId || !actionId) continue;
    const deferredHandoff = item.kind === "deferred_handoff";
    const whatsappReceipt = item.kind === "whatsapp_receipt";
    rows.push({ itemId: digest("repair", tenantId, caseId, actionId, clean(item.kind)), kind: "repair",
      severity: "high", title: deferredHandoff ? "Passagem para a equipe está pendente"
        : whatsappReceipt ? "Entrega no WhatsApp sem confirmação" : "Registro do envio precisa de reparo",
      detail: deferredHandoff
        ? "A atribuição para a pessoa responsável ainda não foi concluída. Confira também o status do aviso ao cliente."
        : whatsappReceipt ? "O canal aceitou a mensagem. A confirmação de entrega ainda está pendente."
          : "O canal respondeu, mas a atualização interna não pôde ser concluída automaticamente.",
      recommendedAction: deferredHandoff
        ? "Confira se a pessoa está ativa e pode atender este canal; depois processe a passagem novamente."
        : whatsappReceipt ? "Abra a conversa e confira o status no WhatsApp antes de decidir se precisa responder novamente."
          : "Confira o recibo do canal e execute o reparo sem reenviar a mensagem.",
      caseId, chatId: null, actionId, taskId: null, reviewRevision: null,
      fulfillmentKind: null, offerName: null, suggestedValue: null, commitmentId: null,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: null, href: null });
  }
  for (const row of commitments.docs) {
    const item = scoped(row, tenantId), caseId = clean(item.caseId), commitmentId = clean(item.commitmentId);
    if (!caseId || !commitmentId || !Number.isSafeInteger(item.dueAtMs)) continue;
    rows.push({ itemId: digest("commitment", tenantId, caseId, commitmentId), kind: "commitment", severity: "high",
      title: "Compromisso vencido", detail: clean(item.title, 300) || "Uma promessa feita ao cliente venceu.",
      recommendedAction: "Cumpra a promessa ou avise o cliente e registre a nova responsabilidade.",
      caseId, chatId: null, actionId: null, taskId: null, reviewRevision: null,
      fulfillmentKind: null, offerName: null, suggestedValue: null, commitmentId,
      occurredAtMs: time(item.updatedAt) || time(item.createdAt), dueAtMs: Number(item.dueAtMs), href: null });
  }

  const caseIds = [...new Set(rows.filter((item) => !item.chatId && item.caseId).map((item) => item.caseId!))];
  if (caseIds.length) {
    const cases = await db.getAll(...caseIds.map((caseId) =>
      db.collection("commercial_cases_v1").doc(digest(tenantId, caseId))));
    const chats = new Map(cases.map((snapshot) => [clean(snapshot.data()?.caseId),
      snapshot.data()?.tenantId === tenantId ? clean(snapshot.data()?.primaryChatId) : ""]));
    for (const item of rows) {
      if (!item.chatId && item.caseId) {
        item.chatId = chats.get(item.caseId) || null;
        item.href = href(item.chatId);
      }
    }
  }
  const severity = { critical: 0, high: 1, normal: 2 } as const;
  const viewer = input.viewer;
  if (viewer && (viewer.tenantId !== tenantId || !viewer.userId)) throw new Error("commercial_operation_scope_conflict");
  let visible = rows;
  if (viewer && !hasTeamWideCommercialAccess(viewer)) {
    const chatIds = [...new Set(rows.flatMap((row) => row.chatId && !row.chatId.includes("/") ? [row.chatId] : []))];
    const chats = chatIds.length ? await db.getAll(...chatIds.map((chatId) => db.collection("chats").doc(chatId))) : [];
    const channelIds = [...new Set(chats.flatMap((snap) => {
      const channelId = snap.data()?.tenantId === tenantId ? clean(snap.data()?.channelId) : "";
      return channelId && !channelId.includes("/") ? [channelId] : [];
    }))];
    const channels = channelIds.length
      ? await db.getAll(...channelIds.map((channelId) => db.collection("tenant_channels").doc(channelId))) : [];
    const channelById = new Map(channels.map((snap) => [snap.id, snap.data()]));
    const allowed = new Set(chats.filter((snap) => {
      const chat = snap.data();
      if (chat?.tenantId !== tenantId) return false;
      const channelId = clean(chat.channelId);
      const channel = channelById.get(channelId);
      if (channelId && channel?.tenantId !== tenantId) return false;
      const record = channel ? { ...chat, channelScope: channel.channelScope, channelOwnerUserId: channel.ownerUserId } : chat;
      return canAccessAssignedCommercialRecord(viewer, viewer.userId, record);
    }).map((snap) => snap.id));
    visible = rows.filter((row) => row.chatId && allowed.has(row.chatId));
  }
  visible.sort((left, right) => severity[left.severity] - severity[right.severity] ||
    (left.dueAtMs ?? left.occurredAtMs) - (right.dueAtMs ?? right.occurredAtMs));
  const coverageComplete = visible.length <= limit && [approvals, fulfillments, fulfillmentNotices, proposalDeliveries, proposalResponses, proposalOutcomes, proposalNegotiations, proposalQuestions, deliveries, work,
    observations, repairs, commitments, handoffNotices]
    .every((snapshot) => snapshot.size < perSource);
  const items = visible.slice(0, limit);
  if (viewer) {
    const chatIds = [...new Set(items.flatMap(item => item.chatId && !item.chatId.includes("/") ? [item.chatId] : []))];
    const chats = chatIds.length ? await db.getAll(...chatIds.map(chatId => db.collection("chats").doc(chatId))) : [];
    const chatById = new Map(chats.filter(chat => chat.data()?.tenantId === tenantId).map(chat => [chat.id, chat.data()]));
    for (const item of items) {
      const chat = item.chatId ? chatById.get(item.chatId) : undefined;
      if (!chat) continue;
      item.contactName = clean(chat.contactName, 180) || undefined;
      item.assigneeName = clean(chat.assignedUserName, 180) || null;
      if (item.sourceMessageId) item.href = conversationSourceHref(item.chatId, item.sourceMessageId);
    }
  }
  return { generatedAt: new Date(nowMs).toISOString(), appointmentTimeZone: appointmentTimeZone(settings.get("timezone")), items,
    counts: { total: items.length, critical: items.filter((item) => item.severity === "critical").length,
      approvals: items.filter((item) => item.kind === "approval").length,
      fulfillments: items.filter((item) => item.kind === "fulfillment" ||
        item.kind === "fulfillment_notice" || item.kind === "proposal_delivery" ||
        item.kind === "proposal_response" || item.kind === "proposal_outcome" ||
         item.kind === "proposal_negotiation" || item.kind === "proposal_question").length,
      overdue: items.filter((item) => item.kind === "commitment").length }, coverageComplete };
}
