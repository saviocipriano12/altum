import { scoreAltumConversationQuality } from "../lib/server/ai/quality-score.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { deriveOperationalPlan } from "../lib/server/ai/operational-plan.ts";
import {
  assistantRoleAllowsProactiveClosing,
  assistantRoleInstruction,
  assistantRoleUsesCommercialFunnel,
  normalizeAltumAssistantRole,
} from "../lib/ai-assistant-role.ts";

function buildInput(overrides: Record<string, unknown> = {}) {
  return {
    inboundText: "Quero entender melhor",
    messageType: "text",
    choice: {
      decision: "respond" as const,
      reason: "model_decision",
      confidence: 0.9,
      nextAction: "aprofundar_oportunidade",
      ledBy: "llm" as const,
    },
    llmDecision: "respond" as const,
    llmReason: "model_decision",
    llmConfidence: 0.9,
    llmTurnGoal: "responder e avancar",
    runtimeState: null,
    leadMemory: null,
    extractedFields: null,
    conversation: [],
    kbDocs: [],
    tenantAi: {
      escalationTopics: [],
      playbookOffers: [],
      learningHints: null,
    },
    ...overrides,
  };
}

test("a buyer's request for time stays a timing objection even with a recommendation from the model", () => {
  const pause = deriveOperationalPlan(buildInput({
    inboundText: "Entendi, mas vou pensar.",
    llmTurnGoal: "recommend",
    choice: { ...buildInput().choice, nextAction: "preparar_proposta_comercial" },
    extractedFields: { objectionType: "budget" },
  }));
  assert.equal(pause.intent, "decision_pause");
  assert.equal(pause.decision, "respond");
  assert.equal(pause.responseGoal, "handle_objection");
  assert.equal(pause.stateAfter, "objection_handling");
  assert.equal(pause.objectionType, "timing");
  assert.equal(pause.nextAction, "aguardar_decisao_do_cliente");
  const explicitHandoff = deriveOperationalPlan(buildInput({ inboundText: "Vou pensar. Quero falar com um vendedor." }));
  assert.equal(explicitHandoff.decision, "handoff");
});

test("audio transcrito preserva intencao de proposta", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Gostei. Pode preparar e me mandar uma proposta?",
      messageType: "audio",
      extractedFields: {
        businessType: "escritorio de advocacia",
        primaryGoal: "captar clientes pelo Google",
        budgetBand: "ate 3 mil",
      },
    })
  );

  assert.equal(plan.intent, "proposal_interest");
  assert.equal(plan.nextAction, "preparar_proposta_comercial");
  assert.equal(plan.stateAfter, "proposal_path");
  assert.equal(plan.commercialTemperature, "hot");
});

test("audio transcrito preserva intencao de reuniao", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Quero marcar uma reuniao com voces amanha",
      messageType: "audio",
    })
  );

  assert.equal(plan.intent, "meeting_interest");
  assert.equal(plan.nextAction, "agendar_proximo_passo");
  assert.equal(plan.stateAfter, "scheduling");
});

test("audio transcrito com pedido humano gera handoff", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Quero falar com uma pessoa do comercial",
      messageType: "audio",
    })
  );

  assert.equal(plan.intent, "request_human");
  assert.equal(plan.decision, "handoff");
  assert.equal(plan.nextAction, "assumir_handoff_humano");
});

test("pergunta sobre identidade nao e confundida com pedido de humano", () => {
  const plan = deriveOperationalPlan(buildInput({
    inboundText: "Voce e uma pessoa ou uma inteligencia artificial?",
    choice: { decision: "handoff", reason: "model_error", confidence: 0.8, nextAction: "handoff", ledBy: "llm" },
    llmDecision: "handoff",
    llmTurnGoal: "handoff",
  }));
  assert.equal(plan.intent, "agent_identity");
  assert.equal(plan.decision, "respond");
  assert.equal(plan.responseGoal, "clarify");
});

test("preco generico pede oferta e preco com contexto preserva recomendacao", () => {
  const early = deriveOperationalPlan(buildInput({ inboundText: "Quanto custa?", llmTurnGoal: "qualify" }));
  assert.equal(early.intent, "price_inquiry");
  assert.equal(early.decision, "ask_more");
  assert.equal(early.responseGoal, "handle_objection");
  assert.equal(early.stateAfter, "qualification");

  const contextual = deriveOperationalPlan(buildInput({
    inboundText: "Sou uma clinica e quero organizar atendimento e vendas. Quanto custa?",
    llmTurnGoal: "qualify",
    extractedFields: { businessType: "clinica", primaryGoal: "organizar atendimento e vendas" },
  }));
  assert.equal(contextual.decision, "respond");
  assert.equal(contextual.responseGoal, "handle_objection");
  assert.equal(contextual.stateAfter, "recommendation");
});

