import { extractObservedCommercialFacts } from "@/lib/server/crm/conversation-facts";
import { asksForOwnBudgetInContext } from "./conversation-policy";
import { readObservedBuyerBudget } from "./buyer-budget-recall";
import { isUndeliveredConversationTurn, type ContextTurn } from "./conversation-context";

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Recall customer facts from their statements; a plan's user limit is not the customer's team size. */
export function findBuyerContextRecall(inbound: string, turns: readonly ContextTurn[], messageId: string, knownOffers: readonly (string | null | undefined)[] = []) {
  if (!asksForOwnBudgetInContext(inbound)) return null;
  const question = normalize(inbound);
  const asksTeam = /\b(?:quantos|quantas) (?:vendedores|atendentes|pessoas|funcionarios)\b|\btamanho (?:da minha|da nossa|da) equipe\b/.test(question);
  const asksOffer = /\bqual (?:foi |era |e )?(?:o )?(?:plano|pacote) (?:que )?(?:discutimos|conversamos|falamos|voce recomendou|recomendou)\b/.test(question);
  if (!asksTeam && !asksOffer) return null;
  const current = turns.findIndex(turn => turn.id === messageId);
  if (current < 0) return null;
  const previous = turns.slice(0, current);
  const budget = readObservedBuyerBudget(turns, messageId);
  let team: string | undefined;
  for (const turn of [...previous].reverse()) {
    if (turn.sender !== "client") continue;
    team = extractObservedCommercialFacts(turn.text).teamSize;
    if (team) break;
  }
  let offer: string | undefined;
  if (asksOffer) for (const turn of [...previous].reverse()) {
    if (turn.sender !== "agent" || isUndeliveredConversationTurn(turn)) continue;
    const candidates = [...knownOffers.filter((value): value is string => typeof value === "string" && !!value.trim()),
      ...[...turn.text.matchAll(/\b(?:Plano|Pacote)\s+[A-ZÀ-Ý][\p{L}\d-]*(?:\s+[A-ZÀ-Ý][\p{L}\d-]*){0,2}/gu)].map(match => match[0])];
    const mentions = new Map(candidates.filter(name => name.length <= 120 && ` ${normalize(turn.text)} `.includes(` ${normalize(name)} `))
      .map(name => [normalize(name), name]));
    if (!mentions.size) continue;
    if (mentions.size === 1) offer = [...mentions.values()][0];
    break;
  }
  const parts: string[] = [];
  if (asksTeam) parts.push(team ? `Você informou uma equipe de ${team}.` : "Não encontrei o tamanho da sua equipe confirmado nesta negociação.");
  if (asksOffer) parts.push(offer ? `Conversamos sobre o ${offer}.` : "Não encontrei um único plano confirmado na conversa recente.");
  parts.push(budget ? `Seu orçamento informado é de R$ ${budget.replace(/ reais?$/, "")}.`
    : budget === "" ? "Você deixou o orçamento em aberto." : "Não encontrei um orçamento informado por você nesta negociação.");
  return { kind: "buyer_budget" as const, text: parts.join(" ") };
}
