import test from "node:test";
import assert from "node:assert/strict";
import { combineAppointmentDayAndHour, readAppointmentDayOnly, readExplicitAppointmentPreference } from "../lib/appointment-preference.ts";
import { appointmentConditionReply, appointmentConflictReply, appointmentPreferenceQuestion, appointmentPreferenceReply, appointmentRequestHourQuestion, appointmentRequestReply, appointmentRequestTimeQuestion,
  readPendingAppointmentChange, requestsNewAppointment } from "../lib/appointment-request.ts";

test("recognizes a customer asking for a new meeting with or without a preference", () => {
  for (const text of [
    "Pode ser quinta à tarde para a demonstração. Dá pra reservar às 15h?",
    "Quero marcar uma reunião",
    "Podemos agendar a visita para terça?",
  ]) assert.equal(requestsNewAppointment(text), true, text);
});

test("uses a nearby delivered meeting question to interpret a short answer", () => {
  const question = "Podemos marcar uma demonstração. Qual horário seria melhor para você?";
  assert.equal(requestsNewAppointment("Quinta às 15h.", question), true);
  assert.equal(requestsNewAppointment("Quinta às 15h."), false);
  assert.equal(requestsNewAppointment("Quinta às 15h.", "Que horário você abre a loja?"), false);
  assert.equal(requestsNewAppointment("Sim.", question), false);
});

test("recognizes colloquial preferences without guessing invalid dates or unrelated intent", () => {
  const question = "Qual o melhor dia para a reunião?";
  for (const text of [
    "Segunda, às 15h", "Segunda às 15h!", "Pode ser na segunda às 15h",
    "Dia 15/12 às 15h", "15/12", "Prefiro dia 6/1, às 9h", "Às 15h!",
  ]) assert.equal(requestsNewAppointment(text, question), true, text);
  for (const text of [
    "Dia 31/02 às 15h", "Dia 15/17 às 15h", "Segunda às 15h tenho cliente",
    "Quero remarcar a reunião para segunda, às 15h",
  ]) assert.equal(requestsNewAppointment(text, question), false, text);
  assert.equal(requestsNewAppointment("Dia 15/12 às 15h"), false);
});

test("keeps informational, negative, status and change requests out of the booking path", () => {
  const question = "Podemos marcar uma demonstração. Qual horário seria melhor para você?";
  for (const text of [
    "Não quero agendar a demonstração.",
    "Quanto custa agendar uma consulta?",
    "Qual é o horário da reunião?",
    "Quero remarcar a reunião para sexta.",
    "Pode agendar a entrega na quinta?",
    "Quinta não consigo.",
    "Como funciona a demonstração?",
    "Quero saber quanto custa agendar uma consulta.",
    "Não marque a reunião ainda.",
  ]) assert.equal(requestsNewAppointment(text, question),false,text);
});

test("a pending meeting accepts a short correction only in the conversation that acknowledged it", () => {
  for (const text of ["Pode ser sexta às 10h?", "Quinta não consigo. Pode ser sexta às 10h?", "Sexta-feira às 10h", "Dia 15/12 às 15h"]) {
    assert.equal(readPendingAppointmentChange(text, appointmentRequestReply), "preference", text);
    assert.equal(readPendingAppointmentChange(text, "Quando você pretende pagar?"), null, text);
  }
  assert.equal(readPendingAppointmentChange("Pode remarcar a reunião?"), "ask_preference");
  assert.equal(readPendingAppointmentChange("Pode mudar o horário da reunião para terça às 15h?"), "preference");
  assert.equal(readPendingAppointmentChange("Segunda às 9h", appointmentPreferenceQuestion), "preference");
  assert.equal(readPendingAppointmentChange("Pode ser terça às 15h.", appointmentRequestTimeQuestion), "preference");
  assert.equal(readPendingAppointmentChange("Terça às 15h ou às 16h", appointmentRequestTimeQuestion), null);
  assert.equal(requestsNewAppointment("Terça às 15h ou às 16h", appointmentRequestTimeQuestion), false);
  assert.equal(readPendingAppointmentChange("Dia 31/02 às 15h", appointmentPreferenceReply), null);
  assert.equal(readPendingAppointmentChange("Quero marcar uma reunião terça às 16h.", appointmentConflictReply), "preference");
  assert.equal(readPendingAppointmentChange("Pode ser terça às 16h.", appointmentConditionReply), "preference");
  assert.equal(readPendingAppointmentChange("Quero marcar uma reunião terça às 16h.", appointmentRequestReply), null);
});