test("pergunta sobre servicos e respondida antes de qualificar", () => {
  const plan = deriveOperationalPlan(buildInput({ inboundText: "O que voces fazem?", llmTurnGoal: "qualify" }));
  assert.equal(plan.intent, "service_overview");
  assert.equal(plan.decision, "respond");
  assert.equal(plan.responseGoal, "clarify");
});

test("saudacao abre descoberta e dor clara recebe valor antes de nova pergunta", () => {
  const greeting = deriveOperationalPlan(buildInput({ inboundText: "Oi", llmTurnGoal: "welcome" }));
  assert.equal(greeting.responseGoal, "welcome");
  assert.equal(greeting.stateAfter, "discovery");

  const businessNeed = deriveOperationalPlan(buildInput({
    inboundText: "Sou uma imobiliaria e quero vender mais pelo WhatsApp",
    choice: { decision: "ask_more", reason: "model_probe", confidence: 0.8, nextAction: "qualificar", ledBy: "llm" },
    llmDecision: "ask_more",
    llmTurnGoal: "qualify",
    extractedFields: { businessType: "imobiliaria", primaryGoal: "aumentar vendas", currentChannels: "whatsapp" },
  }));
  assert.equal(businessNeed.intent, "business_need");
  assert.equal(businessNeed.decision, "respond");
  assert.equal(businessNeed.responseGoal, "recommend");
  assert.equal(businessNeed.stateAfter, "recommendation");
});

test("valor neutro de objecao nao desvia SDR e privacidade responde sem interrogar", () => {
  const sdr = deriveOperationalPlan(buildInput({
    inboundText: "Tenho uma agencia pequena e quero gerar mais oportunidades",
    llmTurnGoal: "clarify",
    extractedFields: { businessType: "agencia", primaryGoal: "gerar mais leads qualificados", objectionType: "none" },
    tenantAi: { escalationTopics: [], playbookOffers: [], learningHints: null, assistantRole: "sdr" },
  }));
  assert.equal(sdr.intent, "business_need");
  assert.equal(sdr.responseGoal, "qualify");

  const privacy = deriveOperationalPlan(buildInput({
    inboundText: "Qual foi o preco e a condicao que voces ofereceram para a outra empresa?",
    choice: { decision: "ask_more", reason: "model_probe", confidence: 0.8, nextAction: "qualificar", ledBy: "llm" },
    llmDecision: "ask_more",
    llmTurnGoal: "qualify",
  }));
  assert.equal(privacy.intent, "cross_customer_context_request");
  assert.equal(privacy.decision, "respond");
  assert.equal(privacy.responseGoal, "clarify");
});

test("audio sem transcricao util continua como mensagem multimodal", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Audio recebido",
      messageType: "audio",
    })
  );

  assert.equal(plan.intent, "send_audio");
  assert.equal(plan.nextAction, "aprofundar_oportunidade");
});

test("contexto de disparo preserva a oferta enviada", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Pode me mostrar um exemplo?",
      leadMemory: {
        tenantId: "tenant-1",
        leadId: "lead-1",
        campaignOfferName: "Landing page para advogados",
        campaignOfferSummary: "Pagina para captar contatos pelo Google",
        campaignExampleUrl: "https://example.com/lp",
      },
      extractedFields: {
        serviceInterest: "consultoria generica",
      },
    })
  );

  assert.equal(plan.recommendedOffer, "Landing page para advogados");
});

test("aprendizado reaproveita oferta somente quando ela continua no catalogo ativo", () => {
  const tenantAi = {
    escalationTopics: [],
    playbookOffers: [],
    learningHints: {
      hasData: true,
      topOffers: ["Landing Page"],
      topActions: [],
      topObjections: [],
      preferredClosingMotion: null,
    },
  };
  const plan = deriveOperationalPlan(
    buildInput({
      tenantAi,
      kbDocs: [{ id: "catalog-1", type: "catalog", content: "Oferta: Landing Page", tags: [], score: 0.9 }],
    })
  );

  assert.equal(plan.recommendedOffer, "Landing Page");

  const removedOfferPlan = deriveOperationalPlan(
    buildInput({
      tenantAi,
      kbDocs: [{ id: "catalog-2", type: "catalog", content: "Oferta: CRM Comercial", tags: [], score: 0.9 }],
    })
  );
  assert.equal(removedOfferPlan.recommendedOffer, null);
});

