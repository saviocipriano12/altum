import type { CommerceConversationTurn } from "./shopify-conversation-catalog";
import { productDisplayName } from "./shopify-conversation-catalog";

export type MessageIntent = "social" | "identity" | "catalog_request" | "business_question" | "human_handoff" | "customer_update" | "memory_question" | "media_request" | "other";
const messageIntents: MessageIntent[] = ["social", "identity", "catalog_request", "business_question", "human_handoff", "customer_update", "memory_question", "media_request", "other"];
export function normalizeMessageIntent(value: unknown): MessageIntent | undefined {
  return typeof value === "string" && messageIntents.includes(value as MessageIntent)
    ? value as MessageIntent : undefined;
}

export function unverifiedCatalogClaim(value: string) {
  const text = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /^(?:(?:oi|ola|boa noite|bom dia|boa tarde)[!, .]+)?(?:temos|tenho)[, ]+sim\b/.test(text)
    || /\b(?:temos|tenho|encontrei|oferecemos)\b(?!\s+(?:anotado|registrado|salvo|entendido))[^.!?]{0,110}\b(?:opcoes|modelos|tamanhos?|estoque|camisetas?|camisas?|moletons?)\b/.test(text)
    || /\b(?:esta|estao|temos|tenho)\b[^.!?]{0,50}\b(?:disponivel|disponiveis|em estoque|pronta entrega)\b/.test(text)
    || /\b(?:vou|vamos|irei)\s+(?:(?:te|lhe|agora)\s+)?(?:buscar|procurar|consultar|verificar)\b/.test(text);
}

/** Verify a proposed price about the already bound product with a fresh read.
 * This authorizes no purchase, new product selection or stock assumption. */
export function requiresBoundCatalogFactRead(input: { productName?: string; responseText?: string;
  intent?: MessageIntent; newSearch?: boolean; referentialQuestion?: boolean }) {
  if (!input.productName || !input.responseText || input.newSearch ||
    !(["catalog_request", "business_question"].includes(input.intent || "") || input.intent === "other" && input.referentialQuestion)) return false;
  const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  return fold(input.responseText).includes(fold(productDisplayName(input.productName)))
    && /(?:R\$\s*\d|\d[\d.,]*\s*reais\b)/i.test(input.responseText);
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
      messageIntent: { type: "string", enum: messageIntents },
      decision: { type: "string", enum: ["respond", "ask_more", "handoff", "skip"] }, reason: { type: "string" }, confidence: { type: "number" },
      responseText: { type: "string" }, nextAction: { type: "string" }, turnGoal: { type: "string" }, memorySummary: { type: "string" },
      catalogDirective: { type: "object", additionalProperties: false, required: ["action", "query", "evidence", "confidence", "requestedSize", "sizeEvidence"], properties: {
        action: { type: "string", enum: ["none", "search", "browse", "continue_selection", "purchase_link"] }, query: { type: "string" },
        evidence: { type: "string" }, confidence: { type: "number" },
        requestedSize: { type: "string" }, sizeEvidence: { type: "string" },
      } },
      extractedFields: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "value"],
        properties: { key: { type: "string", enum: extractionKeys }, value: { type: "string" } } } },
    },
  },
} } as const;

// Keep the existing CRM contract while avoiding a long list of nulls on every
// reply. Accept only known fields. Ambiguous duplicates are not CRM updates.
export function unpackCustomerFacts(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length > extractionKeys.length) return undefined;
  const facts = new Map<string, string | null>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || !extractionKeys.includes(entry.key) ||
        typeof entry.value !== "string" || !entry.value.trim()) continue;
    const fact = entry.value.trim();
    facts.set(entry.key, facts.has(entry.key) && facts.get(entry.key) !== fact ? null : fact);
  }
  return Object.fromEntries([...facts].filter(([, fact]) => fact !== null));
}

