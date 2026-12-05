import test from "node:test";
import assert from "node:assert/strict";
import { reviewWhatsAppTemplate, requiresWhatsAppTemplate } from "../lib/whatsapp-service-window.ts";

test("WhatsApp por sessão nunca herda bloqueio de templates da API oficial", () => {
  for (const provider of ["evolution", "evolution_api", "whatsapp_qr", "whatsapp_session", ""]) {
    assert.equal(requiresWhatsAppTemplate({ provider, requiresTemplate: true, lastInboundAt: 1, now: 100_000_000 }), false);
  }
});

test("API oficial mantém texto livre até completar 24 horas", () => {
  const lastInboundAt = 1_000_000;
  assert.equal(requiresWhatsAppTemplate({ provider: "meta_whatsapp", lastInboundAt, now: lastInboundAt + 23.75 * 3_600_000 }), false);
  assert.equal(requiresWhatsAppTemplate({ provider: "meta_whatsapp", lastInboundAt, now: lastInboundAt + 24 * 3_600_000 }), true);
});

test("API oficial sem mensagem recebida exige template, outros canais não", () => {
  assert.equal(requiresWhatsAppTemplate({ provider: "meta_whatsapp" }), true);
  assert.equal(requiresWhatsAppTemplate({ provider: "meta_whatsapp", channel: "instagram" }), false);
});

test("prévia preenche os campos na ordem do modelo e conserva a pontuação", () => {
  const template = {
    name: "retomar", language: "pt_BR", status: "approved",
    components: [
      { type: "HEADER", text: "Proposta", format: "TEXT" },
      { type: "BODY", text: "Olá, {{1}}. Veja {{2}}." },
      { type: "FOOTER", text: "Equipe" },
      { type: "BUTTONS", buttons: [{ text: "Detalhes" }] },
    ],
  };
  const review = reviewWhatsAppTemplate(template, [" Ana, da Loja "]);
  assert.deepEqual(review.fields, [" Ana, da Loja ", ""]);
  assert.equal(review.preview, "Proposta\nOlá, Ana, da Loja. Veja [campo 2].\nEquipe\nDetalhes");
  assert.equal(review.unsupported, false);
});

test("prévia identifica modelos que exigem recursos extras no envio", () => {
  const variants = [
    { type: "HEADER", format: "IMAGE" },
    { type: "BUTTONS", buttons: [{ url: "https://example.com/{{1}}" }] },
    { type: "BODY", text: "Olá, {{nome}}" },
    { type: "BODY", text: "Olá, {{21}}" },
  ];
  for (const component of variants) {
    const body = component.type === "BODY" ? [] : [{ type: "BODY", text: "Olá" }];
    const template = { name: "retomar", language: "pt_BR", status: "approved", components: [...body, component] };
    assert.equal(reviewWhatsAppTemplate(template, []).unsupported, true);
  }
});
