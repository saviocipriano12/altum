import test from "node:test";
import assert from "node:assert/strict";
import { evaluateInboxAssignment, filterEligibleOperators } from "../lib/inbox-routing-policy.ts";
import { isOpenUnassignedConversation } from "../lib/commercial-record-access.ts";
const operator = (userId, extra = {}) => ({ userId, name: userId, team: "sales", teamId: "sales", availability: "online", allowedChannels: [], maxOpenChats: null, ...extra });
const rules = { defaultTeam: "sales", teams: [], preferOnlineAgents: true, strictChannelRouting: true, fallbackToAnyAgent: false };
const eligible = (operators, extra = {}) => filterEligibleOperators({ operators, activeLoads: new Map(), channel: "whatsapp", rules, ...extra });
test("never assigns offline operators when everyone is offline", () => {
  assert.deepEqual(eligible([operator("a", { availability: "offline" })]), []);
});
test("full online operator does not hide available busy operator", () => {
  assert.deepEqual(eligible([operator("a", { maxOpenChats: 1 }), operator("b", { availability: "busy" })], { activeLoads: new Map([["a", 1]]) }).map(x => x.userId), ["b"]);
});
test("strict channel coverage without fallback leaves work unassigned", () => {
  assert.deepEqual(eligible([operator("a", { allowedChannels: ["instagram"] })]), []);
});
test("channel team takes precedence over default team", () => {
  assert.deepEqual(eligible([operator("a"), operator("b", { teamId: "support" })], { rules: { ...rules, teams: [{ id: "support", channels: ["whatsapp"] }] } }).map(x => x.userId), ["b"]);
});
test("missing team without fallback leaves work unassigned", () => {
  assert.deepEqual(eligible([operator("a", { teamId: "other" })]), []);
});
test("busy operator with channel permission is preferred over online operator without it", () => {
  assert.deepEqual(eligible([operator("a", { allowedChannels: ["instagram"] }), operator("b", { availability: "busy", allowedChannels: ["whatsapp"] })]).map(x => x.userId), ["b"]);
});

test("strict channel mode takes an eligible alternative team and keeps the channel restriction", () => {
  const a = operator("a", { allowedChannels: ["instagram"] });
  const b = operator("b", { teamId: "support", allowedChannels: ["whatsapp"] });
  const alternative = { rules: { ...rules, fallbackToAnyAgent: true } };
  assert.deepEqual(eligible([a, b], alternative).map(x => x.userId), ["b"]);
  assert.deepEqual(eligible([a], alternative), []);
});

test("assignment explains when work stays in the company queue", () => {
  const automatic = { ...rules, autoAssignOnInbound: true, businessHoursOnly: true,
    assignmentMode: "least_loaded", prioritizeHighPriority: true, lastAssignedUserId: "" };
  const a = operator("a", { maxOpenChats: 2 });
  const input = { operators: [a], rules: automatic, withinBusinessHours: true, activeLoads: new Map([["a", 2]]) };
  assert.equal(evaluateInboxAssignment(input).reason, "at_capacity");
  assert.equal(evaluateInboxAssignment({ ...input, withinBusinessHours: false }).reason, "outside_hours");
  assert.equal(evaluateInboxAssignment({ ...input, operators: [{ ...a, availability: "offline" }] }).reason, "offline");
  assert.equal(evaluateInboxAssignment({ ...input, activeLoads: new Map([["a", 1]]) }).operator?.userId, "a");
});

test("unassigned waiting conversations stay visible after the response deadline", () => {
  assert.equal(isOpenUnassignedConversation({ status: "open", assignedTo: null, queueStatus: "sla_breached" }), true);
  assert.equal(isOpenUnassignedConversation({ status: "pending", queueStatus: "triage" }), true);
  assert.equal(isOpenUnassignedConversation({ status: "open", ownerId: "legacy_owner" }), false);
  assert.equal(isOpenUnassignedConversation({ status: "resolved", assignedTo: null }), false);
});
