import { createHash } from "node:crypto";
import { EVALUATION_CANDIDATE } from "./budget.mts";
import { developmentCorpus, corpusCaseHash } from "./corpus.mts";
import { openMissionSpend } from "./mission-spend.mts";
import type { EvaluationSpendLedger } from "./spend-ledger.mts";
import { MODEL_LED_RESPONSE_FORMAT } from "../../lib/ai-model-led-conversation.ts";

import { isServiceProfile, SERVICE_MODELS, serviceRequest, type ServiceProfile } from "../../lib/ai-service-pilot.ts";

// Two fixed snapshots verified on the official model pages. No arbitrary pricing input.
const SERVICE_CHECKED_ON = "2026-12-26";
// The serialized payload is limited to 64 KiB, including the schema. The
// extra 32K covers message framing (at most 100 messages), well under short-context pricing.
const SERVICE_INPUT_BOUND = 98_304;
const ENDPOINT = "https://api.openai.com/v1/chat/completions";
const MAX_OUTPUT = 1500;
const MODEL_CONTEXT_LIMIT = 1_047_576;
export const MAX_CALL_RESERVATION_MICROUSD = Math.ceil(MODEL_CONTEXT_LIMIT * EVALUATION_CANDIDATE.inputUsdPerMillion + MAX_OUTPUT * EVALUATION_CANDIDATE.outputUsdPerMillion);
type Message = { role: "system" | "user" | "assistant"; content: string };
export type PaidEvaluationCall = { callId: string; caseId: string; caseHash: string; syntheticData: true; messages: Message[]; serviceProfile?: ServiceProfile; modelLedConversation?: boolean };
function buildRequest(input: PaidEvaluationCall) {
  const scenario = developmentCorpus().find(item => item.scenario.id === input.caseId);
  if (input.syntheticData !== true || !scenario || corpusCaseHash(scenario) !== input.caseHash) throw new Error("Somente cenario ficticio de desenvolvimento na revisao autorizada.");
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 100 || input.messages.some(message =>
    !["system", "user", "assistant"].includes(message.role) || typeof message.content !== "string")) throw new Error("Mensagens de teste invalidas.");
  if (input.serviceProfile !== undefined && (!isServiceProfile(input.serviceProfile) || !input.modelLedConversation || input.caseId !== "shop-product-direct-link")) throw Error("Perfil fora do piloto");
  const body = input.serviceProfile ? serviceRequest(input.serviceProfile,input.messages) : { model: EVALUATION_CANDIDATE.model, messages: input.messages, temperature: 0.25,
    response_format: input.modelLedConversation ? MODEL_LED_RESPONSE_FORMAT : { type: "json_object" }, max_completion_tokens: MAX_OUTPUT, n: 1, stream: false,
    service_tier: "default", store: false };
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized, "utf8") > (input.serviceProfile ? 65536 : 250_000)) throw new Error("Contexto do lote excede limite local de teste.");
  return serialized;
}
/** Injectable transport/ledger only for isolated contract tests. No retry path. */
export async function executeBudgetedEvaluationCall(input: PaidEvaluationCall, dependencies: {
  ledger: EvaluationSpendLedger; transport: typeof fetch; apiKey: string;
}) {
  if (!dependencies.apiKey.trim()) throw new Error("Chave de API indisponivel; nenhuma reserva ou chamada feita.");
  const body = buildRequest(input);
  const rates = input.serviceProfile ? SERVICE_MODELS[input.serviceProfile] : EVALUATION_CANDIDATE;
  const maxInput = input.serviceProfile ? SERVICE_INPUT_BOUND : MODEL_CONTEXT_LIMIT;
  const reservation = Math.ceil(maxInput*rates.inputUsdPerMillion + MAX_OUTPUT*rates.outputUsdPerMillion);
  const fingerprint = createHash("sha256").update(JSON.stringify([input.caseId, input.caseHash, body])).digest("hex");
  dependencies.ledger.reserve({ callId: input.callId, fingerprint, maximumMicrousd: reservation });
  try {
    const response = await dependencies.transport(ENDPOINT, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${dependencies.apiKey}`, "Content-Type": "application/json" }, body });
    // Never print provider error bodies: they may contain request/account data.
    if (!response.ok) throw new Error(`Modelo respondeu HTTP ${response.status}; reserva conservada para conciliacao.`);
    const data = await response.json();
    const promptTokens = data.usage?.prompt_tokens, completionTokens = data.usage?.completion_tokens;
    if (typeof data.id !== "string" || !/^[-a-zA-Z0-9_.:]{1,200}$/.test(data.id) ||
      !Number.isSafeInteger(promptTokens) || promptTokens < 1 || promptTokens > maxInput ||
      !Number.isSafeInteger(completionTokens) || completionTokens < 0 || completionTokens > MAX_OUTPUT ||
      data.model !== rates.model || (data.service_tier && data.service_tier !== "default")) throw new Error("Recibo de modelo/uso invalido; reserva conservada.");
    // Cached tokens are charged at the full uncached rate for conservative
    // accounting. All reported output tokens count, not visible prose length.
    const chargedUpperBoundMicrousd = Math.ceil(promptTokens * rates.inputUsdPerMillion + completionTokens * rates.outputUsdPerMillion);
    const balance = dependencies.ledger.settle({ callId: input.callId, actualMicrousd: chargedUpperBoundMicrousd, receiptId: data.id });
    if (balance.frozenReason) throw new Error("Custo inesperado; chamadas adicionais bloqueadas.");
    return { data, receipt: { callId: input.callId, providerReceiptId: data.id, model: data.model, promptTokens, completionTokens,
      chargedUpperBoundMicrousd, accounting: "uncached_standard_upper_bound_not_invoice" }, balance };
  } catch (error) {
    dependencies.ledger.markUncertain(input.callId);
    throw error;
  }
}
/** Real entry point always uses the ONE mission ledger; no path/cap override. Snapshot is pinned per profile. */
export async function callMissionEvaluationModel(input: PaidEvaluationCall, apiKey: string, transport: typeof fetch) {
  if ((input.serviceProfile ? SERVICE_CHECKED_ON : EVALUATION_CANDIDATE.checkedOn) !== new Date().toISOString().slice(0, 10)) throw new Error("Rever tarifa e modelo antes de nova chamada paga.");
  const ledger = openMissionSpend();
  try { return await executeBudgetedEvaluationCall(input, { ledger, apiKey, transport }); }
  finally { ledger.close(); }
}
