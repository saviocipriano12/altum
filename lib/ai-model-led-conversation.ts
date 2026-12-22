import type { CommerceConversationTurn } from "./shopify-conversation-catalog";
import { productDisplayName } from "./shopify-conversation-catalog";

export type MessageIntent = "social" | "identity" | "catalog_request" | "business_question" | "human_handoff" | "other";
export function normalizeMessageIntent(value: unknown): MessageIntent | undefined {
  return typeof value === "string" && ["social", "identity", "catalog_request", "business_question", "human_handoff", "other"].includes(value)
    ? value as MessageIntent : undefined;
}

const extractionKeys = ["preferredName", "leadTone", "activeTopic", "businessType", "primaryGoal", "serviceInterest", "budgetBand", "city",
  "urgency", "decisionMaker", "digitalMaturity", "currentChannels", "teamSize", "objectionType", "intent", "diagnosis", "personalizedPlan",
  "sellerNextMove", "materialToSend", "proposalOutline"];
// Required tool planning is part of the model output, rather than an optional
// paragraph the model can silently omit. Application-side evidence checks still
// decide whether a proposed read is authorized; the schema grants no authority.
export const MODEL_LED_RESPONSE_FORMAT = { type: "json_schema", json_schema: { name: "cyprian_conversation_v1", strict: true,
  schema: { type: "object", additionalProperties: false,
    required: ["messageIntent", "decision", "reason", "confidence", "responseText", "nextAction", "turnGoal", "memorySummary", "catalogDirective", "extractedFields"],
    properties: {
      messageIntent: { type: "string", enum: ["social", "identity", "catalog_request", "business_question", "human_handoff", "other"] },
      decision: { type: "string", enum: ["respond", "ask_more", "handoff", "skip"] }, reason: { type: "string" }, confidence: { type: "number" },
      responseText: { type: "string" }, nextAction: { type: "string" }, turnGoal: { type: "string" }, memorySummary: { type: "string" },
      catalogDirective: { type: "object", additionalProperties: false, required: ["action", "query", "evidence", "confidence"], properties: {
        action: { type: "string", enum: ["none", "search", "continue_selection", "purchase_link"] }, query: { type: "string" },
        evidence: { type: "string" }, confidence: { type: "number" },
      } },
      extractedFields: { type: "object", additionalProperties: false, required: extractionKeys,
        properties: Object.fromEntries(extractionKeys.map(key => [key, { type: ["string", "null"] }])) },
    },
  },
} } as const;

export function catalogDirectiveFields(value: unknown): { catalogSearch?: unknown; catalogContinuation?: unknown } {
  if (!value || typeof value !== "object") return {};
  const directive = value as Record<string, unknown>;
  if (directive.action === "search") return { catalogSearch: { kind: "product_search", query: directive.query,
    evidence: directive.evidence, confidence: directive.confidence } };
  if (directive.action === "continue_selection" || directive.action === "purchase_link") return { catalogContinuation: {
    action: directive.action, evidence: directive.evidence, confidence: directive.confidence,
  } };
  return {};
}
export type VerifiedCatalogReply = Pick<CommerceConversationTurn,
  "status" | "responseText" | "checkedAt" | "verifiedPrice" | "verifiedInventory" | "verifiedUrls" | "context">;

export function catalogReplyEvidence(turn: VerifiedCatalogReply) {
  return { source: "shopify_live", status: turn.status, checkedAt: turn.checkedAt,
    verifiedPrice: turn.verifiedPrice, verifiedInventory: turn.verifiedInventory,
    facts: turn.responseText, allowedUrls: turn.verifiedUrls || [],
    product: turn.context?.productName || null, selection: turn.context?.selection || {},
    choices: turn.context?.pendingProducts?.map(item => item.name) || [] };
}

const plain = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function money(value: string) {
  return [...value.matchAll(/(?:R\$\s*(\d[\d.,]*)|(\d[\d.,]*)\s*reais\b)/gi)].map(match => {
    const raw = match[1] || match[2];
    return Number(raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw);
  });
}
function urls(value: string) { return value.match(/https?:\/\/[^\s<>]+/g)?.map(url => url.replace(/[),.;!?]+$/, "")) || []; }

/** The model controls wording, never new financial/inventory facts or actions.
 * Fail back to the source reply if its rewrite introduces unsupported claims. */
export function groundedCatalogRewrite(turn: VerifiedCatalogReply, proposed: unknown): string | null {
  if (typeof proposed !== "string" || !proposed.trim() || proposed.length > 1600) return null;
  const text = proposed.trim(), normalized = plain(text), source = plain(turn.responseText);
  const allowedMoney = money(turn.responseText);
  const proposedMoney = money(text);
  if (proposedMoney.some(value => !turn.verifiedPrice || !Number.isFinite(value) || !allowedMoney.includes(value))) return null;
  if (allowedMoney.some(value => !proposedMoney.includes(value))) return null;
  const names = [turn.context?.productName, ...(turn.context?.pendingProducts?.map(item => item.name) || [])]
    .filter((name): name is string => Boolean(name)).map(name => plain(productDisplayName(name)));
  if (names.some(name => source.includes(name) && !normalized.includes(name))) return null;
  const allowedUrls = new Set([...(turn.verifiedUrls || []), ...urls(turn.responseText)]);
  if (urls(text).some(url => !allowedUrls.has(url))) return null;
  if (!turn.verifiedInventory && /\b(disponivel|disponiveis|em estoque|pronta entrega|restam|unidades)\b/.test(normalized)) return null;
  if (turn.status === "out_of_stock" && /\b(disponivel|disponiveis|em estoque|pronta entrega)\b/.test(normalized)) return null;
  if (turn.status === "in_stock" && /\b(sem estoque|indisponivel|esgotad[oa])\b/.test(normalized)) return null;
  // This read-only tool returns text and links; it cannot send product media.
  if (/\b(fotos?|imagens?|videos?)\b/.test(normalized)) return null;
  if (/\b(ultima unidade|ultimas unidades|restam \d|\d+ unidades)\b/.test(normalized)) return null;
  if (/\b(pagamento (?:confirmado|aprovado|recebido)|compra (?:concluida|confirmada)|pedido (?:feito|concluido|criado)|(?:ja |esta )?reservad[oa]|reuniao (?:marcada|confirmada))\b/.test(normalized)) return null;
  const sizes = normalized.match(/\b(?:pp|p|m|g|gg|xg|xgg|xl|xxl|[2-4]gg)\b/g) || [];
  if (sizes.some(size => !new RegExp(`\\b${size}\\b`).test(source))) return null;
  if (turn.verifiedUrls?.length && !turn.verifiedUrls.every(url => text.includes(url))) return null;
  return text;
}
