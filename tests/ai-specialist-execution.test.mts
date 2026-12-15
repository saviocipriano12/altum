import assert from "node:assert/strict";
import test from "node:test";
import { compileAiRoleOperatingContract } from "../lib/server/ai/role-operating-contract.ts";
import { superviseAiSpecialist } from "../lib/server/ai/specialist-supervisor.ts";
import {
  compileAiSpecialistExecutionContract,
  validateAiSpecialistOutput,
} from "../lib/server/ai/specialist-execution.ts";

function supervisor(role: string, message: string) {
  return superviseAiSpecialist({
    tenantId: "tenant-a",
    chatId: "chat-a",
    messageId: "message-a",
    configuredRole: role,
    inboundText: message,
    runtimeState: null,
    leadMemory: null,
  });
}

function roleContract(role: string, complete = true) {
  return compileAiRoleOperatingContract({
    tenantId: "tenant-a",
    role,
    businessSummary: complete ? "Empresa de servicos digitais" : "",
    objective: complete ? "Atender e orientar clientes" : "",
    idealCustomer: complete ? "Empresas com operacao digital" : "",
    mandatoryQuestions: complete ? ["Qual resultado quer melhorar?"] : [],
    hasVerifiedOffers: complete,
    proposalStyle: complete ? "Proposta consultiva documentada" : "",
    escalationTopics: complete ? ["pedido humano"] : [],
  });
}

test("contrato tipado libera ferramentas diferentes por especialista", () => {
  const closerSupervisor = supervisor("closer", "Quero fechar hoje");
  const closer = compileAiSpecialistExecutionContract({
    supervisor: closerSupervisor,
    roleContract: roleContract("closer"),
    autonomyMode: "hybrid",
    tenantContextConfigured: true,
  });
  const supportSupervisor = supervisor("support", "Meu acesso nao funciona");
  const support = compileAiSpecialistExecutionContract({
    supervisor: supportSupervisor,
    roleContract: roleContract("support"),
    autonomyMode: "hybrid",
    tenantContextConfigured: true,
  });
  assert.ok(closer.allowedTools.includes("proposal_prepare"));
  assert.ok(closer.allowedTools.includes("checkout_prepare"));
  assert.ok(!support.allowedTools.includes("proposal_prepare"));
  assert.ok(support.allowedTools.includes("support_context"));
});

test("modo restrito remove toda ferramenta mutavel", () => {
  const contract = compileAiSpecialistExecutionContract({
    supervisor: supervisor("closer", "Quero fechar hoje"),
    roleContract: roleContract("closer", false),
    autonomyMode: "autonomous",
    tenantContextConfigured: true,
  });
  assert.equal(contract.mutatingToolsAllowed, false);
  assert.ok(!contract.allowedTools.includes("checkout_prepare"));
  assert.ok(!contract.allowedTools.includes("proposal_prepare"));
});

test("saida que pede ferramenta proibida e restringida antes da execucao", () => {
  const contract = compileAiSpecialistExecutionContract({
    supervisor: supervisor("support", "Meu acesso nao funciona"),
    roleContract: roleContract("support"),
    autonomyMode: "hybrid",
    tenantContextConfigured: true,
  });
  const validation = validateAiSpecialistOutput({
    contract,
    result: {
      decision: "respond",
      responseText: "Vou preparar uma proposta para voce.",
      nextAction: "preparar_proposta_comercial",
    },
  });
  assert.equal(validation.accepted, false);
  assert.ok(validation.blockedReasons.includes("tool_not_allowed:proposal_prepare"));
  assert.equal(validation.nextAction, null);
});

