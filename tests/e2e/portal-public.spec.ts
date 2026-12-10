import { test, expect } from "@playwright/test";

test("client login loads and exposes authentication controls", async ({ page }) => {
  const response = await page.goto("/cliente/login", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBeLessThan(500);
  await expect(page.locator('input[type="email"]')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();
});

test("password recovery waits for the form to become interactive", async ({ browser, page, baseURL }) => {
  const next = "/cliente/painel/conta?tenantId=qa-lab&secao=acesso";
  const path = "/cliente/esqueci-senha?" + new URLSearchParams({ tenantId: "qa-lab", next });
  const cold = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const html = await cold.newPage();
    await html.goto(path, { waitUntil: "domcontentloaded" });
    await expect(html.getByLabel("E-mail da sua conta")).toBeDisabled();
    await expect(html.locator('button[type="submit"]')).toBeDisabled();
  } finally {
    await cold.close();
  }

  let deliveryUnavailable = true;
  await page.route("**/api/auth/email/password-reset", async route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ email: "teste@example.invalid", tenantId: "qa-lab", next });
    await route.fulfill(deliveryUnavailable ? { status: 503, json: { code: "auth_email_unavailable" } }
      : { status: 202, json: { ok: true } });
  });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const email = page.getByLabel("E-mail da sua conta");
  await email.fill("teste@example.invalid");
  await page.getByRole("button", { name: "Enviar link de redefinição" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("O envio de e-mails está indisponível");
  await expect(email).toHaveValue("teste@example.invalid");

  deliveryUnavailable = false;
  await page.getByRole("button", { name: "Enviar link de redefinição" }).click();
  await expect(page.getByRole("heading", { name: "Confira seu e-mail" })).toBeVisible();
});

test("anonymous portal navigation cannot reveal commercial data", async ({ page }) => {
  await page.goto("/cliente/painel/crm", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const visible = (await page.locator("body").innerText()).toLowerCase();
  expect(visible).not.toContain("marina@clinicaauroraprime.com.br");
  await expect(page.locator("body")).not.toBeEmpty();
});

test("login help opens a focused dialog and preserves the form", async ({ page }) => {
  await page.goto("/cliente/login");
  const email = page.getByLabel("E-mail", { exact: true });
  await email.fill("teste@example.invalid");

  const help = page.getByRole("button", { name: "Ajuda", exact: true });
  await help.click();
  const dialog = page.getByRole("dialog", { name: "Ajuda da Cyprian" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("link", { name: /WhatsApp/ })).toHaveAttribute("href", /Cyprian/);
  await expect(dialog.getByRole("link", { name: /e-mail/ })).toHaveAttribute("href", /^mailto:/);
  await expect(dialog.getByRole("button", { name: "Fechar ajuda" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(help).toBeFocused();
  await expect(email).toHaveValue("teste@example.invalid");
});

test("the old pipeline reaches the CRM before the login guard", async ({ page, request }) => {
  const legacy = "/cliente/painel/pipeline?view=list&tenantId=qa-lab&leadId=qa-lead&tag=a&tag=b";
  const crm = "/cliente/painel/crm?tenantId=qa-lab&leadId=qa-lead&tag=a&tag=b&view=pipeline";
  const response = await request.get(legacy, { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toBe(crm);

  await page.goto(legacy);
  await page.waitForURL((url) => url.pathname === "/cliente/login");
  expect(new URL(page.url()).searchParams.get("next")).toBe(crm);
});
