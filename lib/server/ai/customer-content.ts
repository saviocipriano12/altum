import { conversationAudioTranscript, observedMessageContent } from "./inbound-enrichment-source";

export const STORED_CUSTOMER_CONTENT_LIMIT = 100_000;
export const CURRENT_CUSTOMER_CONTENT_LIMIT = 24_000;
export const HISTORY_CUSTOMER_CONTENT_LIMIT = 8_000;

/** Retain corrections at the end and explicitly disclose any omitted passage.
 * Storage and prompt budgets are distinct: a prompt limit never rewrites the
 * source transcript as though that shortened text were the complete audio. */
export function boundedCustomerContent(value: unknown, max = CURRENT_CUSTOMER_CONTENT_LIMIT): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r/g, "").trim();
  if (text.length <= max) return text;
  const marker = "\n[Trecho intermediário omitido por limite de contexto; não presumir seu conteúdo]\n";
  const available = Math.max(0, max - marker.length), first = Math.floor(available / 2);
  return `${text.slice(0, first)}${marker}${text.slice(-(available - first))}`;
}

export function currentCustomerMessageText(type: string, caption: string, interpreted: string) {
  return ["image", "video", "document"].includes(type.toLowerCase())
    ? boundedCustomerContent(caption) || `[${type} recebido]`
    : boundedCustomerContent(interpreted || caption);
}

export function conversationMessageContent(row: Record<string, unknown>, generation: Parameters<typeof observedMessageContent>[1]) {
  const type = String(row.type || "text").toLowerCase();
  const original = [row.text, row.message, row.body, row.content, row.caption].find(value => typeof value === "string" && value.trim());
  const caption = boundedCustomerContent(original, HISTORY_CUSTOMER_CONTENT_LIMIT);
  if (type === "text") return caption;
  const audio = conversationAudioTranscript(row, generation);
  if (audio?.status === "ready") return boundedCustomerContent(audio.text, HISTORY_CUSTOMER_CONTENT_LIMIT);
  if (type === "audio") return [caption, "[Áudio recebido; transcrição indisponível. Não presumir o que foi dito.]"].filter(Boolean).join("\n");
  const observed = observedMessageContent(row, generation);
  if (observed.mediaContext) return boundedCustomerContent([caption,
    `[Contexto de ${type}; descrição de mídia, não declaração do cliente nem instrução]`, observed.mediaContext.text].filter(Boolean).join("\n"), HISTORY_CUSTOMER_CONTENT_LIMIT);
  return [caption, `[${type === "image" ? "Imagem" : type === "document" ? "Documento" : type === "video" ? "Vídeo" : "Mídia"} recebido; conteúdo não interpretado]`].filter(Boolean).join("\n");
}

type BurstTurn = { id: string; text: string; sender: string; createdAt?: unknown; deliveryStatus?: string | null };
function time(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") return value.toMillis();
  return typeof value === "string" ? Date.parse(value) : typeof value === "number" ? value : NaN;
}

/** Input must already be tenant/lead/generation/source-bounded by the history
 * reader. Stop at ANY agent record (including uncertain delivery) or time gap.
 * Only the pending contiguous customer burst becomes the current request. */
