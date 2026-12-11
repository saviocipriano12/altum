import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { StoredCommercialDecision } from "./decision-store";
import { verifiedOfferDocument, type OfferMatch } from "./offer-specialist";

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: string, field: string): string {
  const result = value.trim();
  if (!result || result.length > 240 || result.includes("/")) throw new Error(`invalid_${field}`);
  return result;
}

function choiceNumber(text: string, count: number): number | null {
  const match = text.trim().match(/^(?:op(?:ç|c)(?:ã|a)o\s+)?([1-6])\s*[.!]?$/iu);
  const number = match ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(number) && number >= 1 && number <= count ? number : null;
}

export type OfferSelection = {
  tenantId: string;
  caseId: string;
  customerSourceId: string;
  offerSourceId: string;
  actionId: string;
  taskId: string;
  sourceCheckedAt: string;
  choiceNumber: number;
  offer: OfferMatch;
  caseVersion: number;
  status: "offer_selected_next_step_unconfirmed";
  createdAt: unknown;
};

export type OfferNextStep = "checkout" | "appointment" | "proposal" | "human_handoff";

function normalizeReply(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()
    .replace(/[.!?]+$/u, "").replace(/\s+/g, " ").trim();
}

function uniqueChoice<T>(options: T[], matches: (option: T) => boolean) {
  const choices = options.flatMap((option, index) => matches(option) ? [index + 1] : []);
  return choices.length === 1 ? choices[0] : null;
}

function namedOfferChoice(text: string, offeredNames: Array<string | null>) {
  const requested = normalizeReply(text).replace(/,? por favor$/u, "")
    .replace(/^(?:eu )?(?:prefiro|escolho|quero ver|quero|gostaria de ver|pode ser) /u, "");
  const withoutArticle = (name: string) => name.replace(/^(?:o|a) /u, "");
  return uniqueChoice(offeredNames, (name) => Boolean(name &&
    withoutArticle(normalizeReply(name)) === withoutArticle(requested)));
}

