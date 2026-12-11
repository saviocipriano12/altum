import type { DocumentData, DocumentReference, Firestore, Timestamp, Transaction } from "firebase-admin/firestore";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { conversationSourceHref, scopeConversationSourceHref } from "@/lib/conversation-source-link";
import { isHandoffId, readCurrentHandoffSources } from "./handoff-evidence";
import { proposalDeliveryContentHash, proposalDeliveryDigest, proposalValidityState } from "./proposal-delivery-contract";

const invalidSource = () => new RouteAuthError(409, "PROPOSAL_MUTATION_CONFLICT", "A mensagem usada na decisão comercial precisa ser reconferida.");
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const version = (stamp: Timestamp) => `${String(stamp.seconds).padStart(12, "0")}:${String(stamp.nanoseconds).padStart(9, "0")}`;

export async function readProposalOutcomeEvidence(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: { tenantId: string; caseId: string; accepted: boolean; state: DocumentData; budget: DocumentData; response: DocumentData }) {
  const { tenantId, caseId, state, budget, response, accepted } = input;
  if (!isHandoffId(state.primaryChatId) || !Number.isSafeInteger(state.version) || !isHandoffId(response.customerSourceId)) {
    throw invalidSource();
  }
  const events = caseRef.collection("events");
  const [event, sources] = await Promise.all([
    tx.get(events.doc(proposalDeliveryDigest(response.customerSourceId))),
    readCurrentHandoffSources(tx, db, caseRef, { tenantId, caseId, chatId: state.primaryChatId,
      caseVersion: state.version }, [response.customerSourceId]),
  ]);
  const source = sources.get(response.customerSourceId);
  const message = source?.text?.trim().slice(0, 6000);
  if (source?.kind !== "customer_message" || source.referenceId !== response.customerMessageId ||
      !message || message !== response.customerMessage || !event.createTime || !source.messageCreatedAt || !source.messageUpdatedAt ||
      source.messageCreatedAt.valueOf() > event.createTime.valueOf()) throw invalidSource();
  const newer = await tx.get(events.where("version", ">", source.version).limit(40));
  if (newer.size === 40 || newer.docs.some(doc => doc.get("kind") === "customer_message")) {
    throw new RouteAuthError(409, "PROPOSAL_MUTATION_CONFLICT", "O cliente enviou nova mensagem após a resposta à proposta. Revise antes de concluir.");
  }
  const proposal = { title: clean(budget.titulo, 180), summary: clean(budget.resumo, 4000),
    totalValue: Number(budget.valorTotal), validUntil: clean(budget.validade, 10) || null };
  const hash = proposalDeliveryContentHash(proposal);
  if (budget.valorTotal == null || budget.valorTotal === "" || !Number.isFinite(proposal.totalValue) || proposal.totalValue < 0 ||
      hash !== response.proposalContentHash || hash !== state.activeProposal?.contentHash ||
      hash !== budget.commercialDelivery?.contentHash) {
    throw new RouteAuthError(409, "PROPOSAL_MUTATION_CONFLICT", "As condições da proposta mudaram após o envio. Confira a versão recebida pelo cliente.");
  }
  if (accepted && proposal.validUntil) {
    const timezone = (await tx.get(db.collection("tenant_settings").doc(tenantId))).get("timezone");
    const validity = proposalValidityState(proposal.validUntil, timezone, event.createTime?.toMillis() ?? Number.NaN);
    if (validity === "expired") throw new RouteAuthError(409, "PROPOSAL_MUTATION_CONFLICT",
      "O aceite foi recebido depois da validade da proposta. Revise as condições antes de fechar.");
    if (validity === "unknown") throw new RouteAuthError(409, "PROPOSAL_MUTATION_CONFLICT",
      "Confira a validade e o fuso da empresa antes de registrar o aceite.");
  }
  return { proposal, message, href: scopeConversationSourceHref(conversationSourceHref(state.primaryChatId,
    source.referenceId, version(source.messageCreatedAt), version(source.messageUpdatedAt)), tenantId) };
}
