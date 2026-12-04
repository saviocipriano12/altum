import assert from "node:assert/strict";
import { test } from "node:test";
import {
  businessHoursForRouting, changedSettings, hasCompanyReportChannel, isCompanyHour, isCompanyTimezone,
  isReportPhone, isStandardCompanyHours, readCompanyHours,
} from "../app/cliente/painel/configuracoes/empresa/company-settings.ts";

test("salvar um ajuste envia apenas os campos modificados e conserva valores válidos", () => {
  assert.deepEqual(changedSettings({ ownerName: "Ana", templateName: "relatorio_aprovado", enabled: true, sendHour: "18:30" },
    { ownerName: " Ana ", templateName: "relatorio_aprovado", enabled: true, sendHour: "19:00" }), { sendHour: "19:00" });
  assert.deepEqual(changedSettings({ enabled: true, ownerPhone: "5511999999999" }, { enabled: false, ownerPhone: "" }),
    { enabled: false, ownerPhone: "" });
});

test("o resumo de expediente mantém a convenção da distribuição e distingue observações existentes", () => {
  const custom = "Seg-Sex 8:30-19:00. Feriados fechados";
  assert.deepEqual(readCompanyHours(custom), { opening: "08:30", closing: "19:00", weekdays: true });
  assert.equal(isStandardCompanyHours(custom), false);
  const weekend = businessHoursForRouting("10:00", "16:30", false);
  assert.equal(isStandardCompanyHours(weekend), true);
  assert.deepEqual(readCompanyHours(weekend), { opening: "10:00", closing: "16:30", weekdays: false });
  assert.equal(isCompanyHour("24:00"), false);
  assert.equal(isCompanyTimezone("America/Manaus"), true);
  assert.equal(isCompanyTimezone("Fuso/Inexistente"), false);
});

test("o resumo distingue WhatsApp disponível, identificação regional e canal da agência", () => {
  assert.equal(isReportPhone("+55 (11) 98888-2222"), true);
  assert.equal(isReportPhone("+1 202 555 0179"), true);
  assert.equal(isReportPhone("telefone-11988882222"), false);
  assert.equal(isReportPhone("123"), false);
  const channel = { type: "whatsapp", status: "active", outboundReady: true };
  assert.equal(hasCompanyReportChannel([{ ...channel, metadata: { source: "agency_env" } }]), false);
  assert.equal(hasCompanyReportChannel([{ ...channel, outboundReady: false }]), false);
  assert.equal(hasCompanyReportChannel([channel]), true);
});
