import assert from "node:assert/strict";
import test from "node:test";
import { resolveJourneyTask, type JourneyTaskOccurrence } from "../lib/crm-journey-task-lifecycle.ts";

const event: JourneyTaskOccurrence = { tenantId: "tenant", leadId: "lead", chatId: "chat", messageId: "reply", sender: "client",
  leadGeneration: "1:0", leadCreatedAtMs: 1000, chatGeneration: "2:0", chatCreatedAtMs: 2000, messageCreatedAtMs: 4000, occurredAtMs: 4000 };
function task(action = "send_first_contact") {
  return { tenantId: "tenant", leadId: "lead", source: "crm_automation", status: "pending", version: 1,
    reasonCode: `sales_journey_${action}`, taskKey: `sales_journey_${action}:captado`, createdAt: new Date(3000),
    ...(action !== "send_first_contact" ? { sourceChatId: "chat", sourceMessageId: "original" } : {}) };
}
test("a real customer message cancels obsolete initial outreach and waiting reminders", () => {
  for (const action of ["send_first_contact", "wait_for_reply", "follow_up"]) assert.deepEqual(resolveJourneyTask(task(action), 3000, event), { status: "canceled", reason: "customer_replied" });
  assert.equal(resolveJourneyTask(task("reply_now"), 3000, event), null);
});
test("an outbound reply completes only routine contact work and restarts the waiting period", () => {
  for (const action of ["send_first_contact", "reply_now", "follow_up"]) assert.deepEqual(resolveJourneyTask(task(action), 3000, { ...event, sender: "agent" }), { status: "done", reason: "reply_registered" });
  assert.deepEqual(resolveJourneyTask(task("wait_for_reply"), 3000, { ...event, sender: "agent" }), { status: "canceled", reason: "waiting_restarted" });
  for (const action of ["send_proposal", "offer_time_slots", "post_sale_checkin", "handle_objection"])
    assert.equal(resolveJourneyTask(task(action), 3000, { ...event, sender: "agent" }), null);
});
test("generation fields support saved Firestore timestamps without dropping the purchase boundary", () => {
  const current = { ...task("reply_now"), sourceLeadGeneration: { seconds: 1, nanoseconds: 0 }, sourceChatGeneration: { _seconds: 2, _nanoseconds: 0 }, sourceSelectionId: "purchase" };
  assert.deepEqual(resolveJourneyTask(current, 3000, { ...event, sender: "agent", selectionId: "purchase" }), { status: "done", reason: "reply_registered" });
  assert.equal(resolveJourneyTask(current, 3000, { ...event, sender: "agent", selectionId: "another" }), null);
});
test("human decisions, different records and incomplete provenance are preserved", () => {
  for (const patch of [{ source: "manual" }, { version: 2 }, { updatedBy: "seller" }, { updatedByName: "Seller" }, { status: "done" },
    { status: "canceled" }, { tenantId: "other" }, { leadId: "other" }, { taskKey: "other" }, { createdAt: null }, { sourceLeadGeneration: "old" },
    { sourceSelectionId: "old" }, { sourceChatId: "other" }, { sourceChatGeneration: "old", sourceChatId: "chat" }, { sourceMessageId: "reply" }])
    assert.equal(resolveJourneyTask({ ...task(), ...patch }, 3000, event), null, JSON.stringify(patch));
  assert.equal(resolveJourneyTask(task(), 3000, { ...event, selectionId: "new-purchase" }), null);
  assert.equal(resolveJourneyTask({ ...task("reply_now"), sourceChatId: null }, 3000, event), null);
});
test("old imports, recreated leads/chats and the triggering message cannot finish new work", () => {
  for (const patch of [{ messageCreatedAtMs: 2000 }, { occurredAtMs: 2000 }, { leadCreatedAtMs: 3500 }, { occurredAtMs: NaN },
    { messageCreatedAtMs: 3000 }]) assert.equal(resolveJourneyTask(task(), 3000, { ...event, ...patch }), null);
  assert.equal(resolveJourneyTask(task("reply_now"), 3000, { ...event, sender: "agent", chatCreatedAtMs: 3500 }), null);
  assert.equal(resolveJourneyTask(task(), NaN, event), null);
});
