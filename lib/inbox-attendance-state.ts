type AttendanceState = {
  label: string;
  detail: string;
  tone: "ai" | "warning" | "neutral";
};

export function inboxAttendanceState(input: {
  status?: string;
  group?: boolean;
  automaticContactBlocked?: boolean;
  opportunityUnlinked?: boolean;
  awaitingHuman?: boolean;
  humanOwned?: boolean;
  commercialAgentActive?: boolean;
  commercialExecution?: "active" | "suspended";
  chatPaused?: boolean;
  companyPaused?: boolean;
  companyEnabled?: boolean;
  testRestricted?: boolean;
}): AttendanceState | null {
  if (input.group) return null;
  if (input.automaticContactBlocked) return {
    label: "Envios automáticos bloqueados",
    detail: "A IA e os retornos programados respeitam o bloqueio do contato. Respostas manuais continuam disponíveis conforme o canal.",
    tone: "warning",
  };
  if (["resolved", "archived", "closed", "merged"].includes(input.status || "")) return null;
  if (input.awaitingHuman) return {
    label: "Aguardando equipe", detail: "A conversa foi encaminhada para atendimento humano.", tone: "warning",
  };
  if (input.humanOwned) return {
    label: "Equipe no controle", detail: "Uma pessoa da equipe está no controle desta conversa.", tone: "neutral",
  };
  if (input.opportunityUnlinked) return {
    label: "Revisar oportunidade", detail: "Confira a oportunidade vinculada na ficha do cliente.", tone: "warning",
  };
  if (input.commercialExecution === "suspended") return {
    label: "IA pausada", detail: "As respostas da IA estão pausadas para a empresa.", tone: "neutral",
  };
  if (input.commercialExecution === "active") return input.commercialAgentActive ? {
    label: "IA no controle", detail: "A IA está no controle desta conversa.", tone: "ai",
  } : null;
  if (input.companyPaused || input.chatPaused) return {
    label: "IA pausada", detail: input.companyPaused
      ? "As respostas da IA estão pausadas para a empresa." : "As respostas da IA estão pausadas nesta conversa.",
    tone: "neutral",
  };
  if (input.companyEnabled === false) return {
    label: "IA desativada", detail: "O assistente está desativado para esta empresa.", tone: "neutral",
  };
  if (input.companyEnabled && input.testRestricted === true) return {
    label: "Fora do teste da IA", detail: "Esta conversa está fora do teste de respostas da IA.", tone: "neutral",
  };
  if (input.companyEnabled && input.testRestricted === false) return {
    label: "IA em teste", detail: "Esta conversa está no teste de respostas da IA.", tone: "ai",
  };
  return input.companyEnabled ? {
    label: "IA habilitada", detail: "O assistente está habilitado para a empresa.", tone: "ai",
  } : null;
}
