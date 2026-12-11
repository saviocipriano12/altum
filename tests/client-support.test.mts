import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSupportHandoffSummary, clientSupportContactLinks, continuesSupportImplementation, detectSupportTopic, isSupportTopic, redactSupportText, requestedSupportName, requestsHumanSupport, requestsSubscriptionStatus, supportChannelRequested, supportAppointmentFromReturnHref, supportAppointmentHelpHref, supportConversationFromReturnHref, supportConversationHref, supportImplementationHref } from "../lib/client-support";
import { requestsSupportChargeDetails, supportChargeFromReturnHref, supportChargeHelpHref } from "../lib/client-support";
import { supportChannelFromReturnHref, supportChannelHelpHref, supportChannelHref } from "../lib/client-support";
import { requestsSupportCaseStatus, supportCampaignHelpHref, supportConversationOrigin, supportRequestHref } from "../lib/client-support";

test("support case questions keep one protocol and use the last discussed case on a follow-up", () => {
  const reference = "CY-A123B456C789";
  assert.deepEqual(requestsSupportCaseStatus("Acompanhar meu último pedido de suporte", "unknown", null), { kind: "latest" });
  assert.deepEqual(requestsSupportCaseStatus("O suporte já respondeu?", "support_case", reference), { kind: "reference", reference });
  assert.deepEqual(requestsSupportCaseStatus("E agora?", "support_case", reference), { kind: "reference", reference });
  assert.deepEqual(requestsSupportCaseStatus("Conferir protocolo cy-a123b456c789", "unknown", null), { kind: "reference", reference });
  assert.deepEqual(requestsSupportCaseStatus("Acompanhar chamado CY-A123B456C789 e CY-0000000000FF", "unknown", null), { kind: "multiple" });
  assert.equal(requestsSupportCaseStatus("O cliente já pagou o pedido?", "unknown", null), null);
  assert.equal(requestsSupportCaseStatus("Como troco meu cartão?", "support_case", reference), null);
  assert.equal(supportRequestHref("empresa-qa", reference, "team_01234567-89ab-cdef-0123-456789abcdef"),
    "/cliente/painel/suporte?tenantId=empresa-qa&protocolo=CY-A123B456C789&resposta=team_01234567-89ab-cdef-0123-456789abcdef");
});

test("support opens an exact company channel and rejects ambiguous or foreign references", () => {
  const tenantId = "empresa-a";
  const channelId = "instagram-conta-1";
  const help = new URL(supportChannelHelpHref(tenantId, channelId), "https://cyprian.invalid");
  const origin = help.searchParams.get("voltar")!;
  assert.equal(origin, supportChannelHref(tenantId, channelId));
  assert.equal(supportChannelFromReturnHref(origin, tenantId), channelId);
  assert.equal(supportChannelFromReturnHref(origin, "empresa-b"), null);
  assert.equal(supportChannelFromReturnHref(origin + "&channelId=conta-2", tenantId), null);
  assert.equal(supportChannelFromReturnHref(origin + "&tenantId=empresa-b", tenantId), null);
  assert.equal(supportChannelFromReturnHref(origin.replace("/canais?", "/meu-whatsapp?"), tenantId), null);
});

test("support keeps one charge and one workspace and distinguishes subscription questions", () => {
  for (const kind of ["review", "finance"] as const) {
    const charge = { kind, id: "cobranca-qa" };
    const help = new URL(supportChargeHelpHref("empresa-qa", charge), "https://cyprian.invalid");
    const origin = help.searchParams.get("voltar")!;
    assert.deepEqual(supportChargeFromReturnHref(origin, "empresa-qa"), charge);
    assert.equal(supportChargeFromReturnHref(origin, "outra-empresa"), null);
    assert.equal(supportChargeFromReturnHref(origin + "&chargeId=segunda", "empresa-qa"), null);
    assert.equal(supportChargeFromReturnHref(origin + "&tenantId=outra-empresa", "empresa-qa"), null);
  }
  assert.ok(requestsSupportChargeDetails("Conferir a situação desta cobrança", "unknown"));
  assert.ok(requestsSupportChargeDetails("E agora?", "commercial_billing"));
  assert.equal(requestsSupportChargeDetails("A cobrança da Cyprian venceu?", "commercial_billing"), false);
  assert.equal(requestsSupportChargeDetails("Como troco o cartão?", "commercial_billing"), false);
});

test("support only renames an operator after a direct request with one valid display name", () => {
  assert.equal(requestedSupportName("Por favor, mude meu nome para Ana D’Ávila."), "Ana D’Ávila");
  assert.equal(requestedSupportName("Pode trocar meu nome para João Silva, por favor?"), "João Silva");
  assert.equal(requestedSupportName("Como troco meu nome para Ana Silva?"), null);
  assert.equal(requestedSupportName("Mude o nome do meu cliente para Ana Silva"), null);
  assert.equal(requestedSupportName("Mude meu nome para Ana e meu e-mail"), null);
  assert.equal(requestedSupportName("Mude meu nome para Ana#123"), null);
});

