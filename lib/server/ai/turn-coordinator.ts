import { createHash } from "node:crypto";

export const CONVERSATION_TURN_COLLECTION = "ai_conversation_turns_v2";
const DEFAULT_DEBOUNCE_MS = 3_500;
const MAX_DEBOUNCE_MS = 15_000;

function finiteNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveConversationDebounceMs(input?: {
  source?: string;
  overrideMs?: number;
  configuredMs?: string | number;
}) {
  const source = String(input?.source || "").trim().toLowerCase();
  if (source === "manual_retry" || source === "resume_pending") return 0;

  const requested = finiteNumber(input?.overrideMs);
  const configured = finiteNumber(input?.configuredMs);
  const value = requested ?? configured ?? DEFAULT_DEBOUNCE_MS;
  return Math.min(MAX_DEBOUNCE_MS, Math.max(0, Math.round(value)));
}

// Only the server-designated WhatsApp pilot uses this scheduling hint.
// It never changes model permissions or the worker's latest-message checks.
// Use Firestore creation time, not a timestamp supplied by a phone.
export function pilotSettleDelay(input: {
  nowMs: number; savedAtMs?: number; debounceMs: number; type: unknown; text?: unknown;
}) {
  const { debounceMs, savedAtMs, nowMs } = input;
  if (!savedAtMs || !Number.isFinite(savedAtMs) || savedAtMs > nowMs + 50 || nowMs-savedAtMs > 30_000) return debounceMs;
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const complete = input.type === "audio" || (input.type === "text" &&
    (/[?？]$/.test(text) || /^(?:oi|ol[aá]|bom dia|boa tarde|boa noite|[1-4])[!. ]*$/i.test(text)));
  if (!complete) return debounceMs;
  const elapsed = Math.max(0, nowMs - savedAtMs);
  // Leave a final coalescing margin even when admission (e.g. a voice
  // upload) took longer than the whole observation window.
  const wait = input.type === "text" && /^(?:oi|ol[aá]|bom dia|boa tarde|boa noite)[!. ]*$/i.test(text) ? 1_300 : 2_000;
  return Math.min(debounceMs, Math.max(600, wait - elapsed));
}

export function remainingConversationSettleMs(input: {
  debounceMs: number;
  safetyMarginMs: number;
  availableAtMs: number | null;
  nowMs: number;
}) {
  const fullWaitMs = input.debounceMs + input.safetyMarginMs;
  return input.availableAtMs === null ? fullWaitMs
    : Math.max(0, Math.min(fullWaitMs, input.availableAtMs + input.safetyMarginMs - input.nowMs));
}

export function getConversationTurnDocId(tenantId: string, chatId: string) {
  return `turn_v2_${createHash("sha256").update(JSON.stringify([tenantId, chatId])).digest("hex")}`;
}

export function getLegacyConversationTurnDocId(tenantId: string, chatId: string) {
  const raw = `${tenantId.trim()}_${chatId.trim()}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 440);
}

export function isSupersededConversationTurn(input: {
  jobMessageId: string;
  latestMessageId?: unknown;
}) {
  const latestMessageId = String(input.latestMessageId || "").trim();
  return Boolean(latestMessageId && latestMessageId !== input.jobMessageId.trim());
}