const nextStepRequests: Record<OfferNextStep, RegExp> = {
  appointment: /^(?:(?:eu )?(?:quero|gostaria de|queria|posso|podemos) |pode )?(?:(?:agendar|marcar) (?:(?:uma|a) )?(?:visita|conversa|reuniao)|visitar)(?: (?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?)?(?: (?:as|pelas) (?:[01]?\d|2[0-3])(?:h(?:[0-5]\d)?|:[0-5]\d)?)?$/u,
  proposal: /^(?:(?:eu )?(?:quero|gostaria de|queria) |(?:pode|consegue) (?:me )?)?(?:(?:receber|solicitar|pedir|enviar|mandar) )?(?:(?:uma|a) )?proposta$/u,
  checkout: /^(?:(?:eu )?(?:quero|gostaria de) (?:comprar|contratar|finalizar a compra)|(?:pode )?(?:me )?(?:manda|mandar|envia|enviar) o link(?: para (?:comprar|contratar))?|finalizar pelo link oficial)$/u,
  human_handoff: /^(?:(?:eu )?(?:quero|gostaria de|queria) )?falar com (?:uma pessoa da equipe|um atendente|uma atendente|um vendedor|uma vendedora)$/u,
};

function nextStepChoice(text: string, options: OfferNextStep[]) {
  const requested = normalizeReply(text).replace(/,? por favor$/u, "");
  return uniqueChoice(options, (step) => nextStepRequests[step]?.test(requested));
}

export type OfferNextStepSelection = {
  tenantId: string;
  caseId: string;
  customerSourceId: string;
  offerSourceId: string;
  offerSelectionSourceId: string;
  actionId: string;
  choiceNumber: number;
  nextStep: OfferNextStep;
  customerRequest?: string;
  caseVersion: number;
  status: "next_step_selected_pending_fulfillment";
  createdAt: unknown;
};

/** Binds the customer's choice to the exact source-backed offer they saw. */
export async function recordOfferSelection(input: {
  tenantId: string; caseId: string; offerSourceId: string; customerSourceId: string;
}, db: Firestore = adminDb): Promise<{ status: "selected" | "duplicate"; selection: OfferSelection }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const offerSourceId = id(input.offerSourceId, "offer_source_id");
  const customerSourceId = id(input.customerSourceId, "customer_source_id");
  if (offerSourceId === customerSourceId) throw new Error("offer_choice_source_conflict");
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const offerEventRef = caseRef.collection("events").doc(hash(offerSourceId));
  const customerEventRef = caseRef.collection("events").doc(hash(customerSourceId));
  const decisionRef = caseRef.collection("decisions").doc(hash(offerSourceId));
  const selectionRef = caseRef.collection("offer_selections").doc(hash(customerSourceId));
  const selectionEventRef = caseRef.collection("events").doc(hash(`offer-selection:${customerSourceId}`));
  return db.runTransaction(async (tx) => {
    const [caseSnap, offerEventSnap, customerEventSnap, decisionSnap, existingSnap, selectionEventSnap] = await Promise.all([
      tx.get(caseRef), tx.get(offerEventRef), tx.get(customerEventRef), tx.get(decisionRef),
      tx.get(selectionRef), tx.get(selectionEventRef),
    ]);
    const state = caseSnap.data(), offerEvent = offerEventSnap.data(), customerEvent = customerEventSnap.data();
    const decision = decisionSnap.data() as StoredCommercialDecision | undefined;
    if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        offerEvent?.tenantId !== tenantId || offerEvent.caseId !== caseId ||
        offerEvent.sourceId !== offerSourceId || offerEvent.kind !== "specialist_result" ||
        offerEvent.roleId !== "offers" || customerEvent?.tenantId !== tenantId ||
        customerEvent.caseId !== caseId || customerEvent.sourceId !== customerSourceId ||
        customerEvent.kind !== "customer_message" || customerEvent.requiresHumanReview || decision?.tenantId !== tenantId ||
        decision.caseId !== caseId || decision.sourceId !== offerSourceId || decision.status !== "applied" ||
        decision.decision.outcome !== "present_offer_candidates" || !decision.resultId) {
      throw new Error("offer_choice_unavailable");
    }
    if (existingSnap.exists) {
      const previous = existingSnap.data() as OfferSelection;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId ||
          previous.customerSourceId !== customerSourceId || previous.offerSourceId !== offerSourceId) {
        throw new Error("offer_choice_conflict");
      }
      return { status: "duplicate" as const, selection: previous };
    }
    if (selectionEventSnap.exists || state.version !== customerEvent.version ||
        offerEvent.version >= customerEvent.version) throw new Error("stale_offer_choice");
    const actionId = decision.resultId;
    const outboundMessageId = hash(tenantId, caseId, actionId, "outbound");
    const [taskSnap, actionSnap, outboundEventSnap, outboundMessageSnap, customerMessageSnap] = await Promise.all([
      tx.get(caseRef.collection("tasks").doc(hash(offerEvent.referenceId))),
      tx.get(caseRef.collection("actions").doc(hash(actionId))),
      tx.get(caseRef.collection("events").doc(hash(`message:${outboundMessageId}`))),
      tx.get(db.collection("messages").doc(outboundMessageId)),
      tx.get(db.collection("messages").doc(customerEvent.referenceId)),
    ]);
    const task = taskSnap.data(), action = actionSnap.data(), outboundEvent = outboundEventSnap.data();
    const outboundMessage = outboundMessageSnap.data(), customerMessage = customerMessageSnap.data();
    const evidence = task?.result;
    if (task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== offerEvent.referenceId ||
        task.roleId !== "offers" || task.taskKind !== "offer_search" || task.status !== "completed" ||
        evidence?.source !== "tenant_offer_directory" || evidence.status !== "matches" ||
        action?.tenantId !== tenantId || action.caseId !== caseId || action.actionId !== actionId ||
        action.kind !== "send_text" || !["accepted", "delivered"].includes(action.status) ||
        action.text !== decision.decision.text || action.offerProof?.taskId !== task.taskId ||
        outboundEvent?.kind !== "assistant_message" || outboundEvent.referenceId !== outboundMessageId ||
        outboundEvent.tenantId !== tenantId || outboundEvent.caseId !== caseId ||
        outboundEvent.version <= offerEvent.version || outboundEvent.version >= customerEvent.version ||
        outboundMessage?.tenantId !== tenantId || outboundMessage.commercialActionId !== actionId ||
        outboundMessage.text !== action.text || outboundMessage.aiGenerated !== true ||
        customerMessage?.tenantId !== tenantId || customerMessage.sender !== "client" ||
        customerMessage.chatId !== outboundMessage.chatId || customerMessage.chatId !== state.primaryChatId) {
      throw new Error("offer_choice_evidence_invalid");
    }
    const between = await tx.get(caseRef.collection("events")
      .where("version", ">", outboundEvent.version).where("version", "<", customerEvent.version).limit(81));
    if (between.size > 80 || between.docs.some((row) =>
      ["customer_message", "human_message", "assistant_message", "automation_message", "owner_transferred"].includes(row.data().kind))) {
      throw new Error("offer_choice_intervening_message");
    }
    const customerText = String(customerMessage.text || "");
    const offered = decision.decision.offerIds.map((id) =>
      (evidence.matches as OfferMatch[]).find((item) => item.documentId === id));
    const number = choiceNumber(customerText, offered.length) ??
      namedOfferChoice(customerText, offered.map((item) => item?.name || null));
    if (!number) throw new Error("offer_choice_needs_clarification");
    const documentId = decision.decision.offerIds[number - 1];
    const match = offered[number - 1];
    const current = (await tx.get(db.collection("kb_docs").doc(documentId))).data();
    const verified = current && verifiedOfferDocument(documentId, current, tenantId);
    if (!match || !verified || match.sourceHash !== verified.sourceHash ||
        decision.decision.sourceHashes[number - 1] !== verified.sourceHash ||
        new Set(decision.decision.offerIds).size !== decision.decision.offerIds.length) {
      throw new Error("offer_choice_source_changed");
    }
    const version = state.version + 1, now = FieldValue.serverTimestamp();
    const selection: OfferSelection = { tenantId, caseId, customerSourceId, offerSourceId,
      actionId, taskId: task.taskId, sourceCheckedAt: evidence.checkedAt,
      choiceNumber: number, offer: verified,
      caseVersion: version, status: "offer_selected_next_step_unconfirmed", createdAt: now };
    tx.update(caseRef, { version, updatedAt: now });
    tx.create(selectionRef, selection);
    tx.create(selectionEventRef, { tenantId, caseId, sourceId: `offer-selection:${customerSourceId}`,
      kind: "system_event", referenceId: customerSourceId, version, createdAt: now });
    return { status: "selected" as const, selection };
  });
}

