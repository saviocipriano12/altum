import { detectVerifiedCommercialFactRequest, requestsHumanHandoff } from "./server/ai/conversation-policy";

type HandoffDraftMessage = {
  id: string;
  sender?: "agent" | "client" | "system" | "bot";
  type?: string;
  text?: string;
  aiGenerated?: boolean;
};

function isHandoffFollowUp(text: string) {
  if (detectVerifiedCommercialFactRequest(text)) return false;
  const plain = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  // A purchase or a tracking question needs the actual order, not a handoff acknowledgement.
  if (/\b(?:compra|comprei|comprar|venda|entrega|encomenda|chegou|chega|rastreio|rastrear|produto|pagamento|paguei|numero do pedido)\b|\bpedido\s+(?:n[º°o]?\.?\s*|#\s*)?\d+\b/.test(plain)) return false;
  if (/\b(?:nao quero mais|nao me (?:envie|mande|procure)|pare de (?:enviar|mandar))\b/.test(plain)) return false;
  return /\b(?:pedido|solicitacao|atendimento|equipe|conversa)\b/.test(plain) &&
    /\b(?:olhar|olharam|viram|verificar|verificaram|avaliar|avaliaram|analisar|analisaram|retorno|novidade|atualizacao)\b/.test(plain);
}

export function buildInboxHandoffDraft(input: {
  sourceMessageId: string | null | undefined;
  contactName?: string | null;
  messages: readonly HandoffDraftMessage[];
}) {
  const sourceIndex = input.messages.findIndex(message => message.id === input.sourceMessageId);
  const source = input.messages[sourceIndex];
  if (source?.sender !== "client" || source.type !== "text" || !requestsHumanHandoff(source.text || "") ||
      detectVerifiedCommercialFactRequest(source.text || "")) return "";

  const sinceRequest = input.messages.slice(sourceIndex + 1);
  if (sinceRequest.some(message => message.sender === "agent" && !message.aiGenerated)) return "";
  const buyerReplies = sinceRequest.filter(message => message.sender === "client");
  if (buyerReplies.some(message => message.type !== "text" || !isHandoffFollowUp(message.text || ""))) return "";

  const firstName = input.contactName?.trim().match(/^[\p{L}][\p{L}\p{M}'’-]{0,39}(?=\s|$)/u)?.[0];
  const greeting = firstName ? `Oi, ${firstName}!` : "Oi!";
  return buyerReplies.length
    ? `${greeting} Assumi seu atendimento. Vou conferir o que ficou pendente nesta conversa e te atualizar por aqui.`
    : `${greeting} Sou da equipe e assumi seu atendimento. Vou conferir o que você já enviou por aqui.`;
}