test("waiting for a customer's interest is not preparation of a proposal or a calendar write", () => {
  const contract = compileAiSpecialistExecutionContract({ supervisor: supervisor("support", "Como funciona o acesso?"),
    roleContract: roleContract("support"), autonomyMode: "hybrid", tenantContextConfigured: true });
  for (const nextAction of ["aguardar interesse para apresentar proposta", "aguardar nova dúvida ou interesse para apresentar proposta",
    "aguardar interesse para enviar material ou agendar conversa", "aguardar dúvidas ou interesse para avançar.", "aguardar_pagamento_do_cliente"]) {
    const validation = validateAiSpecialistOutput({ contract, result: { decision: "respond", responseText: "Cada vendedor tem seu próprio acesso.", nextAction } });
    assert.equal(validation.accepted, true, nextAction);
    assert.deepEqual(validation.blockedReasons, []);
    assert.equal(validation.nextAction, "aguardar_retorno_cliente");
  }
  for (const nextAction of ["preparar_proposta_comercial", "aguardar retorno e preparar proposta", "aguardar retorno; criar checkout",
    "aguardar retorno e em seguida criar checkout", "aguardar retorno + criar checkout", "aguardar retorno, depois, criar checkout"]) {
    const validation = validateAiSpecialistOutput({ contract, result: { decision: "respond", responseText: "Vou preparar a operação.", nextAction } });
    assert.equal(validation.accepted, false, nextAction);
    assert.equal(validation.nextAction, null);
  }
  for (const responseText of ["Vou preparar uma proposta para você.", "Já criei o checkout de pagamento.", "Posso agendar a reunião por você?",
    "Não vou preparar proposta, eu vou criar um checkout de pagamento.", `${"Informação sobre o acesso. ".repeat(10)}Vou preparar uma proposta para você.`]) {
    const validation = validateAiSpecialistOutput({ contract, result: { decision: "respond", responseText, nextAction: "aguardar retorno do cliente" } });
    assert.equal(validation.accepted, false, responseText);
    assert.equal(validation.nextAction, null);
  }
});

test("all tool families in a mixed instruction require permission", () => {
  const contract = compileAiSpecialistExecutionContract({ supervisor: supervisor("closer", "Quero contratar"),
    roleContract: roleContract("closer"), autonomyMode: "hybrid", tenantContextConfigured: true });
  const limited = { ...contract, allowedTools: contract.allowedTools.filter(tool => tool !== "calendar_write") };
  const validation = validateAiSpecialistOutput({ contract: limited, result: { decision: "respond", responseText: "Vou continuar.",
    nextAction: "preparar_checkout_e_agendar_reuniao" } });
  assert.equal(validation.accepted, false);
  assert.deepEqual(validation.blockedReasons, ["tool_not_allowed:calendar_write"]);
});

test("falha e pedido humano caem em comportamento seguro", () => {
  const humanSupervisor = supervisor("sales", "Quero falar com um humano");
  const contract = compileAiSpecialistExecutionContract({
    supervisor: humanSupervisor,
    roleContract: roleContract("sales"),
    autonomyMode: "hybrid",
    tenantContextConfigured: true,
  });
  const missing = validateAiSpecialistOutput({ contract, result: null });
  assert.equal(missing.status, "fallback_required");
  assert.equal(missing.decision, "handoff");

  const disobeyed = validateAiSpecialistOutput({
    contract,
    result: { decision: "respond", responseText: "Posso continuar por aqui?" },
  });
  assert.equal(disobeyed.decision, "handoff");
  assert.ok(disobeyed.blockedReasons.includes("human_handoff_not_respected"));
});

test("formato reparavel segue para o compositor final sem descartar a resposta", () => {
  const contract = compileAiSpecialistExecutionContract({
    supervisor: supervisor("sales", "Quero entender melhor"),
    roleContract: roleContract("sales"),
    autonomyMode: "hybrid",
    tenantContextConfigured: true,
  });
  const validation = validateAiSpecialistOutput({
    contract,
    result: { decision: "respond", responseText: "Qual seu setor? Qual seu volume?" },
  });
  assert.equal(validation.accepted, true);
  assert.equal(validation.status, "accepted");
});