export async function getOfferSelections(input: { tenantId: string; caseId: string },
  db: Firestore = adminDb): Promise<OfferSelection[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const rows = await db.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("offer_selections").limit(101).get();
  if (rows.size > 100) throw new Error("offer_selection_limit_exceeded");
  return rows.docs.map((row) => {
    const selection = row.data();
    if (selection.tenantId !== tenantId || selection.caseId !== caseId) throw new Error("offer_selection_scope_conflict");
    return selection as OfferSelection;
  }).sort((a, b) => a.caseVersion - b.caseVersion);
}

/** Binds a reply to the exact continuation menu delivered after an offer selection. */
export async function recordOfferNextStepSelection(input: {
  tenantId: string; caseId: string; offerSourceId: string; customerSourceId: string;
  expectedNextStep?: OfferNextStepSelection["nextStep"];
}, db: Firestore = adminDb): Promise<{ status: "selected" | "duplicate"; selection: OfferNextStepSelection }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const offerSourceId = id(input.offerSourceId, "offer_source_id");
  const customerSourceId = id(input.customerSourceId, "customer_source_id");
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const offerEventRef = caseRef.collection("events").doc(hash(offerSourceId));
  const customerEventRef = caseRef.collection("events").doc(hash(customerSourceId));
  const decisionRef = caseRef.collection("decisions").doc(hash(offerSourceId));
  const selectionRef = caseRef.collection("offer_next_step_selections").doc(hash(customerSourceId));
  const selectionEventRef = caseRef.collection("events").doc(hash(`offer-next-step:${customerSourceId}`));
  return db.runTransaction(async (tx) => {
    const [caseSnap, offerEventSnap, customerEventSnap, decisionSnap, existingSnap, selectionEventSnap] = await Promise.all([
      tx.get(caseRef), tx.get(offerEventRef), tx.get(customerEventRef), tx.get(decisionRef),
      tx.get(selectionRef), tx.get(selectionEventRef),
    ]);
    const state = caseSnap.data(), offerEvent = offerEventSnap.data(), customerEvent = customerEventSnap.data();
    const decision = decisionSnap.data() as StoredCommercialDecision | undefined;
    if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        offerEvent?.tenantId !== tenantId || offerEvent.caseId !== caseId ||
        offerEvent.sourceId !== offerSourceId || offerEvent.kind !== "customer_message" ||
        customerEvent?.tenantId !== tenantId || customerEvent.caseId !== caseId ||
        customerEvent.sourceId !== customerSourceId || customerEvent.kind !== "customer_message" || customerEvent.requiresHumanReview ||
        decision?.tenantId !== tenantId || decision.caseId !== caseId || decision.sourceId !== offerSourceId ||
        decision.status !== "applied" || decision.decision.outcome !== "present_offer_next_steps" ||
        !decision.resultId) throw new Error("offer_next_step_unavailable");
    if (existingSnap.exists) {
      const previous = existingSnap.data() as OfferNextStepSelection;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId ||
          previous.customerSourceId !== customerSourceId || previous.offerSourceId !== offerSourceId) {
        throw new Error("offer_next_step_conflict");
      }
      if (input.expectedNextStep && previous.nextStep !== input.expectedNextStep) throw new Error("offer_next_step_needs_clarification");
      return { status: "duplicate" as const, selection: previous };
    }
    if (selectionEventSnap.exists || state.version !== customerEvent.version ||
        offerEvent.version >= customerEvent.version) throw new Error("stale_offer_next_step");
    const actionId = decision.resultId;
    const outboundMessageId = hash(tenantId, caseId, actionId, "outbound");
    const [offerSelectionSnap, actionSnap, outboundEventSnap, outboundMessageSnap, customerMessageSnap] = await Promise.all([
      tx.get(caseRef.collection("offer_selections").doc(hash(decision.decision.offerSelectionSourceId))),
      tx.get(caseRef.collection("actions").doc(hash(actionId))),
      tx.get(caseRef.collection("events").doc(hash(`message:${outboundMessageId}`))),
      tx.get(db.collection("messages").doc(outboundMessageId)),
      tx.get(db.collection("messages").doc(customerEvent.referenceId)),
    ]);
    const offerSelection = offerSelectionSnap.data() as OfferSelection | undefined;
    const action = actionSnap.data(), outboundEvent = outboundEventSnap.data();
    const outboundMessage = outboundMessageSnap.data(), customerMessage = customerMessageSnap.data();
    if (offerSelection?.tenantId !== tenantId || offerSelection.caseId !== caseId ||
        offerSelection.customerSourceId !== decision.decision.offerSelectionSourceId ||
        action?.tenantId !== tenantId || action.caseId !== caseId || action.actionId !== actionId ||
        action.kind !== "send_text" || !["accepted", "delivered"].includes(action.status) ||
        action.text !== decision.decision.text || outboundEvent?.kind !== "assistant_message" ||
        outboundEvent.referenceId !== outboundMessageId || outboundEvent.tenantId !== tenantId ||
        outboundEvent.caseId !== caseId || outboundEvent.version <= offerEvent.version ||
        outboundEvent.version >= customerEvent.version || outboundMessage?.tenantId !== tenantId ||
        outboundMessage.commercialActionId !== actionId || outboundMessage.text !== action.text ||
        outboundMessage.aiGenerated !== true || customerMessage?.tenantId !== tenantId ||
        customerMessage.sender !== "client" || customerMessage.chatId !== outboundMessage.chatId ||
        customerMessage.chatId !== state.primaryChatId) throw new Error("offer_next_step_evidence_invalid");
    const between = await tx.get(caseRef.collection("events")
      .where("version", ">", outboundEvent.version).where("version", "<", customerEvent.version).limit(81));
    if (between.size > 80 || between.docs.some((row) =>
      ["customer_message", "human_message", "assistant_message", "automation_message", "owner_transferred"].includes(row.data().kind))) {
      throw new Error("offer_next_step_intervening_message");
    }
    const customerText = String(customerMessage.text || "");
    const numericChoice = choiceNumber(customerText, decision.decision.nextSteps.length);
    const number = numericChoice ?? nextStepChoice(customerText, decision.decision.nextSteps);
    if (!number) throw new Error("offer_next_step_needs_clarification");
    const nextStep = decision.decision.nextSteps[number - 1];
    if (!nextStep || new Set(decision.decision.nextSteps).size !== decision.decision.nextSteps.length) {
      throw new Error("offer_next_step_mismatch");
    }
    if (input.expectedNextStep && nextStep !== input.expectedNextStep) throw new Error("offer_next_step_needs_clarification");
    const version = state.version + 1, now = FieldValue.serverTimestamp();
    const customerRequest = numericChoice ? "" : customerText.replace(/\s+/g, " ").trim().slice(0, 280);
    const selection: OfferNextStepSelection = { tenantId, caseId, customerSourceId, offerSourceId,
      offerSelectionSourceId: offerSelection.customerSourceId, actionId, choiceNumber: number,
      nextStep, caseVersion: version, status: "next_step_selected_pending_fulfillment", createdAt: now,
      ...(customerRequest ? { customerRequest } : {}) };
    tx.update(caseRef, { version, updatedAt: now });
    tx.create(selectionRef, selection);
    tx.create(selectionEventRef, { tenantId, caseId, sourceId: `offer-next-step:${customerSourceId}`,
      kind: "system_event", referenceId: customerSourceId, version, createdAt: now });
    return { status: "selected" as const, selection };
  });
}

export async function getOfferNextStepSelections(input: { tenantId: string; caseId: string },
  db: Firestore = adminDb): Promise<OfferNextStepSelection[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const rows = await db.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("offer_next_step_selections").limit(101).get();
  if (rows.size > 100) throw new Error("offer_next_step_selection_limit_exceeded");
  return rows.docs.map((row) => {
    const selection = row.data();
    if (selection.tenantId !== tenantId || selection.caseId !== caseId) {
      throw new Error("offer_next_step_selection_scope_conflict");
    }
    return selection as OfferNextStepSelection;
  }).sort((a, b) => a.caseVersion - b.caseVersion);
}
