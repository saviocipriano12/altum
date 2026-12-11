import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { forwardWhatsAppWebhook } from "./whatsapp-relay.mjs";

const callback = "https://relay.example/api/whatsapp";
const env = {
  CYPRIAN_PILOT_META_VERIFY_TOKEN: "test-only-verification-token",
  CYPRIAN_PILOT_META_APP_SECRET: "test-only-app-secret",
  CYPRIAN_PILOT_PORTAL_ACCESS: "test-only-portal-secret",
};
const payload = '{\r\n"object":"whatsapp_business_account", "entry": [{"display":"Ação"}]\r\n}';
const signature = (body) => "sha256=" + createHmac("sha256", env.CYPRIAN_PILOT_META_APP_SECRET).update(body).digest("hex");

function event(body, suppliedSignature = signature(body), headers = {}) {
  return new Request(callback + "?forward=https://elsewhere.example", { method: "POST", body, headers: {
    "content-type": "application/json", "x-hub-signature-256": suppliedSignature, ...headers,
  } });
}

test("verifies the callback before a WhatsApp number has been registered in the portal", async () => {
  const incoming = new URL(callback);
  incoming.search = new URLSearchParams({ "hub.mode": "subscribe", "hub.challenge": "12345678",
    "hub.verify_token": env.CYPRIAN_PILOT_META_VERIFY_TOKEN, forward: "https://elsewhere.example" });
  const response = await forwardWhatsAppWebhook(new Request(incoming, { headers: { cookie: "foreign=1" } }), {
    env, fetchUpstream: () => { assert.fail("The verification handshake does not require a portal request"); },
  });
  assert.equal(await response.text(), "12345678");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("passes the original signed bytes while keeping caller headers and identifiers out of the response", async () => {
  const response = await forwardWhatsAppWebhook(event(payload, signature(payload), {
    "x-altum-whatsapp-channel-id": "outside-the-meta-flow", authorization: "Bearer foreign", cookie: "foreign=1",
  }), { env, fetchUpstream: async (url, options) => {
    assert.equal(url.origin + url.pathname, "https://cyprian-hml-review-savio.vercel.app/api/webhooks/whatsapp");
    assert.equal(url.search, "");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    assert.deepEqual(options.body, Buffer.from(payload));
    assert.equal(options.headers.get("x-hub-signature-256"), signature(payload));
    assert.equal(options.headers.get("x-vercel-protection-bypass"), env.CYPRIAN_PILOT_PORTAL_ACCESS);
    assert.equal(options.headers.has("x-altum-whatsapp-channel-id"), false);
    assert.equal(options.headers.has("authorization"), false);
    assert.equal(options.headers.has("cookie"), false);
    return Response.json({ tenantId: "internal-tenant", chatId: "internal-chat" }, { headers: { "set-cookie": "internal=1" } });
  } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.has("set-cookie"), false);
});

test("rejects ineligible requests without contacting the protected portal", async () => {
  const disabledFetch = () => { throw new Error("No upstream request should be made"); };
  const checks = [
    [new Request("https://relay.example/cliente/login"), 404],
    [new Request(callback, { method: "PUT" }), 405],
    [new Request(callback + "?hub.mode=subscribe&hub.verify_token=incorrect&hub.challenge=1234"), 403],
    [event(payload + " ", signature(payload)), 401],
    [event(payload, "invalid"), 401],
    [event('{"object":"whatsapp_business_account","entry":[],"channelId":"other"}'), 400],
    [event(payload, signature(payload), { "content-length": "5000000" }), 413],
    [event(payload, signature(payload), { "content-type": "text/plain" }), 415],
  ];
  for (const [request, expectedStatus] of checks) {
    const response = await forwardWhatsAppWebhook(request, { env, fetchUpstream: disabledFetch });
    assert.equal(response.status, expectedStatus);
  }
  const oversized = event("a".repeat(4 * 1024 * 1024 + 1));
  assert.equal((await forwardWhatsAppWebhook(oversized, { env, fetchUpstream: disabledFetch })).status, 413);
  assert.equal((await forwardWhatsAppWebhook(event(payload), { env: {}, fetchUpstream: disabledFetch })).status, 503);
});

test("returns failures without following redirects or disclosing the portal reply", async () => {
  for (const [result, expectedStatus] of [[Response.redirect("https://elsewhere.example"), 502],
    [new Response("Private error", { status: 503 }), 503]]) {
    const response = await forwardWhatsAppWebhook(event(payload), { env, fetchUpstream: async () => result });
    assert.equal(response.status, expectedStatus);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.has("location"), false);
  }
});
