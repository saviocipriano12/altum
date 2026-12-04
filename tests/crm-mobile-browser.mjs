import assert from "node:assert/strict";
import { chromium } from "playwright";

// Requires the local QA emulators, fixture seed and scripts/serve-inbox-qa.mjs.
const origin = "http://127.0.0.1:3199";
const crm = `${origin}/cliente/painel/crm`;
const timeout = 120_000;
const localServices = /^http:\/\/(127\.0\.0\.1|localhost):(3199|8080|9099|9199)$/;
const withConversationFields = process.argv.includes("--conversation-fields");
const backgroundCrmRequests = /^\/api\/tenant\/[^/]+\/(?:activities|automation-summary|metrics-summary|presence|readiness)$/;
let previousSize = "M";
let revisedSize = "GG";
if (withConversationFields) {
  // Run this variant with tsx. It uses the actual case writer on the isolated CRM fixture.
  Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
    GCLOUD_PROJECT: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
    COMMERCIAL_OS_EXECUTION_ENABLED: "1" });
  const [{ adminDb }, { recordRoutedCommercialEvent }, { extractCurrentIntakeMemory }, plans,
    { seedCommercialOsExecutionCertificate }, { getCaseFacts }] =
    await Promise.all([import("../app/lib/server/firebase-admin.ts"), import("../lib/server/commercial-os/case-routing.ts"),
      import("../lib/server/commercial-os/intake-memory.ts"), import("../lib/server/commercial-os/operating-plan.ts"),
      import("./helpers/commercial-os-certification.mts"), import("../lib/server/commercial-os/case-facts.ts")]);
  const tenantId = "qa-altum-alpha", caseId = `${tenantId}-chat-1`, versionId = "crm-conversation-fields";
  try {
    assert.equal((await adminDb.collection("chats").doc(caseId).get()).get("qaFixture"), "inbox-v1");
    await plans.createOperatingPlanVersion({ tenantId, versionId, name: "Plano Loja QA", businessType: "retail",
      roles: [{ roleId: "sales", assignees: [{ kind: "agent", id: "sales" }], actions: { send_text: "execute", send_media: "deny" } }],
      intakeFields: [{ fieldId: "size", label: "Tamanho da camisa", question: "Qual tamanho você procura?", required: true }] });
    const plan = await plans.getActiveOperatingPlan({ tenantId });
    if (!plan) await plans.activateOperatingPlanVersion({ tenantId, versionId, expectedRevision: 0, activationId: versionId });
    else assert.equal(plan.plan.versionId, versionId);
    await seedCommercialOsExecutionCertificate(tenantId);
    const existing = (await getCaseFacts({ tenantId, caseId })).find((fact) => fact.key === "size");
    if (existing?.mode === "human_correction") {
      assert.ok(existing.value);
      previousSize = existing.value;
      revisedSize = previousSize === "GG" ? "P" : "GG";
    } else {
      const message = adminDb.collection("messages").doc();
      await message.set({ tenantId, chatId: caseId, sender: "client", type: "text", text: "Na verdade quero tamanho M" });
      await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `message:${message.id}`,
        kind: "customer_message", referenceId: message.id });
      assert.equal((await extractCurrentIntakeMemory({ tenantId, caseId }, async () => ({ model: "qa-fixture",
        candidates: [{ fieldId: "size", quote: "M" }] }))).count, 1);
    }
  } finally { await adminDb.terminate(); }
}
const browser = await chromium.launch();

async function login(company, viewport, mobile = true) {
  const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  if (withConversationFields) await context.addInitScript(() => localStorage.setItem("altum_activation_center_seen_v1", "true"));
  await context.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (!localServices.test(origin) || withConversationFields && backgroundCrmRequests.test(pathname)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  await page.goto(`${origin}/cliente/login`, { timeout });
  await page.locator('input[type="email"]').fill(`owner-${company}@qa.invalid`);
  await page.locator('input[type="password"]').fill("QaLabLocalOnly2026!");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/cliente\/painel/, { waitUntil: "commit" });
  return page;
}

async function verifyViewport(page) {
  const { clientWidth, scrollWidth } = await page.locator("html").evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  assert.equal(clientWidth, page.viewportSize().width);
  assert.ok(scrollWidth <= clientWidth + 1, `CRM scrolls horizontally across ${scrollWidth}px on a ${clientWidth}px viewport`);
}