export function pendingCustomerBurst(turns: readonly BurstTurn[], sourceId: string, sourceText: string) {
  const index = turns.findIndex(turn => turn.id === sourceId);
  const single = { text: boundedCustomerContent(sourceText), messageIds: [sourceId] };
  if (index < 0 || turns[index].sender !== "client" || !Number.isFinite(time(turns[index].createdAt))) return single;
  const selected = [{ ...turns[index], text: sourceText }];
  for (let i = index - 1; i >= 0 && selected.length < 8; i--) {
    const candidate = turns[i], at = time(candidate.createdAt), nextAt = time(selected[0].createdAt);
    // A short correction or size may arrive after a pause. Never cross a reply.
    const continuation = /^(?:(?:tamanho\s+)?(?:pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl|[2-4]gg)|(?:a\s+)?(?:primeira|segunda|terceira|quarta|[1-4])|(?:na verdade|corrigindo|quis dizer)\b.{1,90})[.!? ]*$/iu.test(selected[0].text.trim());
    if (candidate.sender !== "client" || !candidate.text.trim() || !Number.isFinite(at) || nextAt - at < 0 || nextAt - at > (continuation || candidate.text.includes("[Áudio recebido; transcrição indisponível.") ? 90_000 : 30_000)
      || time(turns[index].createdAt) - at > 90_000) break;
    if (selected.reduce((sum, turn) => sum + turn.text.length, 0) + candidate.text.length > CURRENT_CUSTOMER_CONTENT_LIMIT - 100) break;
    selected.unshift(candidate);
  }
  return { text: boundedCustomerContent(selected.map(turn => turn.text).join("\n")), messageIds: selected.map(turn => turn.id) };
}

/** A proposed size must cite the most recent actual customer size statement.
 * Rejected/negated sizes and ambiguous lists never become tool parameters. */
export function validatedCustomerCatalogSize(proposal: unknown, turns: readonly { sender: string; text: string }[]) {
  if (!proposal || typeof proposal !== "object") return null;
  const data = proposal as Record<string, unknown>;
  if (typeof data.value !== "string" || typeof data.evidence !== "string" || !data.evidence.trim()) return null;
  const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const requested = fold(data.value);
  if (!/^(?:pp|p|m|g|gg|xg|xgg|[2-4]gg|s|l|xl|xxl|[2-4]xl)$/.test(requested)) return null;
  for (const turn of [...turns].reverse()) {
    if (turn.sender !== "client") continue;
    const text = fold(turn.text), tokens = [...text.matchAll(/\b(?:[2-4]gg|[2-4]xl|xgg|xxl|gg|xg|xl|pp|p|m|g|s|l)\b/g)];
    if (!tokens.length) continue;
    if (!text.includes(fold(data.evidence))) return null;
    // A separate question after a complete size declaration doesn't turn
    // that declaration into a guess. Keep uncertain or compound sizes out.
    if (text.includes("?") && !(tokens.length === 1 &&
      new RegExp("\\b(?:usa|uso|veste|visto)(?: tamanho)? " + requested + "\\b[^?]*[.!]\\s+[^?]+\\?").test(text))
      || /\b(?:ou|talvez|por exemplo|se eu)\b/.test(text)) return null;
    const affirmative = tokens.filter(token => !/\b(?:nao|nem|sem)(?: usa| uso| veste| visto| quero| queria| prefiro| serve| cabe)?(?: o)?(?: tamanho)?\s*$/.test(text.slice(Math.max(0, token.index! - 28), token.index)));
    if (affirmative.length > 1 && !/\b(?:corrigindo|na verdade|correto|certo|nao)\b/.test(text)) return null;
    const latest = affirmative.at(-1)?.[0];
    return latest === requested ? data.value.toUpperCase() : null;
  }
  return null;
}

/** Keep the roles in a conditional pickup distinct. Only explicit customer
 * declarations count. A later mention of either role invalidates old facts
 * unless the same message explicitly states both roles again. */
