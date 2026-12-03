import assert from "node:assert/strict";
import { chromium } from "playwright";

// Run against the isolated QA server and fixture, with all browser traffic kept on loopback.
const projectId = "demo-altum-qa-lab";
const origin = "http://127.0.0.1:3199";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { certifyAndEnableCommercialOs, commercialOsActivationRefs } =
  await import("../lib/server/commercial-os/activation-readiness.ts");
const { activateOperatingPlanVersion, createOperatingPlanVersion } = await import("../lib/server/commercial-os/operating-plan.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { getCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { upsertContactProfile } = await import("../lib/server/contact-profile.ts");
const { listHistoryChatLinks } = await import("../lib/server/commercial-os/history-contact-authority.ts");
const localServices = /^http:\/\/(127\.0\.0\.1|localhost):(3199|8080|9099|9199)$/;
const tenantId = "qa-altum-alpha", betaId = "qa-altum-beta";
const browser = await chromium.launch();

async function openInbox(company: "alpha" | "beta", width: number, chatId?: string) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 640 });
  const focused = process.argv.includes("--opportunity-switch") || process.argv.includes("--history-link");
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!localServices.test(url.origin)) return route.abort();
    if (focused && /\/(automation-summary|commercial-operations|presence|chats\/events|sync-external|push\/subscription)$/.test(url.pathname)) {
      return route.fulfill({ status: 503, json: {} });
    }
    return route.continue();
  });
  await context.addInitScript(() => {
    window.localStorage.setItem("altum-client-experience", "completo");
    window.localStorage.setItem("altum_activation_center_seen_v1", "true");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  const target = new URL(`${origin}/cliente/painel/inbox?tenantId=qa-altum-${company}`);
  if (chatId) target.searchParams.set("chatId", chatId);
  await page.goto(`${origin}/cliente/login?tenantId=qa-altum-${company}&next=${encodeURIComponent(target.pathname + target.search)}`);
  await page.locator('input[type="email"]').fill(`owner-${company}@qa.invalid`);
  await page.locator('input[type="password"]').fill("QaLabLocalOnly2026!");
  const portal = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/client-portal/me" && response.ok());
  const aiPath = `/api/tenant/qa-altum-${company}/settings/ai`;
  const settings = page.waitForResponse((response) => new URL(response.url()).pathname === aiPath);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  assert.equal((await (await portal).json()).portalUser?.tenantId, `qa-altum-${company}`);
  if (!focused) await page.goto(target.href);
  const settingsResponse = await settings;
  assert.equal(settingsResponse.status(), 200);
  page.setDefaultTimeout(25_000);
  const connectionPrompt = page.getByRole("button", { name: "Fechar conexão de canais" });
  if (await connectionPrompt.isVisible()) await connectionPrompt.click();
  if (!chatId) await page.getByRole("button", { name: "Mostrar filtros" }).click();
  return { page, settingsResponse, aiPath };
}

async function verifyCommercialReturn() {
  const chatId = `${tenantId}-return-${Date.now()}`, caseInput = { tenantId, caseId: chatId };
  const leadId = `lead-${chatId}`, messageId = `message-${chatId}`, ownerId = `${tenantId}-owner`;
  await Promise.all([
    adminDb.collection("chats").doc(chatId).set({ tenantId, contactName: "Cliente QA Retomada", channel: "whatsapp",
      channelId: `${tenantId}-pause-browser`, contactPhone: "5531000000001", assignedTo: ownerId, leadId,
      status: "open", lastMessage: "Quero buscar a camisa.", lastMessageTime: new Date(), createdAt: new Date() }),
    adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, leadId, sender: "client",
      type: "text", text: "Quero buscar a camisa.", createdAt: new Date() }),
    adminDb.collection("leads").doc(leadId).set({ tenantId, ownerId, nome: "Cliente QA Retomada" }),
  ]);
  await recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${messageId}`,
    kind: "customer_message", referenceId: messageId });
  const { page } = await openInbox("alpha", 390, chatId);
  page.setDefaultTimeout(90_000);
  const path = `/api/tenant/${tenantId}/chats/${chatId}`;
  const post = (suffix: string) => page.waitForResponse((response) => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `${path}/${suffix}`, { timeout: 120_000 });
  const takeover = post("ai-state");
  await page.getByRole("button", { name: "Assumir esta conversa" }).click();
  assert.equal((await takeover).status(), 200);
  assert.deepEqual((await getCommercialCase(caseInput))?.owner, { kind: "human", id: `${tenantId}-owner` });
  await page.getByRole("button", { name: "Abrir opcoes da conversa" }).click();
  const handback = page.getByRole("button", { name: "Devolver à IA", exact: true });
  await handback.waitFor();
  const cancel = page.waitForEvent("dialog");
  const cancelClick = handback.click();
  const cancelled = await cancel;
  assert.match(cancelled.message(), /próxima mensagem do cliente/);
  await cancelled.dismiss();
  await cancelClick;
  assert.equal((await getCommercialCase(caseInput))?.owner?.kind, "human");
  const transfer = post("commercial-handoff");
  const confirm = page.waitForEvent("dialog");
  const confirmClick = handback.click();
  await (await confirm).accept();
  await confirmClick;
  const returned = await transfer;
  assert.equal(returned.status(), 200);
  assert.deepEqual((await getCommercialCase(caseInput))?.owner, { kind: "agent", id: "qa-sales" });
  await handback.waitFor({ state: "hidden" });
  assert.equal((await adminDb.collection("leads").doc(leadId).get()).get("ownerId"), ownerId);
  assert.equal((await adminDb.collection("messages").doc(messageId).get()).exists, true);
  assert.equal((await adminDb.collection("chats").doc(chatId).get()).get("assignedTo"), null);
  console.log("390 px: assumir, cancelar e devolver à IA pelo Inbox, com o cliente e o histórico preservados.");
  await page.context().close();
}

async function verifyOpportunitySwitch() {
  const chatId = `${tenantId}-opportunity-${Date.now()}`, chatRef = adminDb.collection("chats").doc(chatId);
  const firstLead = `${chatId}-shirt`, secondLead = `${chatId}-cap`, contactId = `contact-${chatId}`;
  const ownerId = `${tenantId}-owner`, message = adminDb.collection("messages").doc();
  await Promise.all([
    chatRef.set({ tenantId, contactName: "Cliente QA Oportunidades", channel: "whatsapp",
      channelId: `${tenantId}-pause-browser`, contactPhone: "5531000000001", assignedTo: ownerId, leadId: firstLead,
      status: "open", lastMessage: "Vou conferir sua compra.", lastMessageTime: new Date(), createdAt: new Date() }),
    message.set({ tenantId, chatId, sender: "agent", senderId: ownerId,
      type: "text", text: "Vou conferir sua compra.", createdAt: new Date() }),
    adminDb.collection("contacts").doc(contactId).set({ tenantId, leadIds: [firstLead, secondLead] }),
    ...[[firstLead, "Compra de camisa"], [secondLead, "Compra de boné"]].map(([id, opportunityTitle]) =>
      adminDb.collection("leads").doc(id).set({ tenantId, ownerId, nome: "Cliente QA Oportunidades", contactId,
        recordKind: "opportunity", opportunityTitle })),
  ]);
  await recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${message.id}`,
    kind: "human_message", referenceId: message.id, humanTakeover: true });
  const { page } = await openInbox("alpha", 390, chatId);
  page.setDefaultTimeout(65_000);
  await page.getByRole("button", { name: "Abrir opcoes da conversa" }).click();
  const details = page.getByRole("dialog", { name: "Cliente e atendimento" });
  const opportunityCard = details.locator("section").filter({ has: page.getByRole("heading", { name: "Oportunidade", exact: true }) });
  await details.getByText("Compra de camisa", { exact: true }).waitFor();
  const openChoices = async (label: string) => {
    const trigger = details.getByRole("button", { name: label, exact: true });
    const loaded = details.getByRole("button", { name: "Fechar", exact: true });
    const retry = details.getByText("Não foi possível consultar as oportunidades deste cliente.", { exact: true });
    await trigger.click();
    await loaded.or(retry).waitFor();
    // A cold Windows dev compilation can outlast the UI's request timeout.
    if (await retry.isVisible()) await trigger.click();
    await loaded.waitFor();
  };
  for (const [target, title] of [[secondLead, "Compra de boné"], [firstLead, "Compra de camisa"]]) {
    const endpoint = `/api/tenant/${tenantId}/chats/${chatId}/commercial-opportunity`;
    await openChoices("Trocar oportunidade");
    const select = details.getByRole("combobox").filter({ has: page.getByRole("option", { name: title, exact: true }) });
    await select.selectOption(target);
    const [switched] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "POST" &&
        new URL(response.url()).pathname === endpoint),
      details.getByRole("button", { name: "Vincular oportunidade", exact: true }).click(),
    ]);
    assert.equal(switched.status(), 200);
    await details.getByText(title, { exact: true }).waitFor();
    assert.equal((await chatRef.get()).get("leadId"), target);
    assert.equal((await chatRef.get()).get("assignedTo"), ownerId);
  }
  const endpoint = `/api/tenant/${tenantId}/chats/${chatId}/commercial-opportunity`;
  const written = () => page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint);
  await openChoices("Trocar oportunidade");
  page.once("dialog", dialog => void dialog.accept());
  const [detached] = await Promise.all([written(), details.getByRole("button", { name: "Manter conversa sem oportunidade" }).click()]);
  assert.equal(detached.status(), 200);
  await details.getByText("Conversa sem oportunidade", { exact: true }).waitFor();
  assert.equal((await chatRef.get()).get("leadId"), null);
  await openChoices("Vincular uma oportunidade");
  await details.getByLabel("Nova oportunidade").fill("Pedido novo no Inbox");
  const [created] = await Promise.all([written(), details.getByRole("button", { name: "Criar oportunidade", exact: true }).click()]);
  assert.equal(created.status(), 200);
  const select = details.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Pedido novo no Inbox", exact: true }) });
  await select.selectOption({ label: "Pedido novo no Inbox" });
  const newLeadId = await select.inputValue();
  const [relinked] = await Promise.all([written(), details.getByRole("button", { name: "Vincular oportunidade", exact: true }).click()]);
  assert.equal(relinked.status(), 200);
  await opportunityCard.getByText("Pedido novo no Inbox", { exact: true }).waitFor();
  assert.equal((await chatRef.get()).get("leadId"), newLeadId);
  assert.equal((await chatRef.get()).get("assignedTo"), ownerId);
  console.log("390 px: troca, desvinculação e criação de uma nova oportunidade confirmadas no Inbox.");
  await page.context().close();
}

