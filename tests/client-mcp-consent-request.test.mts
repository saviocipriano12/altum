import assert from "node:assert/strict";
import test from "node:test";
import { confirmedCallback, consentError, declinedCallback, readConsentRequest } from "../lib/mcp/consent-request.ts";

const parameters = () => new URLSearchParams({
  client_id: "fixture-app",
  client_name: "Fixture",
  redirect_uri: "https://app.example/callback?source=fixture",
  code_challenge: "A".repeat(43),
  state: "request-state",
  tenantId: "company-a",
  scope: "context:read inbox:write context:read offline_access",
});
const issuer = "https://cyprian.example";

test("consent displays the same scopes and refresh permission that it submits", () => {
  const request = readConsentRequest(parameters()).request;
  assert.ok(request);
  assert.deepEqual(request.scopes, ["context:read", "inbox:write"]);
  assert.equal(request.offline, true);
  const defaults = parameters();
  defaults.delete("scope");
  assert.equal(readConsentRequest(defaults).request?.offline, true);
  defaults.set("scope", "context:read unlisted:write");
  assert.equal(readConsentRequest(defaults).issue, "scope");
});

test("malformed requests fail before taking a decision about access", () => {
  for (const redirect of [
    "javascript:alert(0)", "http://app.example/callback", "https://owner@app.example/callback",
    "https://app.example/callback#fragment", "https://app.example/callback?code=preloaded",
  ]) {
    const query = parameters();
    query.set("redirect_uri", redirect);
    assert.equal(readConsentRequest(query).target, null);
  }
  const chat = parameters();
  chat.set("client_id", "https://chatgpt.com/oauth/target/client.json");
  assert.equal(readConsentRequest(chat).target, null);
  chat.set("redirect_uri", "https://chatgpt.com/connector_platform_oauth_redirect");
  assert.ok(readConsentRequest(chat).request);
  const duplicate = parameters();
  duplicate.append("tenantId", "company-b");
  assert.equal(readConsentRequest(duplicate).request, null);
  const incomplete = parameters();
  incomplete.delete("code_challenge");
  assert.equal(readConsentRequest(incomplete).issue, "invalid");
});

test("approval and refusal only return the decision to the corresponding callback", () => {
  const request = readConsentRequest(parameters()).request!;
  const denied = new URL(declinedCallback(request, issuer));
  assert.equal(denied.origin, "https://app.example");
  assert.equal(denied.searchParams.get("error"), "access_denied");
  assert.equal(denied.searchParams.get("state"), request.state);
  assert.equal(denied.searchParams.get("code"), null);
  const accepted = new URL(request.uri);
  accepted.searchParams.set("code", "fixture-code");
  accepted.searchParams.set("state", request.state);
  accepted.searchParams.set("iss", issuer);
  assert.equal(confirmedCallback(accepted.href, request), accepted.href);
  for (const wrong of [
    accepted.href.replace("app.example", "other.example"),
    accepted.href.replace("/callback", "/other"),
    accepted.href.replace("request-state", "different"),
    accepted.href + "&next=unexpected",
    accepted.href + "&code=duplicate",
  ]) assert.equal(confirmedCallback(wrong, request), null);
  assert.equal(consentError(410, "INVALID_GRANT").restart, true);
});
