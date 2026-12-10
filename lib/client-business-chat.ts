export const BUSINESS_ASK_CAPABILITIES = ["view_metrics", "manage_ai", "manage_settings"] as const;
export const BUSINESS_ASK_PATH = "/cliente/painel/perguntar-cyprian";
export const BUSINESS_QUESTION_LIMIT = 500;
const savedTurns = 15;

export type BusinessChatScope = "company" | "personal";
type BusinessSource = { collection: string; period?: string };
export type BusinessAnswer = {
  text: string;
  title?: string;
  sources: BusinessSource[];
  metrics: Record<string, number>;
  suggestedQuestions: string[];
  mode?: "ai" | "verified_fallback";
  scope: BusinessChatScope;
  asOf?: string;
};
export type BusinessTurn = { id: string; question: string; answer: BusinessAnswer };
export type BusinessQuestion = { id: string; question: string };
export type BusinessChatInput = { draft: string; pending: BusinessQuestion | null };

export function businessChatKey(tenantId: string, userId: string, scope: BusinessChatScope) {
  return JSON.stringify(["cyprian:business-chat:v1", tenantId, userId, scope]);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, limit = BUSINESS_QUESTION_LIMIT) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

export function businessAnswer(value: unknown, scope: BusinessChatScope) {
  const answer = record(value);
  const body = text(answer.answer ?? answer.text, 12_000);
  if (!body || answer.scope !== scope) return null;
  const asOf = text(answer.asOf, 80);
  const normalized: BusinessAnswer = {
    scope, text: body, title: text(answer.title, 150),
    sources: Array.isArray(answer.sources) ? answer.sources.flatMap(source => {
      const { collection, period } = record(source);
      const key = text(collection, 100);
      return key ? [{ collection: key, period: text(period, 100) }] : [];
    }).slice(0, 16) : [],
    metrics: Object.fromEntries(Object.entries(record(answer.metrics))
      .filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])).slice(0, 16)),
    suggestedQuestions: Array.isArray(answer.suggestedQuestions) ? [...new Set(answer.suggestedQuestions.map(item => text(item)).filter(Boolean))].slice(0, 8) : [],
    mode: answer.mode === "ai" || answer.mode === "verified_fallback" ? answer.mode : undefined,
    asOf: Number.isFinite(Date.parse(asOf)) ? asOf : undefined,
  };
  return normalized;
}

export function restoreBusinessChat(value: string | null, scope: BusinessChatScope): BusinessTurn[] {
  if (!value) return [];
  try {
    const data = JSON.parse(value) as unknown;
    if (!Array.isArray(data)) return [];
    return data.slice(-savedTurns).flatMap(item => {
      const entry = record(item);
      const id = text(entry.id, 120);
      const question = text(entry.question);
      const answer = businessAnswer(entry.answer, scope);
      return id && question && answer ? [{ id, question, answer }] : [];
    });
  } catch {
    return [];
  }
}

export function restoreBusinessChatInput(value: string | null): BusinessChatInput {
  try {
    const saved = record(value ? JSON.parse(value) : null);
    const item = record(saved.pending);
    const id = text(item.id, 120);
    const question = text(item.question);
    if (id && question) return { draft: "", pending: { id, question } };
    return { draft: typeof saved.draft === "string" ? saved.draft.slice(0, BUSINESS_QUESTION_LIMIT) : "", pending: null };
  } catch {
    return { draft: "", pending: null };
  }
}

export function appendBusinessTurn(turns: BusinessTurn[], turn: BusinessTurn) {
  return [...turns, turn].slice(-savedTurns);
}

export function businessChatHistory(turns: BusinessTurn[]) {
  return turns.slice(-4).flatMap(turn => [
    { role: "user" as const, text: turn.question },
    { role: "assistant" as const, text: turn.answer.text.slice(0, 700) },
  ]);
}