test("a request to cancel a different purchase or a hypothetical question never withdraws a meeting", () => {
  assert.equal(readPendingAppointmentChange("Quero cancelar a reunião"), "cancel");
  assert.equal(readPendingAppointmentChange("Pode cancelar o pedido. Vou deixar a reunião para outro mês.", appointmentPreferenceReply), "cancel");
  assert.equal(readPendingAppointmentChange("Pode cancelar"), null);
  for (const text of ["Não quero cancelar a reunião", "E se eu cancelar a reunião?", "Quero cancelar meu pedido de camiseta", "Sexta eu pago", "Na quinta às 10h eu busco o pedido"] ) {
    assert.equal(readPendingAppointmentChange(text, appointmentRequestReply), null, text);
  }
});

test("resolves an exact preference in the company timezone relative to the source message", () => {
  const received = Date.parse("2026-12-07T15:00:00Z");
  const reads = (text: string) => readExplicitAppointmentPreference(text, received, "America/Sao_Paulo");
  assert.deepEqual(reads("Quero agendar uma reunião sexta às 10h"), {
    startAt: "2026-12-11T13:00:00.000Z", endAt: "2026-12-11T14:00:00.000Z", timeZone: "America/Sao_Paulo",
  });
  assert.equal(reads("Amanhã às 9")?.startAt, "2026-12-08T12:00:00.000Z");
  assert.equal(reads("Quero agendar dia 10/12, às 14:30")?.startAt, "2026-12-10T17:30:00.000Z");
  assert.equal(reads("Não vou conseguir. Pode ser sexta às 11h?")?.startAt, "2026-12-11T14:00:00.000Z");
  assert.equal(reads("Quero marcar sexta às 10h se estiver livre.")?.startAt, "2026-12-11T13:00:00.000Z");
  const yearEnd = Date.parse("2026-12-31T23:30:00Z");
  assert.equal(readExplicitAppointmentPreference("Dia 2/1 às 10h", yearEnd, "America/Sao_Paulo")?.startAt,
    "2027-01-02T13:00:00.000Z");
});

test("leaves broad, competing, elapsed, invalid and ambiguous preferences for the team", () => {
  const received = Date.parse("2026-12-07T15:00:00Z");
  for (const text of ["sexta à tarde", "sexta às 10h ou 11h", "hoje às 8h", "segunda às 15h", "sexta depois das 10h",
    "segunda que vem às 15h", "dia 30/2 às 15h", "Amanhã às 10:6", "Sexta às 10h no fuso de Lisboa", "às 10h",
    "Quero marcar sexta às 10h se meu sócio puder.", "Se eu conseguir sair, quero agendar sexta às 10h."]) {
    assert.equal(readExplicitAppointmentPreference(text, received, "America/Sao_Paulo"), null, text);
  }
  assert.equal(readExplicitAppointmentPreference("Dia 14/3 às 2:30", Date.parse("2027-03-13T16:00:00Z"), "America/New_York"), null);
  assert.equal(readPendingAppointmentChange("Prefiro terça às 14h", appointmentConflictReply), "preference");
});

test("anchors a day-only meeting answer to its original message and accepts one exact hour", () => {
  const timeZone = "America/Sao_Paulo";
  const monday = Date.parse("2026-12-07T15:00:00Z");
  const tuesdayMorning = Date.parse("2026-12-08T12:00:00Z");
  const day = readAppointmentDayOnly("Amanhã.", monday, timeZone);
  assert.deepEqual(day, {date: "2026-12-08", timeZone});
  assert.equal(readAppointmentDayOnly("Quero agendar uma reunião sexta-feira", monday, timeZone)?.date, "2026-12-11");
  assert.equal(readAppointmentDayOnly("Quero agendar uma reunião sexta à tarde", monday, timeZone), null);
  assert.equal(readAppointmentDayOnly("Dia 31/2", monday, timeZone), null);
  assert.equal(readPendingAppointmentChange("Pode confirmar às 15h?", appointmentRequestHourQuestion), "preference");
  assert.equal(readPendingAppointmentChange("Pode confirmar às 15h?", "Qual o horário de entrega?"), null);
  assert.equal(combineAppointmentDayAndHour(day!.date, "Pode confirmar às 15h?", tuesdayMorning, timeZone)?.startAt, "2026-12-08T18:00:00.000Z");
  for (const hour of ["às 25h", "às 15h ou às 16h", "às 15h se meu sócio puder", "às 15h no horário de Lisboa"]) {
    assert.equal(combineAppointmentDayAndHour(day!.date, hour, tuesdayMorning, timeZone), null);
  }
  assert.equal(combineAppointmentDayAndHour(day!.date, "às 15h", tuesdayMorning + 86_400_000, timeZone), null);
});