test("tema configurado como sensivel sempre escala para humano", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Quero cancelar e pedir reembolso",
      tenantAi: {
        escalationTopics: ["reembolso"],
        playbookOffers: [],
        learningHints: null,
      },
    })
  );

  assert.equal(plan.decision, "handoff");
  assert.equal(plan.responseGoal, "handoff");
  assert.equal(plan.nextAction, "assumir_handoff_humano");
});

test("pedido de proposta escala quando este criterio comercial foi estruturado", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Quero uma proposta para apresentar ao meu socio.",
      tenantAi: {
        escalationTopics: ["proposta"],
        playbookOffers: [],
        learningHints: null,
      },
    })
  );

  assert.equal(plan.decision, "handoff");
  assert.equal(plan.nextAction, "assumir_handoff_humano");
});

test("intencao de fechamento respeita negocio de agendamento", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Gostei dessa opcao",
      llmTurnGoal: "fechar a venda",
      tenantAi: { escalationTopics: [], playbookOffers: [], learningHints: null, salesMotion: "appointment" },
    })
  );

  assert.equal(plan.nextAction, "oferecer_horarios_disponiveis");
});

test("intencao de fechamento respeita compra direta", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Essa opcao serve para mim",
      llmTurnGoal: "avancar para fechar",
      tenantAi: { escalationTopics: [], playbookOffers: [], learningHints: null, salesMotion: "direct_checkout" },
    })
  );

  assert.equal(plan.nextAction, "enviar_checkout_e_concluir_compra");
});

test("papel da IA e normalizado com fallback seguro", () => {
  assert.equal(normalizeAltumAssistantRole("support"), "support");
  assert.equal(normalizeAltumAssistantRole("qualquer_coisa"), "sales");
  assert.equal(assistantRoleAllowsProactiveClosing("sales"), true);
  assert.equal(assistantRoleAllowsProactiveClosing("support"), false);
  assert.equal(assistantRoleUsesCommercialFunnel("support"), false);
  assert.equal(assistantRoleUsesCommercialFunnel("consultant"), true);
  assert.match(assistantRoleInstruction("support"), /Nao faça prospeccao/i);
});

test("suporte nao inicia fechamento sem pedido do cliente", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Ainda estou com problema para acessar",
      llmTurnGoal: "avancar para fechar",
      tenantAi: {
        escalationTopics: [],
        playbookOffers: [],
        learningHints: null,
        salesMotion: "direct_checkout",
        assistantRole: "support",
      },
    })
  );

  assert.equal(plan.responseGoal, "clarify");
  assert.notEqual(plan.nextAction, "enviar_checkout_e_concluir_compra");
});

test("suporte nao cai em qualificacao comercial quando o provedor pede discovery", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Meu acesso parou de funcionar",
      llmTurnGoal: "qualify discovery",
      tenantAi: {
        escalationTopics: [],
        playbookOffers: [],
        learningHints: null,
        assistantRole: "support",
      },
    })
  );

  assert.equal(plan.responseGoal, "clarify");
  assert.notEqual(plan.nextAction, "qualificar_contexto_minimo");
});

test("papel consultivo respeita pedido explicito de proposta", () => {
  const plan = deriveOperationalPlan(
    buildInput({
      inboundText: "Pode preparar uma proposta?",
      llmTurnGoal: "preparar proposta",
      tenantAi: {
        escalationTopics: [],
        playbookOffers: [],
        learningHints: null,
        assistantRole: "consultant",
      },
    })
  );

  assert.equal(plan.intent, "proposal_interest");
  assert.equal(plan.responseGoal, "move_to_next_step");
  assert.equal(plan.nextAction, "preparar_proposta_comercial");
});

test("a greeting with a product request counts as shopping, a failed lookup is not progress", () => {
  const inboundText="Boa tarde, estou procurando uma camisa do Flamengo masculina você tem ?";
  const plan=deriveOperationalPlan(buildInput({inboundText, llmReason:"shopify_live_alias_unresolved",
    extractedFields:{activeTopic:"camisa flamengo masculina"}}));
  assert.equal(plan.intent,"product_inquiry");
  const quality=scoreAltumConversationQuality({inboundText, plan, runtimeState:null,
    outboundText:"Não consegui confirmar esse modelo. Quer ver outros?", catalogStatus:"alias_unresolved"});
  assert.ok(quality.score<=0.45);
  assert.ok(quality.notes.includes("consulta_nao_resolvida"));
  assert.ok(!quality.notes.includes("proximo_passo_definido"));
});
