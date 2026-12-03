import assert from "node:assert/strict";
import { chromium } from "playwright";

const projectId = "demo-altum-qa-lab", tenantId = "qa-altum-alpha", userId = `${tenantId}-owner`;
const origin = "http://127.0.0.1:3199";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { operatingPlanRefs } = await import("../lib/server/commercial-os/operating-plan.ts");
const { commercialOsActivationRefs } = await import("../lib/server/commercial-os/activation-readiness.ts");
const { headRef } = operatingPlanRefs(adminDb, tenantId);
assert.equal((await commercialOsActivationRefs(adminDb, tenantId).headRef.get()).exists, false,
  "Use the isolated emulator with a fresh QA fixture.");
const localServices = /^http:\/\/(127\.0\.0\.1|localhost):(3199|8080|9099|9199)$/;
const browser = await chromium.launch();
try {
  const channel = adminDb.collection("tenant_channels").doc("qa-setup-channel");
  const knowledge = adminDb.collection("kb_docs").doc("qa-setup-faq");
  await knowledge.set({ tenantId, title: "Política de troca QA", type: "policy", content: "Trocas com etiqueta." });
  await channel.set({ tenantId, type: "whatsapp", status: "active", connectionStatus: "offline",
    provider: "evolution", displayName: "Avisos QR QA", channelScope: "shared", phoneNumber: "5531999990303" });
  await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.enabled": true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.route("**/*", (route) => localServices.test(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await context.addInitScript(() => {
    window.localStorage.setItem("altum_activation_center_seen_v1", "true");
    window.localStorage.setItem("altum-client-experience", "completo");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(150_000);
  const target = new URL(`/cliente/painel/ia/plano?tenantId=${tenantId}`, origin);
  await page.goto(`${origin}/cliente/login?tenantId=${tenantId}&next=${encodeURIComponent(target.pathname + target.search)}`);
  await page.locator("input[type=email]").fill("owner-alpha@qa.invalid");
  await page.locator("input[type=password]").fill("QaLabLocalOnly2026!");
  const login = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/client-portal/me" && res.ok());
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  assert.equal((await (await login).json()).portalUser?.tenantId, tenantId);
  await page.goto(target.href);

  await page.getByLabel("Quem recebe o aviso").selectOption(userId);
  await page.getByLabel("WhatsApp do vendedor").fill("+55 31 99999-0101");
  await page.getByLabel("Canal de envio por QR").selectOption(channel.id);
  await page.getByRole("button", { name: "Salvar aviso" }).click();
  await page.getByText("WhatsApp do aviso salvo.", { exact: true }).waitFor();
  await page.getByLabel("Nome do plano").fill("Atendimento da loja QA");
  await page.getByLabel("Quem recebe a primeira mensagem").selectOption("human");
  await page.getByLabel("Pessoa para receber transferências").selectOption(userId);
  await page.getByText("Conhecimento e ofertas", { exact: false }).click();
  await page.getByLabel("Política de troca QA").check();
  await page.getByRole("button", { name: "Adicionar pergunta" }).click();
  await page.getByLabel("Dado a registrar", { exact: true }).fill("Tamanho");
  await page.getByLabel("Pergunta", { exact: true }).fill("Qual tamanho você procura?");
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  await page.getByText("Pendências de ativação", { exact: true }).waitFor();
  assert.ok(await page.getByText("Nenhum canal conversacional", { exact: false }).isVisible());
  assert.equal(await page.getByRole("button", { name: "Ativar atendimento" }).count(), 0);
  assert.equal((await headRef.get()).exists, false);
  assert.equal((await adminDb.collection("tenant_settings").doc(tenantId).get()).get("ai.enabled"), true);
  await page.reload();
  assert.equal(await page.getByLabel("Nome do plano").inputValue(), "Atendimento da loja QA");
  assert.equal(await page.getByLabel("Pergunta", { exact: true }).inputValue(), "Qual tamanho você procura?");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await channel.update({ connectionStatus: "ready" });
  await page.getByRole("button", { name: "Atualizar plano" }).click();
  const activate = page.getByRole("button", { name: "Ativar atendimento" });
  await activate.waitFor();
  assert.equal(await activate.isDisabled(), true);
  await page.getByLabel("Conferi o plano e quero iniciar o atendimento com ele.").check();
  await activate.click();
  await page.getByText("Primeira ativação concluída", { exact: true }).waitFor();
  assert.equal((await headRef.get()).get("revision"), 1);
  assert.equal((await adminDb.collection("tenant_settings").doc(tenantId).get()).get("ai.enabled"), false);
  await page.reload();
  await page.getByText("Primeira ativação concluída", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("WhatsApp do vendedor").inputValue(), "5531999990101");
  await page.getByRole("button", { name: "Desativar aviso" }).click();
  await page.getByText("Aviso pelo WhatsApp desativado.", { exact: true }).waitFor();
  console.log("390 px: configuração do aviso preservada até a primeira ativação e desativada pelo painel.");
} finally {
  await browser.close();
  await adminDb.terminate();
}