export function catalogDirectiveFields(value: unknown): { catalogSearch?: unknown; catalogContinuation?: unknown; catalogRequestedSize?: unknown; catalogBrowse?: unknown } {
  if (!value || typeof value !== "object") return {};
  const directive = value as Record<string, unknown>;
  const size = typeof directive.requestedSize === "string" && directive.requestedSize.trim() && typeof directive.sizeEvidence === "string"
    ? { catalogRequestedSize: { value: directive.requestedSize, evidence: directive.sizeEvidence } } : {};
  if (directive.action === "browse") return { catalogBrowse: { evidence: directive.evidence, confidence: directive.confidence }, ...size };
  if (directive.action === "search") return { catalogSearch: { kind: "product_search", query: directive.query,
    evidence: directive.evidence, confidence: directive.confidence }, ...size };
  if (directive.action === "continue_selection" || directive.action === "purchase_link") return { catalogContinuation: {
    action: directive.action, evidence: directive.evidence, confidence: directive.confidence,
  }, ...size };
  return {};
}
export type VerifiedCatalogReply = Pick<CommerceConversationTurn,
  "status" | "responseText" | "checkedAt" | "verifiedPrice" | "verifiedInventory" | "verifiedUrls" | "context" | "productDescription">;

export function catalogReplyEvidence(turn: VerifiedCatalogReply) {
  return { source: "shopify_live", status: turn.status, checkedAt: turn.checkedAt,
    verifiedPrice: turn.verifiedPrice, verifiedInventory: turn.verifiedInventory,
    facts: turn.responseText, allowedUrls: turn.verifiedUrls || [],
    product: turn.context?.productName || null, selection: turn.context?.selection || {},
    description: turn.productDescription || null,
    attributesMustComeFromDescription: true,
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
export function groundedCatalogRewrite(turn: VerifiedCatalogReply, proposed: unknown, customerEvidence = ""): string | null {
  if (typeof proposed !== "string" || !proposed.trim() || proposed.length > 1600) return null;
  const text = proposed.trim(), normalized = plain(text), source = plain(turn.responseText);
  const description = plain(turn.productDescription || ""), customer = plain(customerEvidence);
  for (const sentence of normalized.split(/(?<=[.!?])\s+/)) {
    const attributes = sentence.match(/\bgola\s+(?:redonda|polo|v|u|careca|alta)\b|\b(?:algodao|poliester|couro|licenciado|licenciada|original|oficial|impermeavel|antialergico)\b/g) || [];
    const uncertain = /\b(?:nao (?:informa|informado|confirmad[oa]|consigo confirmar|posso confirmar)|(?:preciso|precisamos) (?:ainda )?confirmar|sem confirmacao)\b/.test(sentence);
    const attributed = /\b(?:voce|seu pai|seu filho|sua filha)\b[^.!?]{0,60}\b(?:prefere|pediu|quer|evita|nao quer)\b/.test(sentence)
      && !/\b(?:a camisa|o produto|o modelo|essa camisa)\b[^.!?]{0,35}\b(?:tem|possui|e|vem)\b/.test(sentence);
    if (attributes.some(attribute => !source.includes(attribute) && !description.includes(attribute)
      && !uncertain && !(attributed && customer.includes(attribute)))) return null;
  }
  if (!turn.context?.pendingProducts?.length && /\b(?:temos|tenho|ha|existem)\s+(?:outras opcoes|outros modelos|outros produtos|mais modelos)\b/.test(normalized)) return null;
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
  if (/\b(?:vou|vamos|irei)\b[^.!?]{0,45}\b(?:providenciar|enviar|mandar|gerar)\b[^.!?]{0,35}\blink\b/.test(normalized)
    && !turn.verifiedUrls?.some(url => text.includes(url))) return null;
  if (/\b(ultima unidade|ultimas unidades|restam \d|\d+ unidades)\b/.test(normalized)) return null;
  if (/\b(pagamento (?:confirmado|aprovado|recebido)|compra (?:concluida|confirmada)|pedido (?:feito|concluido|criado)|(?:ja |esta )?reservad[oa]|reuniao (?:marcada|confirmada))\b/.test(normalized)) return null;
  const sizes = normalized.match(/\b(?:pp|p|m|g|gg|xg|xgg|xl|xxl|[2-4]gg)\b/g) || [];
  if (sizes.some(size => !new RegExp(`\\b${size}\\b`).test(source))) return null;
  if (turn.verifiedUrls?.length && !turn.verifiedUrls.every(url => text.includes(url))) return null;
  return text;
}
