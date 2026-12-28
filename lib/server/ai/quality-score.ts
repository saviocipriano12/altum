import type { AltumPlannerDecision } from "@/lib/server/ai/altum-agent-v2";
import type { AltumConversationRuntimeState } from "@/lib/server/ai/runtime-state";
import { classifyConversationTurn, countConversationQuestions } from "@/lib/server/ai/conversation-policy";

function cleanText(value: unknown, max = 1200) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function normalizeText(value: string) {
  return cleanText(value, 1200)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function significantWords(value: string) {
  return normalizeText(value)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4)
    .filter(
      (word) =>
        ![
          "voce",
          "para",
          "como",
          "essa",
          "esse",
          "isso",
          "aqui",
          "agora",
          "posso",
          "pode",
          "quero",
          "sobre",
          "comercial",
          "cliente",
          "lead",
        ].includes(word)
    );
}

function wordOverlapRatio(current: string, previous: string) {
  const currentWords = new Set(significantWords(current));
  const previousWords = new Set(significantWords(previous));
  if (currentWords.size < 5 || previousWords.size < 5) return 0;
  let hits = 0;
  for (const word of currentWords) {
    if (previousWords.has(word)) hits += 1;
  }
  return hits / Math.min(currentWords.size, previousWords.size);
}

type QualityInput = {
  catalogStatus?: string;
  inboundText: string;
  outboundText: string;
  blockedReasons?: readonly string[];
  plan: AltumPlannerDecision;
  runtimeState: AltumConversationRuntimeState | null;
};

export type AltumQualityResult = {
  score: number;
  notes: string[];
};

export function scoreAltumConversationQuality(input: QualityInput): AltumQualityResult {
  const inbound = cleanText(input.inboundText, 900);
  const outbound = cleanText(input.outboundText, 1600);
  const outboundNormalized = normalizeText(outbound);
  const previousOutbound = normalizeText(input.runtimeState?.lastOutboundText || "");
  const notes: string[] = [];
  let score = 0.62;
  const turnPolicy = classifyConversationTurn(inbound);

  if (typeof input.plan.confidence === "number") {
    score += Math.max(-0.1, Math.min(0.15, (input.plan.confidence - 0.5) * 0.5));
  }

  if (outbound.length >= 30 && outbound.length <= 340) {
    score += 0.12;
    notes.push("resposta_curta");
  } else if (outbound.length > 520) {
    score -= 0.16;
    notes.push("resposta_longa");
  } else if (outbound.length < 18) {
    score -= 0.1;
    notes.push("resposta_curta_demais");
  }

  const questionMarks = countConversationQuestions(outbound);
  if (questionMarks <= 1) {
    score += 0.06;
    notes.push("uma_pergunta_por_vez");
  } else {
    score -= 0.08;
    notes.push("perguntas_em_excesso");
  }

  if (input.plan.stateAfter !== input.plan.stateBefore) {
    score += 0.08;
    notes.push("progrediu_estado");
  }

  if (input.plan.nextAction) {
    score += 0.05;
    notes.push("proximo_passo_definido");
  }

  if (input.plan.recommendedOffer && ["recommendation", "proposal_path", "scheduling"].includes(input.plan.stateAfter)) {
    score += 0.05;
    notes.push("oferta_sugerida");
  }

  if (previousOutbound && previousOutbound === outboundNormalized) {
    score -= 0.2;
    notes.push("resposta_repetida");
  }

  if (previousOutbound && (outboundNormalized.includes(previousOutbound.slice(0, 80)) || wordOverlapRatio(outbound, previousOutbound) >= 0.72)) {
    score -= 0.08;
    notes.push("muito_parecida_com_a_anterior");
  }

  if (
    outboundNormalized.includes("faq") ||
    outboundNormalized.includes("politica") ||
    outboundNormalized.includes("policy") ||
    outboundNormalized.includes("playbook") ||
    outboundNormalized.includes("guardrail") ||
    outboundNormalized.includes("catalogo") ||
    outboundNormalized.includes("catalog_struct") ||
    /\b(produto|categoria|perfil|sku|estoque)[_\s-]*(struct|field)\b/.test(outboundNormalized)
  ) {
    score -= 0.22;
    notes.push("vazou_jargao_interno");
  }

  const commercialPush = /\b(consultoria|diagnostico|oferta|proposta|plano|pacote|gerar leads|vender mais|nicho|orcamento|agendar|reuniao)\b/.test(outboundNormalized);
  if (["greeting", "relational", "conversation_request"].includes(turnPolicy.kind) && commercialPush) {
    score -= 0.32;
    notes.push("forcou_venda_em_turno_conversacional");
  }
  if (turnPolicy.kind === "correction" && !/\b(voce tem razao|entendi errado|desculp|vamos deixar|vamos recomecar)\b/.test(outboundNormalized)) {
    score -= 0.34;
    notes.push("ignorou_correcao_do_lead");
  }

  if (normalizeText(inbound) && outboundNormalized.includes(normalizeText(inbound).slice(0, 90))) {
    score -= 0.04;
    notes.push("ecoou_mensagem_do_lead");
  }

  if (input.plan.decision === "handoff") notes.push("handoff_planejado");

  if (input.plan.decision === "ask_more" && questionMarks === 1 && outbound.length <= 260) {
    score += 0.05;
    notes.push("qualificacao_enxuta");
  }

  if (input.catalogStatus && ["lookup_unavailable","product_photos_unavailable","product_required","alias_unresolved",
      "product_not_located","search_incomplete","unknown","unpublished","not_found","incomplete","stale"].includes(input.catalogStatus)) {
    for (const label of ["progrediu_estado","proximo_passo_definido","qualificacao_enxuta","oferta_sugerida"]) {
      const index = notes.indexOf(label);
      if (index !== -1) notes.splice(index,1);
    }
    notes.push("consulta_nao_resolvida");
    score = Math.min(score, 0.45);
  }
  if (input.blockedReasons?.length) {
    score = Math.min(score, 0.49);
    notes.push("Resposta corrigida por falta de comprovação ou restrição de atendimento.");
  }
  score = Math.max(0, Math.min(0.99, Number(score.toFixed(3))));
  return { score, notes };
}
