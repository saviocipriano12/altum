import assert from "node:assert/strict";
import { test } from "node:test";
import { whatsappSessionFeedback } from "../lib/whatsapp-session-feedback.ts";

test("a successful session response reports an existing connection without claiming a QR", () => {
  const result = whatsappSessionFeedback("qr", { ok: true, data: { status: "connected" } });
  assert.equal(result.label, "Conectado");
  assert.match(result.message, /já está conectado/);
  assert.equal(result.qr, null);
});

test("a successful response without a code distinguishes pending from unavailable", () => {
  const cases = [
    ["connecting", "Conectando", /Aguarde/],
    ["qr_required", "Pareamento pendente", /não retornou o QR/],
    ["not_configured", "Indisponível", /não oferece/],
    [undefined, "Status indisponível", /não retornou o QR/],
  ] as const;
  for (const [status, label, message] of cases) {
    const result = whatsappSessionFeedback("qr", { ok: true, data: { status, qr: "   " } });
    assert.equal(result.label, label);
    assert.match(result.message, message);
    assert.equal(result.qr, null);
    assert.equal(result.tone, "warning");
  }
});

test("the pairing image, text codes and failed requests use separate feedback", () => {
  const dataUrl = "data:image/png;base64,aW1hZ2U=";
  assert.deepEqual(whatsappSessionFeedback("qr", { ok: true, data: { qr: dataUrl } }).qr,
    { kind: "image", value: dataUrl });
  assert.deepEqual(whatsappSessionFeedback("qr", { ok: true, data: { qr: "PAIR-123" } }).qr,
    { kind: "text", value: "PAIR-123" });
  assert.equal(whatsappSessionFeedback("status", { ok: true, data: { qr: dataUrl } }).qr, null);
  for (const response of [
    { ok: false, data: { error: "Falha", qr: dataUrl } },
    { ok: true, data: { status: "error", qr: dataUrl } },
    { ok: true, data: { ok: false, qr: dataUrl } },
  ]) {
    const result = whatsappSessionFeedback("qr", response);
    assert.equal(result.tone, "danger");
    assert.equal(result.qr, null);
  }
});

test("a gateway outage reports that the connection could not be checked", () => {
  const message = "Não foi possível consultar a conexão do WhatsApp agora.";
  assert.deepEqual(whatsappSessionFeedback("status", { ok: false, data: { status: "unavailable", message } }),
    { label: "Consulta indisponível", tone: "warning", qr: null, message });
});