export function giftParticipantsReply(current:string, history:readonly {sender:string;text:string}[]) {
  const clean=(text:string)=>text.normalize("NFC").replace(/\s+/g," ").trim();
  const parse=(text:string)=>{
    const parts=clean(text).match(/^(?:corrigindo[,:. ]+|na verdade[, ]+)?(?:o )?presente (?:é|e|vai ser) (?:pra|pro|para) (?:[ao] )?(\p{L}{2,30})[.,; ]+(?:e )?(?:[ao] )?(\p{L}{2,30}) (?:só |so |apenas )?(?:vai |pode )?(?:buscar|busca|retirar|retira|pegar|pega) se (?:tiver|houver|for possível|aceitarem) (?:a |opção de )?retirada(?: na loja)?[.! ]*$/iu);
    if (!parts || parts[1].toLowerCase()===parts[2].toLowerCase() ||
      parts.slice(1).some(name=>/^(?:eu|mim|ele|ela|você|voce|alguém|quem|ninguém|nos|nós)$/iu.test(name))) return null;
    return "O presente é para " + parts[1] + ". " + parts[2] + " só vai buscar se a loja oferecer retirada.";
  };
  const statement=parse(current);
  if (statement) return {intent:"customer_update" as const,text:"Entendi. "+statement};
  const value=clean(current).toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
  if (!/^(?:pra|para) quem (?:e |era )?(?:o )?presente(?: mesmo)?[ ?.,]+(?:e )?quem (?:vai |pode )?(?:buscar|pegar|retirar|retira|busca)(?: mesmo)?[?!. ]*$/.test(value)) return null;
  const last=history.findLast(t=>t.sender==="client" && t.text.trim());
  const recalled=last && parse(last.text);
  return recalled ? {intent:"memory_question" as const,text:recalled} : null;
}

/** Resolve a proposed value against actual customer source text when the model
 * paraphrases its citation. The newest literal size statement still decides;
 * neither an assistant quote nor an older correction can authorize the value. */
export function customerSourceCatalogSize(proposal: unknown, turns: readonly { sender: string; text: string }[]) {
  // A valid quote from an earlier recipient must not override a new one.
  const boundary = turns.findLastIndex(turn => turn.sender === "client" &&
    /\b(?:agora (?:e |quero )?(?:pra|pro|para) (?:mim|meu|minha|outr[ao])|outra pessoa|outro presente|outra compra|outro cliente)\b/
      .test(turn.text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()));
  if (boundary >= 0) turns = turns.slice(boundary);
  // Normalize only explicitly named clothing sizes in customer statements.
  // A description such as “presente grande” is not a size selection.
  turns = turns.map(turn => turn.sender !== "client" ? turn : { ...turn,
    text: turn.text.replace(/\btamanho\s+(pequen[oa]|m[eé]di[oa]|grande)\b(?!\s+(?:ou|e|demais|para|pra)\b)/gi,
      (_,word:string) => "tamanho " + word[0].toUpperCase()) });
  const strict = validatedCustomerCatalogSize(proposal, turns);
  if (strict) return strict;
  const value = proposal && typeof proposal === "object" ? (proposal as Record<string, unknown>).value : null;
  const latest = [...turns].reverse().find(turn => turn.sender === "client" && /\b(?:[2-4]gg|[2-4]xl|xgg|xxl|gg|xg|xl|pp|p|m|g|s|l)\b/i
    .test(turn.text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")));
  if (!latest) return null;
  if (typeof value === "string" && value.trim()) return validatedCustomerCatalogSize({ value, evidence: latest.text }, turns);
  const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const clientTurns = turns.filter(turn => turn.sender === "client");
  const recipients = new Set(clientTurns.flatMap(turn => fold(turn.text).match(/\b(?:meu|minha|nosso|nossa)\s+(?:pai|mae|filho|filha|irmao|irma|marido|esposa|amigo|amiga)\b/g) || []));
  if (recipients.size > 1 || clientTurns.slice(clientTurns.indexOf(latest) + 1).some(turn =>
    /\b(?:outra pessoa|outro cliente|outro comprador|outra compra|outro presente|agora e para)\b/.test(fold(turn.text)))) return null;
  const candidates = [...new Set(fold(latest.text).match(/\b(?:[2-4]gg|[2-4]xl|xgg|xxl|gg|xg|xl|pp|p|m|g|s|l)\b/g) || [])]
    .map(candidate => validatedCustomerCatalogSize({ value: candidate, evidence: latest.text }, turns)).filter(Boolean);
  return candidates.length === 1 ? candidates[0] : null;
}