async function verifyHistoryLink() {
  const suffix = String(Date.now()), wa = `qa-wa-${suffix}`, ig = `qa-ig-${suffix}`;
  const ownerId = `${tenantId}-owner`, phone = "5531000000008", externalId = `qa-${suffix}`;
  const [waContact, igContact] = await Promise.all([
    upsertContactProfile({ tenantId, phone, channel: "whatsapp" }),
    upsertContactProfile({ tenantId, externalProfileId: externalId, channel: "instagram" }),
  ]);
  const waChannel = `${tenantId}-history-wa`, igChannel = `${tenantId}-history-ig`;
  await Promise.all([
    adminDb.collection("tenant_channels").doc(waChannel).set({ tenantId, type: "whatsapp", provider: "evolution", status: "active" }),
    adminDb.collection("tenant_channels").doc(igChannel).set({ tenantId, type: "instagram", provider: "instagram", status: "active" }),
    adminDb.collection("chats").doc(wa).set({ tenantId, contactName: "Cliente QA Histórico", contactId: waContact, channel: "whatsapp",
      channelId: waChannel, contactPhone: phone, assignedTo: ownerId, status: "open", lastMessageTime: new Date() }),
    adminDb.collection("chats").doc(ig).set({ tenantId, contactName: "Cliente QA Instagram", contactId: igContact, channel: "instagram",
      channelId: igChannel, contactExternalId: externalId, assignedTo: ownerId, status: "open", lastMessageTime: new Date() }),
  ]);
  const { page } = await openInbox("alpha", 390, wa);
  page.setDefaultTimeout(90_000);
  await page.getByRole("button", { name: "Abrir opcoes da conversa" }).click();
  const details = page.getByRole("dialog", { name: "Cliente e atendimento" });
  await details.getByText("Vincular histórico entre conversas", { exact: true }).click();
  await details.getByLabel("Link da outra conversa").fill(`${origin}/cliente/painel/inbox?chatId=${ig}`);
  await details.getByLabel("Como a identidade foi confirmada").fill("Cliente confirmou as duas conversas no teste.");
  const save = details.getByRole("button", { name: "Confirmar vínculo", exact: true });
  assert.equal(await save.isEnabled(), false);
  await details.getByRole("checkbox", { name: "As duas conversas são da mesma pessoa." }).check();
  const result = () => page.waitForResponse((response) => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/tenant/${tenantId}/chats/${wa}/history-link`);
  const saved = result();
  await save.click();
  assert.equal((await saved).status(), 200);
  await details.getByText("Histórico vinculado para esta pessoa.", { exact: true }).waitFor();
  assert.deepEqual((await listHistoryChatLinks(tenantId, wa)).ids, [ig]);
  const revoked = result();
  await details.getByRole("button", { name: "Revogar vínculo", exact: true }).click();
  assert.equal((await revoked).status(), 200);
  await details.getByText("Compartilhamento do histórico revogado.", { exact: true }).waitFor();
  assert.deepEqual((await listHistoryChatLinks(tenantId, ig)).ids, []);
  await page.context().close();
  console.log("390 px: autorização explícita e revogação confirmadas na interface de Conversas.");
}

try {
  const owner = { kind: "agent" as const, id: "qa-sales" };
  await Promise.all([tenantId, betaId].map((id) => adminDb.collection("tenant_channels").doc(`${id}-pause-browser`).set({
    tenantId: id, type: "whatsapp", status: "active", connectionStatus: "ready", displayName: "Canal de teste",
    provider: "evolution", accessToken: "qa-fixture", metadata: { gatewayEndpoint: origin },
  })));
  await createOperatingPlanVersion({ tenantId, versionId: "pause-browser-v1", name: "Atendimento QA", businessType: "retail",
    entryAssignment: { roleId: "sales", assignee: owner }, roles: [{ roleId: "sales", assignees: [owner],
      actions: { send_text: "execute", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "pause-browser-v1", expectedRevision: 0, activationId: "pause-browser-plan" });
  const headRef = commercialOsActivationRefs(adminDb, tenantId).headRef;
  const existing = (await headRef.get()).data();
  if (existing?.status !== "active") {
    const result = await certifyAndEnableCommercialOs({ tenantId, activationId: `pause-browser-certificate-${Date.now()}`,
      expectedPlanRevision: 1, expectedSuspensionId: existing?.suspensionId, requestedBy: `${tenantId}-owner` },
    { runtime: { executionGate: true, modelAvailable: true } });
    assert.equal(result.status, "activated");
  }
  if (process.argv.includes("--history-link")) {
    await verifyHistoryLink();
  } else if (process.argv.includes("--opportunity-switch")) {
    await verifyOpportunitySwitch();
  } else if (process.argv.includes("--commercial-return")) {
    await verifyCommercialReturn();
  } else {
    await verifySuspension(headRef);
  }
} finally {
  await browser.close();
  await adminDb.terminate();
}

async function verifySuspension(headRef: ReturnType<typeof commercialOsActivationRefs>["headRef"]) {
  const recordsBefore = (await headRef.collection("suspensions").get()).size;

  const alpha = await openInbox("alpha", 390);
  const active = (await alpha.settingsResponse.json()).commercialExecution;
  assert.equal(active.status, "active");
  const auth = await alpha.settingsResponse.request().headerValue("authorization");
  assert.ok(auth);
  const obsoleteControl = await fetch(`${origin}${alpha.aiPath}`, {
    method: "POST", headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify({ responsePaused: false }), signal: AbortSignal.timeout(120_000),
  });
  assert.equal(obsoleteControl.status, 409);
  assert.equal((await obsoleteControl.json()).code, "commercial_os_manages_ai");
  console.log("Alpha: configuração carregada e alteração pelo controle anterior recusada.");

  const pause = alpha.page.getByRole("button", { name: "Pausar IA em todas as conversas" });
  const modal = alpha.page.getByRole("dialog", { name: "Pausar respostas da IA" });
  await pause.waitFor({ timeout: 15_000 }).catch(async () => {
    const details = await alpha.page.evaluate(() => ({
      experience: document.querySelector(".client-portal")?.getAttribute("data-client-experience"),
      filters: document.querySelector('button[aria-label="Ocultar filtros"], button[aria-label="Mostrar filtros"]')?.getAttribute("aria-expanded"),
      openDialogs: [...document.querySelectorAll("dialog[open]")].map((dialog) => dialog.getAttribute("aria-labelledby")),
      controlExists: Boolean(document.querySelector('button[aria-label="Pausar IA em todas as conversas"]')),
    }));
    throw new Error(`Controle de pausa indisponível: ${JSON.stringify(details)}`);
  });
  await pause.click({ timeout: 15_000 });
  await modal.waitFor();
  console.log("Alpha: modal de pausa aberto no celular.");
  await modal.getByRole("button", { name: "Cancelar" }).click();
  await modal.waitFor({ state: "hidden" });
  assert.equal((await commercialOsActivationRefs(adminDb, tenantId).headRef.get()).get("status"), "active");
  await pause.click();
  const rect = await modal.boundingBox();
  assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 390);
  await modal.getByLabel("Motivo da pausa").fill("Equipe vai atender durante a revisão");
  const response = alpha.page.waitForResponse((response) => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/tenant/${tenantId}/commercial-operations/suspension`,
  { timeout: 120_000 });
  await modal.getByRole("button", { name: "Confirmar pausa" }).click();
  const saved = await response;
  assert.equal(saved.status(), 200);
  assert.equal(saved.request().postDataJSON().expectedCertificateId, active.certificateId);
  await alpha.page.getByText("IA pausada", { exact: true }).waitFor();
  assert.equal((await headRef.get()).get("status"), "suspended");
  const records = await headRef.collection("suspensions").get();
  assert.equal(records.size, recordsBefore + 1);
  const record = records.docs.find((doc) => doc.get("suspensionId") === saved.request().postDataJSON().suspensionId);
  assert.equal(record?.get("requestedBy"), `${tenantId}-owner`);
  assert.equal(record?.get("reason"), "Equipe vai atender durante a revisão");
  assert.equal((await adminDb.collection("tenant_settings").doc(tenantId).get()).get("commercialOs.executionEnabled"), false);
  const resume = alpha.page.getByRole("button", { name: "Reativar IA", exact: true });
  await resume.click();
  const resumeDialog = alpha.page.getByRole("dialog", { name: "Reativar respostas da IA" });
  await resumeDialog.getByText("As conversas que a equipe assumiu continuam com ela.", { exact: false }).waitFor();
  const resumption = alpha.page.waitForResponse((response) => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/tenant/${tenantId}/commercial-operations/resumption`, { timeout: 120_000 });
  await resumeDialog.getByRole("button", { name: "Verificar e reativar" }).click();
  const blocked = await resumption;
  assert.equal(blocked.status(), 422);
  assert.equal(blocked.request().postDataJSON().expectedSuspensionId, record?.get("suspensionId"));
  assert.equal(blocked.request().postDataJSON().expectedPlanRevision, 1);
  await resumeDialog.getByRole("alert").getByText("A Altum precisa configurar o serviço de IA neste ambiente.").waitFor();
  await resumeDialog.getByRole("button", { name: "Cancelar" }).click();
  assert.equal((await headRef.get()).get("status"), "suspended");
  await alpha.page.reload();
  await alpha.page.getByText("IA pausada", { exact: true }).waitFor();
  assert.equal(await alpha.page.getByRole("button", { name: /Retomar IA/ }).count(), 0);
  await alpha.page.context().close();
  console.log("390 px: pausa auditada, retomada impedida com motivo visível e estado preservado após recarregar.");

  const beta = await openInbox("beta", 1280);
  assert.equal((await beta.settingsResponse.json()).commercialExecution, null);
  await beta.page.getByRole("button", { name: "Retomar IA em todas as conversas" }).waitFor();
  assert.equal((await commercialOsActivationRefs(adminDb, betaId).headRef.get()).exists, false);
  console.log("1280 px: empresa anterior continua com o controle que já usava.");
  await beta.page.context().close();
}