test("support guides keep the requested channel and recognized subject", () => {
  assert.equal(detectSupportTopic("Bloqueei as notificações"), "notifications");
  assert.equal(detectSupportTopic("Como troco o cartão?"), "billing");
  assert.equal(detectSupportTopic("Meu Instagram desconectou"), "channels");
  assert.equal(supportChannelRequested("O Instagram parou de funcionar"), "instagram");
  assert.equal(isSupportTopic("rename_profile"), false);
});

test("clear requests for human support can bypass topic classification", () => {
  assert.equal(requestsHumanSupport("Quero falar com uma pessoa."), true);
  assert.equal(requestsHumanSupport("Como faço para falar com um atendente?"), true);
  assert.equal(requestsHumanSupport("Suporte humano, por favor!"), true);
  assert.equal(requestsHumanSupport("Um atendente da empresa perdeu a senha."), false);
  assert.equal(requestsHumanSupport("Não quero falar com um atendente."), false);
});

test("support distinguishes sales collections from the Cyprian subscription", () => {
  assert.equal(detectSupportTopic("Meu cliente já pagou o Pix do pedido?"), "commercial_billing");
  assert.equal(detectSupportTopic("Onde está a cobrança do meu cliente?"), "commercial_billing");
  assert.equal(detectSupportTopic("A cliente já pagou?"), "commercial_billing");
  assert.equal(detectSupportTopic("Sou cliente e o pagamento está pendente."), "billing");
  assert.equal(detectSupportTopic("A cobrança da Cyprian venceu? Sou cliente há um ano."), "billing");
  assert.equal(detectSupportTopic("Meu plano está ativo?"), "billing");
  assert.equal(detectSupportTopic("Não recebo notificações do pagamento"), "notifications");
  assert.equal(detectSupportTopic("E qual é a situação agora?"), "unknown");
  assert.equal(requestsSubscriptionStatus("Já paguei e continua com problema"), true);
  assert.equal(requestsSubscriptionStatus("Meu plano está ativo?"), true);
  assert.equal(requestsSubscriptionStatus("E qual é a situação agora?"), true);
  assert.equal(requestsSubscriptionStatus("Como troco o cartão?"), false);
});

test("the model's issue description has contact links and obvious credentials removed", () => {
  const clean = redactSupportText("Contato: nome@demo.invalid. senha: Fake123! e código 123456. Veja https://example.invalid/caso");
  assert.doesNotMatch(clean, /nome@|Fake123|123456|example\.invalid/);
  assert.match(clean, /\[dado de acesso\]/);
});

test("support recognizes setup questions and keeps their origin and criterion", () => {
  assert.equal(detectSupportTopic("O que falta para começar a atender?"), "implementation");
  assert.equal(detectSupportTopic("Como retomo a Implantação?"), "implementation");
  assert.equal(detectSupportTopic("Não consigo responder nesta conversa"), "conversations");
  assert.equal(continuesSupportImplementation("Já conectei o WhatsApp, e agora?"), true);
  assert.equal(continuesSupportImplementation("E agora?"), true);
  assert.equal(continuesSupportImplementation("Como reconectar o WhatsApp?"), false);
  const origin = "/cliente/painel/inbox?tenantId=empresa-qa&chatId=conversa-qa";
  const href = new URL(supportImplementationHref("empresa-qa", "channel_connected", origin), "https://cyprian.invalid");
  assert.equal(href.pathname, "/cliente/painel/go-live");
  assert.equal(href.searchParams.get("tenantId"), "empresa-qa");
  assert.equal(href.searchParams.get("item"), "channel_connected");
  assert.equal(href.searchParams.get("voltar"), origin);
  assert.equal(href.hash, "#implantacao-channel_connected");
});

test("contextual help recognizes reply problems and keeps only the selected conversation", () => {
  assert.equal(detectSupportTopic("Não consigo responder nesta conversa do WhatsApp"), "conversations");
  assert.equal(detectSupportTopic("Minha mensagem não foi enviada"), "conversations");
  assert.equal(detectSupportTopic("Não consigo enviar a cobrança do cliente"), "commercial_billing");
  assert.equal(detectSupportTopic("Não consigo enviar o e-mail para redefinir a senha"), "access");
  assert.equal(detectSupportTopic("O Instagram não recebe mensagens"), "channels");
  const href = supportConversationHref("empresa-qa", "conversa-qa");
  assert.equal(href, "/cliente/painel/inbox?tenantId=empresa-qa&chatId=conversa-qa");
  assert.equal(supportConversationFromReturnHref(href + "&messageId=outra-ficha", "empresa-qa"), "conversa-qa");
  assert.equal(supportConversationFromReturnHref(href, "outra-empresa"), null);
  assert.equal(supportConversationFromReturnHref(href + "&chatId=outra-ficha", "empresa-qa"), null);
  assert.equal(supportConversationFromReturnHref("https://example.invalid" + href, "empresa-qa"), null);
  assert.equal(supportConversationFromReturnHref("/cliente/painel/conta?tenantId=empresa-qa&chatId=conversa-qa", "empresa-qa"), null);
});

