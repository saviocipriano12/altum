import assert from "node:assert/strict";
import test from "node:test";
import {inboxAttendanceState} from "../lib/inbox-attendance-state.ts";

test("the Inbox cannot claim that a conversation is automated before checking its mode", () => {
  assert.equal(inboxAttendanceState({}), null);
  assert.equal(inboxAttendanceState({companyEnabled: true})?.label, "IA habilitada");
  assert.equal(inboxAttendanceState({companyEnabled: false})?.label, "IA desativada");
  assert.equal(inboxAttendanceState({companyEnabled: true, chatPaused: true})?.detail,
    "As respostas da IA estão pausadas nesta conversa.");
  assert.equal(inboxAttendanceState({companyEnabled: true, companyPaused: true})?.detail,
    "As respostas da IA estão pausadas para a empresa.");
  assert.equal(inboxAttendanceState({companyEnabled: true, testRestricted: true})?.label, "Fora do teste da IA");
  assert.equal(inboxAttendanceState({companyEnabled: true, testRestricted: false})?.label, "IA em teste");
});

test("an active operation requires a confirmed agent owner and gives human handoff precedence", () => {
  const agent = {commercialExecution: "active", commercialAgentActive: true, companyEnabled: false} as const;
  assert.equal(inboxAttendanceState(agent)?.label, "IA no controle");
  assert.equal(inboxAttendanceState({...agent, commercialAgentActive: false}), null);
  assert.equal(inboxAttendanceState({...agent, humanOwned: true})?.label, "Equipe no controle");
  assert.equal(inboxAttendanceState({...agent, awaitingHuman: true, humanOwned: true})?.label, "Aguardando equipe");
  assert.equal(inboxAttendanceState({...agent, commercialExecution: "suspended"})?.label, "IA pausada");
  assert.equal(inboxAttendanceState({...agent, opportunityUnlinked: true})?.label, "Revisar oportunidade");
  assert.equal(inboxAttendanceState({...agent, group: true}), null);
  assert.equal(inboxAttendanceState({...agent, status: "resolved"}), null);
});

test("an automatic contact block stays visible for AI, human and previously resolved conversations", () => {
  const input = { automaticContactBlocked: true, commercialExecution: "active", commercialAgentActive: true } as const;
  for (const state of [input, { ...input, humanOwned: true }, { ...input, status: "resolved" }]) {
    const attendance = inboxAttendanceState(state);
    assert.equal(attendance?.label, "Envios automáticos bloqueados");
    assert.match(attendance?.detail || "", /Respostas manuais/);
  }
  assert.equal(inboxAttendanceState({ ...input, group: true }), null);
});
