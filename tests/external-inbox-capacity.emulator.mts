import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import type { WorkStore } from "next/dist/server/app-render/work-async-storage.external.js";
import type { RequestStore } from "next/dist/server/app-render/work-unit-async-storage.external.js";

const appSecret = "synthetic-inbox-capacity";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", META_APP_SECRET: appSecret,
});
Object.assign(globalThis, { AsyncLocalStorage });

const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { POST: whatsappWebhook } = await import("../app/api/webhooks/whatsapp/route");
const { POST: metaWebhook } = await import("../app/api/webhooks/meta/route");
const { getDefaultPipelineStages } = await import("../lib/pipeline");
const { allTenantModules } = await import("../lib/tenant-entitlements");

const channels = ["whatsapp", "instagram", "messenger"] as const;
type Channel = typeof channels[number];

test("WhatsApp, Instagram and Messenger share the final seller slot while preserving every incoming message", async () => {
  const tenantId = "qa_external_capacity_" + randomUUID().replaceAll("-", "");
  const seller = tenantId + "_seller";
  const contacts = { whatsapp: "15550101234", instagram: tenantId + "_ig_contact", messenger: tenantId + "_fb_contact" };
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const reservations = settings.collection("inbound_routing_reservations");
  const byTenant = (name: string) => adminDb.collection(name).where("tenantId", "==", tenantId);
  const original = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.hostname === "127.0.0.1") return original(input, options);
    assert.equal(url.hostname, "graph.facebook.com");
    assert.equal(options?.method || "GET", "GET");
    return Response.json({ id: url.pathname.split("/").at(-1), name: "Contato de teste" });
  };

  async function deliver(channel: Channel, label: string, timestamp: number) {
    const accountId = tenantId + "_" + channel + "_account";
    const id = tenantId + "_" + channel + "_" + label;
    const body = channel === "whatsapp" ? {
      object: "whatsapp_business_account",
      entry: [{ id: tenantId, changes: [{ field: "messages", value: {
        messaging_product: "whatsapp",
        metadata: { phone_number_id: accountId },
        contacts: [{ wa_id: contacts[channel], profile: { name: "Contato de teste" } }],
        messages: [{ from: contacts[channel], id, type: "text", timestamp: String(Math.floor(timestamp / 1000)), text: { body: label } }],
      } }] }],
    } : {
      object: channel === "instagram" ? "instagram" : "page",
      entry: [{ id: accountId, messaging: [{
        sender: { id: contacts[channel] }, recipient: { id: accountId }, timestamp, message: { mid: id, text: label },
      }] }],
    };
    const raw = JSON.stringify(body);
    const signature = createHmac("sha256", appSecret).update(raw).digest("hex");
    const receiver = channel === "whatsapp" ? whatsappWebhook : metaWebhook;
    const req = new Request("http://127.0.0.1/webhook", {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + signature }, body: raw,
    });
    // The route normally registers callbacks through Next's request context.
    // Fixture scope ends before the background AI and media workers start.
    const store = { afterContext: { after() {} } } as WorkStore;
    const res = await workAsyncStorage.run(store, () =>
      workUnitAsyncStorage.run({ type: "request", phase: "action" } as RequestStore, () => receiver(req)));
    assert.equal(res.status, 200, channel + " " + await res.text());
  }

  async function deliverTogether(batch: Channel[], label: string, at: number) {
    const results = await Promise.allSettled(batch.map(channel => deliver(channel, label, at)));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  try {
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active", name: "Operação de teste" }),
      adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: getDefaultPipelineStages() }),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: allTenantModules(true) }),
      adminDb.collection("social_automations").doc(tenantId).set({ tenantId, enabled: false, dmAutoReply: false }),
      settings.set({
        tenantId,
        aiEnabled: false,
        commercialOs: { executor: "commercial_os", executionEnabled: false, activation: { status: "suspended" } },
        rules: { inbox: {
          assignmentMode: "least_loaded", autoAssignOnInbound: true, businessHoursOnly: false,
          strictChannelRouting: true, defaultTeam: "comercial",
        } },
      }),
      adminDb.collection("users").doc(seller).set({ tenantId, status: "active", name: "Vendedora de teste" }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + seller).set({
        tenantId, userId: seller, status: "active", role: "client_agent", accessProfile: "seller",
        team: "comercial", maxOpenChats: 1, allowedChannels: [...channels],
      }),
      ...channels.map(channel => adminDb.collection("tenant_channels").doc(tenantId + "_" + channel).set({
        tenantId, type: channel, provider: "meta_" + channel, status: "active", channelScope: "shared",
        distributionEnabled: true, accessToken: "synthetic-no-external-delivery",
        pageId: tenantId + "_" + channel + "_account", externalAccountId: tenantId + "_" + channel + "_account",
        phoneNumberId: tenantId + "_" + channel + "_account",
      })),
    ]);

    const now = Date.now() - 9000;
    await deliverTogether([...channels], "Primeira mensagem", now);
    const first = (await byTenant("chats").get()).docs;
    assert.equal(first.length, 3);
    const assigned = first.filter(chat => chat.get("assignedTo") === seller);
    const queued = first.filter(chat => chat.get("assignedTo") === null);
    assert.equal(assigned.length, 1);
    assert.equal(queued.length, 2);
    assert.equal((await byTenant("messages").get()).size, 3);
    assert.ok((await reservations.get()).empty);
    assert.equal((await adminDb.collection("leads").doc(assigned[0].get("leadId")).get()).get("ownerId"), seller);
    await Promise.all(queued.map(async chat => {
      assert.equal(chat.get("lastMessage"), "Primeira mensagem");
      assert.notEqual((await adminDb.collection("leads").doc(chat.get("leadId")).get()).get("ownerId"), seller);
    }));

    await deliver(assigned[0].get("channel"), "Mensagem no atendimento ativo", now + 2000);
    assert.equal((await assigned[0].ref.get()).get("assignedTo"), seller);
    await assigned[0].ref.update({ status: "resolved" });
    await deliverTogether(queued.map(chat => chat.get("channel")), "Nova mensagem na fila", now + 4000);
    const second = await Promise.all(queued.map(chat => chat.ref.get()));
    const winner = second.filter(chat => chat.get("assignedTo") === seller);
    assert.equal(winner.length, 1);
    assert.equal(second.filter(chat => chat.get("assignedTo") === null).length, 1);
    assert.ok(second.every(chat => chat.get("lastMessage") === "Nova mensagem na fila"));
    assert.equal((await adminDb.collection("leads").doc(winner[0].get("leadId")).get()).get("ownerId"), seller);

    await deliver(winner[0].get("channel"), "Nova mensagem na fila", now + 4000);
    await deliver(winner[0].get("channel"), "Mensagem antiga", now + 1000);
    const final = await winner[0].ref.get();
    assert.equal(final.get("lastMessage"), "Nova mensagem na fila");
    assert.equal(final.get("assignedTo"), seller);
    assert.equal((await byTenant("messages").get()).size, 7);
  } finally {
    globalThis.fetch = original;
    await adminDb.terminate();
  }
});