try {
  const alpha = await login("alpha", { width: 390, height: 844 });
  const tenant = "qa-altum-alpha";
  const lead = `${tenant}-lead-1`;
  const ownRequest = alpha.waitForRequest((request) => new URL(request.url()).pathname === `/api/tenant/${tenant}/leads` &&
    new URL(request.url()).searchParams.get("view") === "compact");
  await alpha.goto(`${crm}?tenantId=${tenant}`, { timeout });
  const { authorization } = await (await ownRequest).allHeaders();
  assert.ok(authorization);
  await alpha.getByRole("button", { name: /Contato QA alpha 1/ }).first().waitFor();
  assert.equal(await alpha.getByRole("link", { name: "Lista", exact: true }).getAttribute("aria-current"), "page");
  await alpha.getByRole("link", { name: "Funil", exact: true }).tap();
  await alpha.waitForURL((url) => url.searchParams.get("view") === "pipeline", { waitUntil: "commit" });
  await alpha.getByRole("region", { name: "Colunas do funil" }).waitFor();
  assert.equal(await alpha.getByRole("link", { name: "Funil", exact: true }).getAttribute("aria-current"), "page");
  await verifyViewport(alpha);

  await alpha.getByRole("link", { name: "Lista", exact: true }).tap();
  await alpha.waitForURL((url) => url.searchParams.get("view") === "list", { waitUntil: "commit" });
  await alpha.goBack({ waitUntil: "commit" });
  await alpha.waitForURL((url) => url.searchParams.get("view") === "pipeline", { waitUntil: "commit" });
  await alpha.goForward({ waitUntil: "commit" });
  await alpha.waitForURL((url) => url.searchParams.get("view") === "list", { waitUntil: "commit" });
  const row = alpha.getByRole("button", { name: /Contato QA alpha 1/ }).first();
  await row.waitFor();
  await verifyViewport(alpha);
  await row.tap();
  const drawer = alpha.getByRole("dialog", { name: "Contato QA alpha 1", exact: true });
  await drawer.waitFor();
  if (withConversationFields) {
    await drawer.getByRole("heading", { name: "Dados da conversa" }).waitFor();
    await drawer.getByText("Tamanho da camisa", { exact: true }).waitFor();
    await drawer.getByText(previousSize, { exact: true }).waitFor();
    await drawer.getByRole("button", { name: "Corrigir Tamanho da camisa" }).tap();
    await drawer.getByRole("textbox", { name: "Novo valor de Tamanho da camisa" }).fill(revisedSize);
    await drawer.getByRole("button", { name: "Salvar correção" }).tap();
    await drawer.getByText(revisedSize, { exact: true }).waitFor();
    await drawer.getByRole("button", { name: "Histórico de Tamanho da camisa" }).tap();
    const history = drawer.getByRole("list", { name: "Alterações de Tamanho da camisa" });
    await history.getByText(revisedSize, { exact: true }).first().waitFor();
    await history.getByText(previousSize, { exact: true }).first().waitFor();
    console.log("CRM 390 px: edição autenticada e histórico de valores confirmados.");
  }
  await alpha.waitForURL((url) => url.searchParams.get("leadId") === lead, { waitUntil: "commit", timeout: 5_000 });
  await verifyViewport(alpha);
  await drawer.getByRole("button", { name: "Fechar painel" }).tap();
  await drawer.waitFor({ state: "hidden" });
  await alpha.waitForURL((url) => !url.searchParams.has("leadId") && url.searchParams.get("view") === "list" &&
    url.searchParams.get("tenantId") === tenant, { waitUntil: "commit", timeout: 5_000 });
  await alpha.reload({ timeout });
  await row.waitFor();
  assert.equal(await drawer.isVisible(), false);

  const forbidden = await alpha.request.get(`${origin}/api/tenant/qa-altum-beta/leads?limit=10`, { headers: { authorization } });
  assert.equal(forbidden.status(), 403);
  await alpha.goto(`${origin}/cliente/painel/pipeline?tenantId=${tenant}&view=list&leadId=${lead}`, { timeout });
  await alpha.waitForURL((url) => url.pathname.endsWith("/crm") && url.searchParams.get("view") === "pipeline" &&
    url.searchParams.get("tenantId") === tenant && url.searchParams.get("leadId") === lead, { waitUntil: "commit" });
  await drawer.waitFor();
  if (withConversationFields) await drawer.getByText(revisedSize, { exact: true }).waitFor();
  await alpha.context().close();
  console.log("CRM 390 px: Funil, Lista, ficha, recarregamento, link antigo e isolamento passaram.");

  const beta = await login("beta", { width: 360, height: 640 });
  await beta.goto(crm, { timeout });
  await beta.getByRole("button", { name: /Contato QA beta 1/ }).first().waitFor();
  assert.equal(await beta.getByRole("link", { name: "Lista", exact: true }).getAttribute("aria-current"), "page");
  await beta.getByRole("link", { name: "Funil", exact: true }).tap();
  await beta.getByRole("region", { name: "Colunas do funil" }).waitFor();
  await beta.getByRole("button", { name: /Contato QA beta 1/ }).first().waitFor();
  assert.equal(await beta.getByText(/Contato QA alpha 1/).count(), 0);
  await verifyViewport(beta);
  await beta.getByRole("link", { name: "Lista", exact: true }).tap();
  await beta.waitForURL((url) => url.searchParams.get("view") === "list", { waitUntil: "commit" });
  await beta.getByRole("button", { name: /Contato QA beta 1/ }).first().tap();
  await beta.getByRole("dialog", { name: "Contato QA beta 1", exact: true }).waitFor();
  if (withConversationFields) assert.equal(await beta.getByText("Tamanho da camisa", { exact: true }).count(), 0);
  await verifyViewport(beta);
  await beta.context().close();
  console.log("CRM 360 px: Funil, Lista e ficha da segunda empresa passaram.");

  const desktop = await login("alpha", { width: 1440, height: 900 }, false);
  await desktop.goto(`${crm}?tenantId=${tenant}`, { timeout });
  await desktop.getByRole("region", { name: "Colunas do funil" }).waitFor();
  assert.equal(await desktop.getByRole("link", { name: "Funil", exact: true }).getAttribute("aria-current"), "page");
  await desktop.goto(`${crm}?tenantId=${tenant}&view=list&leadId=${lead}`, { timeout });
  await desktop.getByRole("button", { name: "Fechar ficha do cliente" }).click();
  await desktop.waitForURL((url) => !url.searchParams.has("leadId") && url.searchParams.get("view") === "list" &&
    url.searchParams.get("tenantId") === tenant, { waitUntil: "commit", timeout: 5_000 });
  await desktop.getByRole("button", { name: "Fechar ficha do cliente" }).waitFor({ state: "hidden" });
  console.log("CRM desktop: ficha por link e fechamento na Lista passaram.");
} finally {
  await browser.close();
}
