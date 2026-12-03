import { formatProposalValue, formatProposalValidity, proposalDeliveryDigest, proposalValidityState,
  type ProposalDeliveryProof } from "./proposal-delivery-contract";

export type ProposalQuestionTopic = "scope" | "value" | "validity" | "next_steps" | "other";

export type ProposalQuestionAnswerProof = {
  source: "commercial_os_proposal_answer";
  answerReviewId: string;
  responseId: string;
  proposalId: string;
  approvalId: string;
  proposalMessageId: string;
  customerMessageId: string;
  customerSourceId: string;
  proposalContentHash: string;
  approvedBy: string;
  validityExpired?: true;
  topics: Exclude<ProposalQuestionTopic, "other">[];
  content: ProposalDeliveryProof["content"];
};

const allowed = new Set<ProposalQuestionTopic>(["scope", "value", "validity", "next_steps", "other"]);

export function validateProposalQuestionTopics(value: unknown): ProposalQuestionTopic[] {
  if (!Array.isArray(value) || value.length > 5 || value.some((item) => typeof item !== "string" ||
      !allowed.has(item as ProposalQuestionTopic)) || new Set(value).size !== value.length) {
    throw new Error("invalid_proposal_question_topics");
  }
  return value as ProposalQuestionTopic[];
}

/** Builds only answers that can be reproduced from the exact approved proposal. */
export function renderProposalQuestionAnswer(proof: ProposalQuestionAnswerProof): string {
  const topics = validateProposalQuestionTopics(proof.topics);
  if (!topics.length || topics.includes("other")) throw new Error("unsupported_proposal_question");
  if (proof.validityExpired) {
    if (topics.length !== 1 || topics[0] !== "validity" || !proof.content.validUntil) {
      throw new Error("unsupported_proposal_question");
    }
    return "A validade desta versão terminou em " + formatProposalValidity(proof.content.validUntil) +
      ". Se quiser, nossa equipe pode conferir as condições de uma nova proposta.";
  }
  const lines: string[] = [];
  for (const topic of topics) {
    if (topic === "scope") lines.push(`O escopo informado nesta proposta é: ${proof.content.summary}`);
    if (topic === "value") lines.push(`O valor desta proposta é ${formatProposalValue(proof.content.totalValue)}.`);
    if (topic === "validity") lines.push(proof.content.validUntil
      ? `A data de validade informada nesta proposta é ${formatProposalValidity(proof.content.validUntil)}.`
      : "Esta proposta não informa uma data de validade.");
    if (topic === "next_steps") lines.push("Se estiver de acordo com a proposta como foi enviada, responda confirmando o aceite. Se quiser alterar alguma condição, diga qual ponto deseja revisar.");
  }
  return lines.join("\n\n");
}

export function matchesProposalQuestionValidity(proof: ProposalQuestionAnswerProof, timeZone: unknown, nowMs: number) {
  const state = proposalValidityState(proof.content.validUntil, timeZone, nowMs);
  return state !== "unknown" && (state === "expired") === (proof.validityExpired === true);
}

export function proposalQuestionAnswerPayloadHash(text: string, proof: ProposalQuestionAnswerProof): string {
  return proposalDeliveryDigest(text, proof.source, proof.answerReviewId, proof.responseId,
    proof.proposalId, proof.approvalId, proof.proposalMessageId, proof.customerMessageId,
    proof.customerSourceId, proof.proposalContentHash, proof.approvedBy, proof.topics,
    proof.content.title, proof.content.summary, proof.content.totalValue, proof.content.validUntil,
    ...(proof.validityExpired ? ["expired"] : []));
}

export function proposalQuestionReviewId(input: { tenantId: string; responseId: string }): string {
  return `proposal_question_${proposalDeliveryDigest(input.tenantId, input.responseId)}`;
}
