import assert from "node:assert/strict";
import { test } from "node:test";
import { assignedWhatsApps, numberHasAnotherChannel, workSessionId, workWhatsAppCondition, workWhatsAppNumber,
  type PersonalChannel } from "../app/cliente/painel/configuracoes/meu-whatsapp/personal-whatsapp.ts";

const personal: PersonalChannel = {
  id: "wa-self", type: "whatsapp", channelScope: "personal", ownerUserId: "seller", provider: "evolution",
  status: "active", connectionStatus: "ready", inboundReady: true, outboundReady: true, phoneNumber: "+55 11 90000-0101",
};

test("limits the directory to WhatsApp numbers assigned to the current user", () => {
  assert.deepEqual(assignedWhatsApps([
    { ...personal, id: "social", type: "instagram" },
    { ...personal, id: "colleague", ownerUserId: "other" },
    { ...personal, id: "company", channelScope: "shared" },
    personal,
  ], "seller"), [personal]);
});

test("recognizes another visible channel with the same number but excludes the exact edit target", () => {
  const number = workWhatsAppNumber("(11) 90000-0101");
  assert.equal(number, "5511900000101");
  assert.equal(workWhatsAppNumber("(55) 90000-0101"), "5555900000101");
  assert.equal(workWhatsAppNumber("+1 (415) 555-0170"), "14155550170");
  assert.equal(workWhatsAppNumber("11-abc"), "");
  assert.equal(numberHasAnotherChannel([personal], number), true);
  assert.equal(numberHasAnotherChannel([personal], number, personal.id), false);
  assert.equal(numberHasAnotherChannel([{ ...personal, type: "instagram" }], number), false);
});

test("keeps the effective session alias for older channels", () => {
  assert.equal(workSessionId(personal), personal.id);
  assert.equal(workSessionId({ ...personal, metadata: { instanceId: "legacy", deviceId: "later" } }), "legacy");
  assert.equal(workSessionId({ ...personal, metadata: { sessionId: "primary", instanceId: "legacy" } }), "primary");
});

test("ready inferred from configuration alone does not report a confirmed managed connection", () => {
  assert.equal(workWhatsAppCondition(personal).label, "Conexão a confirmar");
  assert.equal(workWhatsAppCondition({ ...personal, lastSyncAt: "2026-12-04T12:00:00Z" }).label, "Pronto para atender");
  assert.equal(workWhatsAppCondition({ ...personal, status: "inactive" }).label, "Desconectado");
});
