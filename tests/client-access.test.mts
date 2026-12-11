import assert from "node:assert/strict";
import test from "node:test";
import {
  clientAccessTarget, clientLoginHref, clientVerificationHref, readClientEmailContinuation,
} from "../lib/client-access.ts";
import { clientReadinessHref, clientReadinessTaskHref } from "../lib/client-readiness-navigation.ts";

const origin = "https://preview.invalid";

test("implantation tasks return to the same criterion in the active company", () => {
  const route = clientReadinessTaskHref("/cliente/painel/configuracoes/canais?tenantId=another&filter=active#whatsapp", "company-a", "channel_connected");
  assert.ok(route);
  const task = new URL(route, origin);
  assert.equal(task.searchParams.get("tenantId"), "company-a");
  assert.equal(task.searchParams.get("from"), "implantacao");
  assert.equal(task.searchParams.get("filter"), "active");
  assert.equal(task.hash, "#whatsapp");
  assert.equal(clientReadinessHref("company-a", task.searchParams.get("readinessItem")),
    "/cliente/painel/go-live?tenantId=company-a&item=channel_connected#implantacao-channel_connected");
  assert.equal(clientReadinessHref("company-a", "invalid#item"), "/cliente/painel/go-live?tenantId=company-a");
  assert.equal(clientReadinessTaskHref("/cliente/painel/../../admin", "company-a", "channel_connected"), null);
  assert.equal(clientReadinessTaskHref("https://external.invalid/cliente/painel/configuracoes/canais", "company-a", "channel_connected"), null);
});

test("the journey preserves the selected company, conversation, and message", () => {
  const link = "/cliente/painel/inbox?chatId=conversation-1&messageId=message-7#thread";
  const expected = "/cliente/painel/inbox?chatId=conversation-1&messageId=message-7&tenantId=company-a#thread";
  const verification = clientVerificationHref(link, "company-a");
  const continuation = readClientEmailContinuation(origin + verification);
  assert.deepEqual(continuation, { next: expected, tenantId: "company-a" });
  const login = new URL(clientLoginHref(continuation.next, continuation.tenantId), origin);
  assert.equal(login.searchParams.get("next"), expected);
  assert.equal(login.searchParams.get("tenantId"), "company-a");
});

test("session expiry preserves the authorised destination and puts recovery information only on login", () => {
  const link = "/cliente/painel/inbox?chatId=conversation-1&resumeQueue=1#thread";
  const login = new URL(clientLoginHref(link, "company-a", "session-expired"), origin);
  assert.equal(login.searchParams.get("reason"), "session-expired");
  assert.equal(login.searchParams.get("next"), "/cliente/painel/inbox?chatId=conversation-1&resumeQueue=1&tenantId=company-a#thread");
  assert.equal(new URL(clientLoginHref("https://external.invalid", "company-a", "session-expired"), origin).searchParams.get("next"), null);
  assert.equal(new URL(clientLoginHref(link, "company-a"), origin).searchParams.get("reason"), null);
});

test("the emailed continuation keeps the chosen company through setting a password", () => {
  const invitation = clientLoginHref("/cliente/painel", "company-b");
  assert.deepEqual(readClientEmailContinuation(origin + invitation), {
    next: "/cliente/painel?tenantId=company-b", tenantId: "company-b",
  });
  const olderLink = "/cliente/painel/conta?secao=acesso&tenantId=company-a";
  assert.deepEqual(readClientEmailContinuation(origin + olderLink), { next: olderLink, tenantId: "company-a" });
  assert.equal(clientAccessTarget("/cliente/empresas?acesso=indisponivel"), "/cliente/empresas?acesso=indisponivel");
  assert.equal(clientAccessTarget("/cliente/assinatura?tenantId=company-a"), "/cliente/assinatura?tenantId=company-a");
});

test("an access target is limited to operational destinations of the customer area", () => {
  for (const path of ["https://external.invalid/cliente/painel", "//external.invalid/cliente/painel",
    "/cliente/login?next=/cliente/painel", "/cliente/painel/../../admin", "/cliente/acao-email", "/"]) {
    assert.equal(clientAccessTarget(path), null);
  }
  assert.equal(clientLoginHref(null), "/cliente/login");
  assert.equal(readClientEmailContinuation(origin + "/cliente/verificar-email?next=https%3A%2F%2Fexternal.invalid").next, null);
});

test("application consent preserves its request and company through login and verification", () => {
  const link = "/cliente/mcp/autorizar?client_id=app&state=consent-qa&redirect_uri=https%3A%2F%2Fapp.example%2Fcallback";
  const scoped = link + "&tenantId=company-a";
  assert.equal(new URL(clientLoginHref(link, "company-a"), origin).searchParams.get("next"), scoped);
  assert.deepEqual(readClientEmailContinuation(origin + clientVerificationHref(link, "company-a")), {
    next: scoped, tenantId: "company-a",
  });
  assert.equal(clientAccessTarget("/cliente/mcp/autorizar/other"), null);
  assert.equal(clientAccessTarget("//app.example/cliente/mcp/autorizar"), null);
});
