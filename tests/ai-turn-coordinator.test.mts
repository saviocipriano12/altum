import assert from "node:assert/strict";
import test from "node:test";
import {
  getConversationTurnDocId,
  getLegacyConversationTurnDocId,
  isSupersededConversationTurn,
  remainingConversationSettleMs,
  resolveConversationDebounceMs,
} from "../lib/server/ai/turn-coordinator.ts";

test("conversation debounce gives the customer time to finish a short turn", () => {
  assert.equal(resolveConversationDebounceMs(), 3_500);
  assert.equal(resolveConversationDebounceMs({ configuredMs: "5200" }), 5_200);
  assert.equal(resolveConversationDebounceMs({ configuredMs: 99_000 }), 15_000);
});

test("manual retries are immediate", () => {
  assert.equal(resolveConversationDebounceMs({ source: "manual_retry" }), 0);
  assert.equal(resolveConversationDebounceMs({ source: "resume_pending" }), 0);
});

test("a delayed webhook waits only for the remainder of the persisted conversation window", () => {
  const schedule = { debounceMs: 3_500, safetyMarginMs: 350, availableAtMs: 13_500 };
  assert.equal(remainingConversationSettleMs({ ...schedule, nowMs: 10_000 }), 3_850);
  assert.equal(remainingConversationSettleMs({ ...schedule, nowMs: 12_000 }), 1_850);
  assert.equal(remainingConversationSettleMs({ ...schedule, nowMs: 13_600 }), 250);
  assert.equal(remainingConversationSettleMs({ ...schedule, nowMs: 14_000 }), 0);
  assert.equal(remainingConversationSettleMs({ ...schedule, availableAtMs: null, nowMs: 14_000 }), 3_850);
  assert.equal(remainingConversationSettleMs({ ...schedule, availableAtMs: 60_000, nowMs: 14_000 }), 3_850);
});

test("only the latest inbound message represents the current conversation turn", () => {
  assert.equal(isSupersededConversationTurn({ jobMessageId: "m1", latestMessageId: "m2" }), true);
  assert.equal(isSupersededConversationTurn({ jobMessageId: "m2", latestMessageId: "m2" }), false);
});

test("conversation coordinator ids are stable and firestore-safe", () => {
  assert.equal(getLegacyConversationTurnDocId("tenant/1", "chat 2"), "tenant_1_chat_2");
  assert.match(getConversationTurnDocId("tenant/1", "chat 2"), /^turn_v2_[a-f0-9]{64}$/);
});