test("support history follows the exact record and keeps general support separate", () => {
  const tenantId = "empresa-a";
  const read = (href: string | null, canManageCampaigns = true) => supportConversationOrigin(href, tenantId, canManageCampaigns);
  const returnsTo = (supportHref: string) => new URL(supportHref, "https://cyprian.invalid").searchParams.get("voltar");
  const firstChat = supportConversationHref(tenantId, "chat-1");
  const firstAppointment = returnsTo(supportAppointmentHelpHref(tenantId, "reuniao-1"));
  const firstRun = returnsTo(supportCampaignHelpHref(tenantId, { campaignId: "campanha-1", runId: "envio-1" }));

  assert.deepEqual(read(null).storageScope, []);
  assert.deepEqual(read(firstChat).storageScope, ["conversation", "chat-1"]);
  assert.deepEqual(read(firstChat + "&messageId=mensagem-2").storageScope, read(firstChat).storageScope);
  assert.deepEqual(read(supportConversationHref(tenantId, "chat-2")).storageScope, ["conversation", "chat-2"]);
  assert.deepEqual(read(firstChat + "&tenantId=empresa-b").storageScope, []);
  assert.deepEqual(read(supportConversationHref("empresa-b", "chat-1")).storageScope, []);
  assert.deepEqual(read("/cliente/painel/inbox?chatId=chat-1").storageScope, read(firstChat).storageScope);
  assert.deepEqual(read(firstAppointment).storageScope, ["appointment", "reuniao-1"]);
  assert.deepEqual(read(firstAppointment + "&taskId=tarefa-1").storageScope, []);
  assert.deepEqual(read(firstRun).storageScope, ["campaign", "campanha-1", "envio-1"]);
  assert.deepEqual(read(firstRun?.replace("envio-1", "envio-2") ?? null).storageScope, ["campaign", "campanha-1", "envio-2"]);
  assert.deepEqual(read(firstRun, false).storageScope, []);
  assert.deepEqual(read(supportChannelHref(tenantId, "canal-1")).storageScope, ["channel", "canal-1"]);
  assert.deepEqual(read(returnsTo(supportChargeHelpHref(tenantId, { kind: "finance", id: "cobranca-1" }))).storageScope,
    ["finance", "cobranca-1"]);
});

test("human handoff carries the issue and the assistant's result with access and payment data hidden", () => {
  const summary = buildSupportHandoffSummary([
    { role: "user", text: "O canal não conecta. Contato nome@demo.invalid. Cartão 4111 1111 1111 1111." },
    { role: "assistant", text: "O estado registrado indica uma conexão pendente." },
  ]);
  assert.match(summary, /Meu relato: O canal não conecta/);
  assert.match(summary, /Resposta do assistente: O estado registrado/);
  assert.doesNotMatch(summary, /nome@|4111/);
  const contact = clientSupportContactLinks("Suporte Cyprian · CY-123", summary + " ✅");
  assert.equal(new URL(contact.whatsappUrl).searchParams.get("text"), summary + " ✅");
  assert.match(decodeURIComponent(contact.emailUrl), /CY-123/);
});
test("the human handoff retains the customer's report after a sequence of diagnostic replies", () => {
  const summary = buildSupportHandoffSummary([
    { role: "user", text: "O Instagram da empresa não recebe mensagens." },
    { role: "assistant", text: "Escolha o canal." },
    { role: "assistant", text: "A outra conta está conectada." },
    { role: "assistant", text: "O vínculo de recebimento está ausente na conta escolhida." },
    { role: "assistant", text: "O vínculo foi confirmado após o reparo." },
  ]);
  assert.match(summary, /Meu relato: O Instagram da empresa não recebe mensagens\./);
  assert.match(summary, /O vínculo foi confirmado após o reparo\./);
  assert.doesNotMatch(summary, /Escolha o canal/);
});
test("Google Calendar questions use the appointment from the current workspace", () => {
  assert.equal(detectSupportTopic("Minha reunião não apareceu no Google Calendar"), "agenda");
  assert.equal(detectSupportTopic("Preciso conectar o Google Calendar"), "agenda");
  assert.equal(detectSupportTopic("Não consigo responder nesta conversa do WhatsApp sobre a reunião"), "conversations");
  const help = new URL(supportAppointmentHelpHref("company-one", "meeting-one"), "https://cyprian.invalid");
  const origin = help.searchParams.get("voltar");
  assert.equal(supportAppointmentFromReturnHref(origin, "company-one"), "meeting-one");
  assert.equal(supportAppointmentFromReturnHref(origin, "company-two"), null);
  assert.equal(supportAppointmentFromReturnHref(origin + "&appointmentId=meeting-two", "company-one"), null);
  assert.equal(supportAppointmentFromReturnHref(origin + "&taskId=customer-return", "company-one"), null);
});
