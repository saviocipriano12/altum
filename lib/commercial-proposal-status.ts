type ProposalStatusSource = {
  status?: string;
  validade?: string | null;
  commercialNegotiation?: { status?: string; supersededByProposalId?: string };
};

export type ProposalVersionLink = ProposalStatusSource & {
  id: string;
  relation: "previous" | "draft" | "replacement";
  titulo?: string;
  valorTotal?: number;
};

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function expiredProposal(proposal: ProposalStatusSource) {
  return (proposal.status === "Enviado" || proposal.status === "Rascunho") &&
    Boolean(proposal.validade && proposal.validade < localDay());
}

export function supersededProposal(proposal: ProposalStatusSource) {
  return proposal.commercialNegotiation?.status === "counterproposal_sent" ||
    Boolean(proposal.commercialNegotiation?.supersededByProposalId);
}

export function proposalStatus(proposal: ProposalStatusSource) {
  return supersededProposal(proposal) ? "Substituída" : expiredProposal(proposal) ? "Vencida" : proposal.status || "Rascunho";
}

export function proposalStatusLabel(status: string) {
  return status === "Aprovado" ? "Aprovada" : status === "Enviado" ? "Enviada" : status === "Perdido" ? "Perdida" : status;
}
