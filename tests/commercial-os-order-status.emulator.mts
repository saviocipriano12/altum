import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { getDefaultPipelineStages } = await import("../lib/pipeline.ts");
const { processEcommerceSyncEvent } = await import("../lib/server/ecommerce.ts");
const { upsertContactProfile } = await import("../lib/server/contact-profile.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } = await import("../lib/server/commercial-os/operating-plan.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { coordinateCommercialCase, selectNextCommercialWork } = await import("../lib/server/commercial-os/coordinator.ts");
const { claimCommercialAction, getCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { runCommercialCaseCycle } = await import("../lib/server/commercial-os/case-cycle.ts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { persistWhatsappStatusEvents } = await import("../lib/server/whatsapp-delivery-status.ts");

const tenantId = `order-status-${randomUUID()}`, connectionId = `shopify-${tenantId}`;
const chatId = `chat-${tenantId}`, phone = "5531999999999";
const owner = { kind: "agent" as const, id: "reception" };
const modelMustNotRun = async (): Promise<never> => assert.fail("Verified order path should not need the model");
const target = { tenantId, caseId: chatId, roleId: "reception" };

after(async () => { await adminDb.terminate(); });

async function observeOrder(id: string, number: string, topic: string,
  financialStatus: string, updatedAt: string, cancelled = false) {
  const result = await processEcommerceSyncEvent({ tenantId, provider: "shopify", connectionId, event: {
    externalEventId: `order-observation-${id}-${updatedAt}`, topic,
    payload: { id, name: `#${number}`, created_at: "2026-11-10T14:00:00Z", updated_at: updatedAt,
      financial_status: financialStatus, currency: "BRL", total_price: "149.00",
      ...(cancelled ? { cancelled_at: updatedAt } : {}),
      customer: { id: "91844", name: "Cliente de teste", phone: `+${phone}`, email: "pedido@example.invalid" },
      line_items: [{ id: "34743", title: "Camisa de teste", quantity: 1, price: "149.00" }] },
  } });
  assert.equal("completed" in result && result.completed, true);
  return adminDb.collection("ecommerce_orders").where("tenantId", "==", tenantId)
    .where("orderNumber", "==", `#${number}`).get().then((rows) => {
      assert.equal(rows.size, 1);
      return rows.docs[0];
    });
}

async function request(text: string) {
  const sourceId = randomUUID();
  await adminDb.collection("messages").doc(sourceId).set({ tenantId, chatId, sender: "client", text });
  return recordRoutedCommercialEvent({ tenantId, chatId, sourceId, kind: "customer_message", referenceId: sourceId });
}

test("Shopify order status reaches the linked conversation, blocks a stale reply, and escalates ambiguity", async () => {
  await Promise.all([
    adminDb.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active",
      storeId: "order-status-fixture.myshopify.com" }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ecommerceAutomation: { agent: { mode: "off" } } }),
    adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: getDefaultPipelineStages() }),
  ]);
  const paid = await observeOrder("2180", "1001", "orders/paid", "paid", "2026-11-10T14:01:00Z");
  const leadId = paid.get("leadId");
  assert.ok(leadId);
  assert.equal((await adminDb.collection("leads").doc(leadId).get()).get("commercialState.lastEcommercePaymentStatus"), "paid");

  const contactId = await upsertContactProfile({ tenantId, phone, channel: "whatsapp", name: "Cliente" });
  assert.ok(contactId);
  const channelId = `channel-${tenantId}`;
  await adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "evolution",
    channelScope: "shared", phoneNumberId: "fixture-operator", status: "active" });
  const chat = adminDb.collection("chats").doc(chatId);
  await chat.set({ tenantId, leadId, contactId, channelId, channel: "whatsapp", contactPhone: phone });

  await createOperatingPlanVersion({ tenantId, versionId: "orders", name: "Loja de teste", businessType: "retail",
    roles: [{ roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }], actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "sales", assignees: [{ kind: "human", id: "seller" }], actions: { send_text: "execute", send_media: "deny" } }],
    entryAssignment: { roleId: "reception", assignee: owner },
    intakeFields: [{ fieldId: "product", label: "Produto", question: "Qual produto?", required: true }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "orders", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const first = await request("Meu pedido #1001 já foi pago?");
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "assign", expectedVersion: first.caseVersion,
    to: owner, reason: "Fixture assignment" });

  const response = await coordinateCommercialCase(target, modelMustNotRun);
  const oldAction = { ...target, actionId: response.application.resultId };
  assert.equal(response.decision.outcome, "present_order_status");
  assert.equal((await getCommercialAction(oldAction))?.orderStatusProof?.status, "payment_confirmed");
  assert.equal((await coordinateCommercialCase(target, modelMustNotRun)).application.status, "duplicate");

  const cancelled = await observeOrder("2180", "1001", "orders/cancelled", "paid", "2026-11-10T14:02:00Z", true);
  assert.equal(cancelled.get("journeyState"), "cancelled");
  await assert.rejects(() => claimCommercialAction(oldAction), /stale_order_status_reply/);

  await request("Onde está o pedido 1001?");
  const current = await coordinateCommercialCase(target, modelMustNotRun);
  const action = { ...target, actionId: current.application.resultId };
  const channel: import("../app/lib/server/whatsapp-channel.ts").WhatsAppChannelConfig = {
    id: channelId, tenantId, provider: "evolution", phoneNumberId: "fixture-operator", source: "tenant_channel",
    channelScope: "shared", accessToken: "fixture", gatewayEndpoint: "https://example.invalid", sessionId: "fixture",
  };
  let externalMessageId = "";
  const result = await runCommercialCaseCycle(target, { selectModel: modelMustNotRun,
    sendText: (target) => executeCommercialTextAction(target, {
      resolveChannel: async () => channel,
      sendText: async (_, message) => {
        assert.equal(message.to, phone);
        assert.match(message.text, /#1001.*cancelado/);
        externalMessageId = "confirmed-order-status";
        return { provider: "evolution", externalMessageId, payload: {} };
      },
    }),
  });
  assert.equal(result.status, "action_processed");
  assert.ok(externalMessageId);
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: channel.phoneNumberId,
    events: [{ messageId: externalMessageId, timestampMs: Date.now(), recipientId: phone,
      status: "delivered", errorCode: "", errorMessage: "" }] });
  assert.equal((await getCommercialAction(action))?.status, "delivered");

  const second = await observeOrder("2181", "1002", "orders/paid", "paid", "2026-11-10T14:03:00Z");
  assert.equal(second.get("leadId"), leadId);
  await request("Cadê meu pedido?");
  const ambiguous = await selectNextCommercialWork(target, modelMustNotRun);
  assert.equal(ambiguous.decision.outcome, "handoff");

  await chat.update({ contactPhone: "5531888888888" });
  await request("Qual o status do pedido #1002?");
  const mismatched = await selectNextCommercialWork(target, modelMustNotRun);
  assert.equal(mismatched.decision.outcome, "handoff");
});
