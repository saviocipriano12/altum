import test from "node:test";
import assert from "node:assert/strict";
import { requestsNewAppointment } from "../lib/appointment-request.ts";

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
