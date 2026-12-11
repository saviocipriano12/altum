import assert from "node:assert/strict";
import test from "node:test";
import { nextInboxHandoffAction } from "../lib/inbox-handoff-context.ts";

test("the next step follows the scope of the verified appointment request", () => {
  const input = { awaitingHuman: false, canTakeover: false, hasCommitments: true };
  assert.match(nextInboxHandoffAction({ ...input, meetingChange: "reschedule" }), /combine outro/);
  assert.match(nextInboxHandoffAction({ ...input, meetingChange: "cancel" }), /confirmar o cancelamento/);
  assert.match(nextInboxHandoffAction(input), /combinados em aberto/);
});

test("a waiting handoff only asks an eligible viewer to assume the conversation", () => {
  const input = { awaitingHuman: true, hasCommitments: false };
  assert.match(nextInboxHandoffAction({ ...input, canTakeover: true }), /^Assuma/);
  assert.match(nextInboxHandoffAction({ ...input, canTakeover: false }), /^Aguarde a pessoa responsável/);
});

test("a newer customer reply takes priority over the request that triggered the handoff", () => {
  assert.match(nextInboxHandoffAction({ meetingChange: "cancel", hasCustomerUpdate: true, awaitingHuman: true,
    canTakeover: true, hasCommitments: true }), /^Confira a resposta mais recente/);
});
