import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

const projectId = process.env.FIREBASE_PROJECT_ID || "demo-altum-commercial-os";
assert.match(projectId, /^demo-/);
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1",
  SECRET_ENCRYPTION_KEY: "31".repeat(32), SHOPIFY_ADMIN_API_VERSION: "2026-07" });
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET: getLead } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/route.ts");
const { GET: followUps } = await import("../app/api/tenant/[tenantId]/follow-ups/route.ts");
const { GET: getPostSaleConversation } = await import("../app/api/tenant/[tenantId]/follow-ups/[taskId]/conversation/route.ts");
const { PATCH: patchTask } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/tasks/[taskId]/route.ts");
const { upsertContactProfile } = await import("../lib/server/contact-profile.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { coordinateCommercialCase } = await import("../lib/server/commercial-os/coordinator.ts");
const { claimCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { getDefaultPipelineStages } = await import("../lib/pipeline.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } = await import("../lib/server/commercial-os/operating-plan.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { storeCommerceCredentials } = await import("../lib/server/commerce/registry.ts");
const { processEcommerceSyncEvent } = await import("../lib/server/ecommerce.ts");
const { runShopifyPostSalePass } = await import("../lib/server/commercial-os/shopify-post-sale.ts");
const { readCommercialActivities } = await import("../lib/server/crm/activity-read.ts");
const { queueTenantChatText, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");

const tenantId = `post-sale-${randomUUID()}`, connectionId = `shop-${tenantId}`;
const storeId = `${tenantId}.myshopify.com`, accessToken = "fictitious-shopify-token";
const seller = "post-sale-seller", restrictedSeller = "post-sale-restricted-seller", phone = "5531999999999";
const chatId = `chat-${tenantId}`, channelId = `channel-${tenantId}`, owner = { kind: "agent" as const, id: "sales" };
const modelMustNotRun = async (): Promise<never> => assert.fail("Delivery status should rely on the provider");
const target = { tenantId, caseId: chatId, roleId: "sales" };
const startMs = Date.now(), hour = 60 * 60_000;
const orderCreatedAt = new Date(startMs - 4 * 24 * hour).toISOString();
let probes = 0;
const sentReturns: string[] = [];
let secondStatus = "IN_TRANSIT";
let fulfillmentsCount = 2;
let beforeReply: (() => Promise<unknown>) | undefined;

const originalFetch = globalThis.fetch, originalLookup = dns.lookup;
dns.lookup = (async (hostname: string, options: { all?: boolean }) => {
  if (hostname !== storeId) return Reflect.apply(originalLookup, dns, [hostname, options]);
  const address = { address: "203.0.113.37", family: 4 };
  return options?.all ? [address] : address;
}) as typeof dns.lookup;
syncBuiltinESMExports();
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return originalFetch(input, init);
  if (url.hostname === "evolution-post-sale.invalid") {
    assert.equal(url.pathname, "/message/sendText/return-qa");
    const { number, text } = JSON.parse(String(init?.body));
    assert.equal(number, phone);
    sentReturns.push(text);
    return Response.json({ key: { id: `fixture-return-${sentReturns.length}` } });
  }
  assert.equal(url.hostname, storeId, "Only the fixture store is allowed");
  assert.equal(url.pathname, "/admin/api/2026-07/graphql.json");
  assert.equal(new Headers(init?.headers).get("x-shopify-access-token"), accessToken);
  const { query, variables } = JSON.parse(String(init?.body));
  assert.match(query, /query AltumOrderDelivery/);
  assert.doesNotMatch(query, /\bmutation\b/u);
  assert.match(variables.id, /^gid:\/\/shopify\/Order\/21(?:80|81|82)$/);
  probes++;
  await beforeReply?.();
  return Response.json({ data: { order: { id: variables.id, cancelledAt: null, displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "FULFILLED", fulfillmentsCount: { count: fulfillmentsCount, precision: "EXACT" },
    fulfillments: [
      { id: "gid://shopify/Fulfillment/1", status: "SUCCESS", displayStatus: "DELIVERED",
        requiresShipping: true, deliveredAt: new Date(startMs - 2 * hour).toISOString() },
      { id: "gid://shopify/Fulfillment/2", status: "SUCCESS", displayStatus: secondStatus,
        requiresShipping: true, deliveredAt: secondStatus === "DELIVERED" ? new Date(startMs - hour).toISOString() : null },
    ] } } });
};

after(async () => {
  globalThis.fetch = originalFetch;
  dns.lookup = originalLookup;
  syncBuiltinESMExports();
  await adminDb.terminate();
});

async function observeOrder(id: string, sequence: number, financialStatus = "paid", canceled = false, price = "149.00") {
  const updatedAt = new Date(startMs - hour + sequence * 1000).toISOString();
  const result = await processEcommerceSyncEvent({ tenantId, provider: "shopify", connectionId, event: {
    externalEventId: `fixture-order-${id}-${sequence}`, topic: canceled ? "orders/cancelled" : "orders/updated",
    payload: { id, name: `#${id}`, created_at: orderCreatedAt, updated_at: updatedAt, financial_status: financialStatus,
      fulfillment_status: "fulfilled", total_price: price, currency: "BRL",
      ...(canceled ? { cancelled_at: updatedAt } : {}),
      customer: { id: "845562", phone, first_name: "Cliente", last_name: "Teste", email: "post-sale@example.invalid" },
      line_items: [{ id: "7842", title: "Produto de teste", quantity: 1, price: "149.00" }] },
  } });
  assert.equal("completed" in result && result.completed, true);
  const rows = await adminDb.collection("ecommerce_orders").where("tenantId", "==", tenantId)
    .where("externalOrderId", "==", id).limit(2).get();
  assert.equal(rows.size, 1);
  return rows.docs[0];
}

async function tasks() {
  return (await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId)
    .where("metadata.workflow", "==", "commercial_os_shopify_post_sale").get()).docs;
}

async function askAboutOrder(orderNumber = "2180") {
  const sourceId = randomUUID();
  await adminDb.collection("messages").doc(sourceId).set({ tenantId, chatId, sender: "client",
    text: `Meu pedido #${orderNumber} já foi entregue?` });
  return recordRoutedCommercialEvent({ tenantId, chatId, sourceId, kind: "customer_message", referenceId: sourceId });
}

async function crmLogin(userId = seller) {
  const email = `${userId}@qa.invalid`, password = "DemoPostSaleOnly!";
  await adminAuth.createUser({ uid: userId, email, password });
  const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  assert.equal(login.status, 200);
  return (await login.json()).idToken as string;
}

test("the same Shopify delivery reaches WhatsApp, CRM and Agenda and loses authority after a conflicting observation", async () => {
  await Promise.all([
    adminDb.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active",
      storeId, storeUrl: `https://${storeId}`, apiCredentials: storeCommerceCredentials({ accessToken }) }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ecommerceAutomation: { agent: { mode: "off" } } }),
    adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: getDefaultPipelineStages() }),
    adminDb.collection("tenant_users").doc(`${tenantId}_${seller}`).set({ tenantId, userId: seller,
      role: "client_admin", status: "active" }),
    adminDb.collection("users").doc(seller).set({ uid: seller, name: "Vendedor QA", role: "client_admin", status: "active" }),
    adminDb.collection("tenants").doc(tenantId).set({ name: "Loja QA", status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, automation: true } }),
    adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "evolution",
      channelScope: "shared", status: "active", phoneNumberId: "fixture-operator", accessToken: "fixture-evolution",
      metadata: { gatewayEndpoint: "https://evolution-post-sale.invalid", sessionId: "return-qa" } }),
    adminDb.collection("tenant_users").doc(`${tenantId}_${restrictedSeller}`).set({ tenantId, userId: restrictedSeller,
      role: "client_agent", status: "active", capabilities: ["respond_inbox"] }),
    adminDb.collection("users").doc(restrictedSeller).set({ name: "Vendedor com acesso limitado", status: "active" }),
  ]);
  await createOperatingPlanVersion({ tenantId, versionId: "post-sale", name: "Loja QA", businessType: "retail", intakeFields: [],
    entryAssignment: { roleId: "sales", assignee: owner },
    roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }], actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "handoff", assignees: [{ kind: "human", id: restrictedSeller }, { kind: "human", id: seller }], actions: { send_text: "deny", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "post-sale", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);

  const order = await observeOrder("2180", 1);
  assert.equal(order.get("commercialPostSale.status"), "waiting_delivery");
  const leadId = order.get("leadId"), token = await crmLogin();
  const contactId = await upsertContactProfile({ tenantId, phone, channel: "whatsapp", name: "Cliente QA" });
  assert.ok(contactId);
  await adminDb.collection("chats").doc(chatId).set({ tenantId, leadId, contactId, channelId, channel: "whatsapp",
    contactPhone: phone });
  const firstRequest = await askAboutOrder();
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "assign", expectedVersion: firstRequest.caseVersion,
    to: owner, reason: "Fixture assignment" });
  const pending = await coordinateCommercialCase(target, modelMustNotRun);
  assert.equal(pending.decision.outcome, "present_order_status");
  if (pending.decision.outcome !== "present_order_status") assert.fail("Purchase status was not selected");
  assert.equal(pending.decision.orderStatusProof.status, "shipped");

  async function crmOrder(orderId = order.id) {
    const response = await getLead(new Request("http://localhost/lead", { headers: { authorization: `Bearer ${token}` } }),
      { params: Promise.resolve({ tenantId, leadId }) });
    assert.equal(response.status, 200);
    return (await response.json()).orders.find((item: { id: string }) => item.id === orderId);
  }
  assert.equal((await crmOrder()).journeyState, "shipped");
  const limit = 3;
  assert.deepEqual(await runShopifyPostSalePass({ limit }), { checked: 1, scheduled: 0 });
  assert.equal(probes, 1);
  assert.equal((await tasks()).length, 0);

  secondStatus = "DELIVERED";
  fulfillmentsCount = 3;
  assert.deepEqual(await runShopifyPostSalePass({ limit, nowMs: Date.now() + 7 * hour }), { checked: 1, scheduled: 0 });
  assert.equal(probes, 2);
  assert.equal((await tasks()).length, 0);

  fulfillmentsCount = 2;
  const nowMs = Date.now() + 14 * hour;
  const concurrent = await Promise.all([runShopifyPostSalePass({ limit, nowMs }), runShopifyPostSalePass({ limit, nowMs })]);
  assert.equal(concurrent.reduce((total, value) => total + value.scheduled, 0), 1);
  assert.equal(probes, 3);
  const [task] = await tasks();
  assert.equal(task.get("ownerUserId"), seller);
  assert.equal(task.get("leadId"), order.get("leadId"));
  assert.equal(task.get("metadata.fulfillmentIds").length, 2);
  assert.equal(task.get("crmTaskIndex.state"), "pending");
  assert.equal(task.get("dueAt").toMillis(), startMs + 23 * hour);

  const agenda = () => readCommercialActivities({ tenantId, userId: seller, leadId: order.get("leadId"), source: "task",
    membership: { tenantId, userId: seller, role: "client_admin", status: "active" } as import("../lib/server/tenant.ts").TenantMembership });
  const activity = (await agenda()).items.find((item) => item.recordId === task.id);
  assert.equal(activity?.status, "pending");
  assert.equal(activity?.origin, "ai");
  const authHeaders = { authorization: `Bearer ${token}` };
  async function agendaQueue() {
    const response = await followUps(new Request("http://localhost/follow-ups", { headers: authHeaders }),
      { params: Promise.resolve({ tenantId }) });
    assert.equal(response.status, 200);
    return await response.json() as { summary: { pending: number; done: number };
      items: Array<{ id: string; status: string; version: number; expectedRevision: string; shopifyPostSale: boolean }> };
  }
  const changeTask = (status: string, expectedVersion?: number, expectedRevision?: string) =>
    patchTask(new Request("http://localhost/task", { method: "PATCH",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ status, expectedVersion, expectedRevision }) }),
    { params: Promise.resolve({ tenantId, leadId, taskId: task.id }) });
  const listed = (await agendaQueue()).items.find((item) => item.id === task.id);
  assert.ok(listed && listed.status === "pending");
  assert.equal(listed.shopifyPostSale, true);
  const openReturn = (requestedChatId?: string, session = token, companyId = tenantId) =>
    getPostSaleConversation(new Request(`http://localhost/conversation${requestedChatId ? `?chatId=${encodeURIComponent(requestedChatId)}` : ""}`,
      { headers: { authorization: `Bearer ${session}` } }),
    { params: Promise.resolve({ tenantId: companyId, taskId: task.id }) });
  const unrelatedChat = `other-${chatId}`, groupChat = `group-${chatId}`;
  const buyer = { tenantId, leadId, contactId, channelId, channel: "whatsapp", contactPhone: phone };
  await Promise.all([
    adminDb.collection("chats").doc(unrelatedChat).set({ ...buyer, contactPhone: "5531888888888" }),
    adminDb.collection("chats").doc(groupChat).set({ ...buyer, isGroup: true }),
  ]);
  const opened = await openReturn();
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await opened.json(), { chatId });
  assert.equal((await openReturn(chatId)).status, 409, "The draft is only ready when the return is due");
  assert.equal((await openReturn(undefined, await crmLogin(restrictedSeller))).status, 403);
  assert.equal((await openReturn(undefined, token, `foreign-${tenantId}`)).status, 403);

  const otherChannelId = `second-${channelId}`;
  await adminDb.collection("tenant_channels").doc(otherChannelId).set({ tenantId, type: "whatsapp", provider: "evolution",
    status: "active", channelScope: "shared", phoneNumberId: "fixture-second-operator" });
  const duplicateChat = adminDb.collection("chats").doc(`duplicate-${chatId}`);
  await duplicateChat.set({ ...buyer, channelId: otherChannelId });
  const ambiguous = await openReturn();
  assert.equal(ambiguous.status, 409);
  assert.match((await ambiguous.json()).error, /mais de uma conversa/);
  await duplicateChat.update({ archivedAt: new Date() });
  assert.deepEqual(await (await openReturn()).json(), { chatId });
  assert.equal((await changeTask("done", listed.version, listed.expectedRevision)).status, 200);
  assert.equal((await agendaQueue()).summary.done, 1);
  assert.equal((await changeTask("pending")).status, 200);
  const current = (await agendaQueue()).items.find((item) => item.id === task.id);
  assert.ok(current && current.status === "pending");
  assert.equal(current.version, listed.version + 2);
  assert.match(current.expectedRevision, /^\d+:\d{1,9}$/);

  const confirmed = await crmOrder();
  assert.equal(confirmed.journeyState, "delivered");
  assert.equal(confirmed.deliveredAt, new Date(startMs - hour).toISOString());
  assert.equal(confirmed.shopifyDeliveryConfirmation, undefined);
  assert.equal(confirmed.commercialPostSale, undefined);
  await assert.rejects(() => claimCommercialAction({ ...target, actionId: pending.application.resultId }), /stale_order_status_reply/);
  await askAboutOrder();
  const response = await coordinateCommercialCase(target, modelMustNotRun);
  let sentText = "";
  const channel: import("../app/lib/server/whatsapp-channel.ts").WhatsAppChannelConfig = {
    id: channelId, tenantId, provider: "evolution", phoneNumberId: "fixture-operator", source: "tenant_channel",
    channelScope: "shared", accessToken: "fixture", gatewayEndpoint: "https://example.invalid", sessionId: "fixture",
  };
  const sent = await executeCommercialTextAction({ ...target, actionId: response.application.resultId }, {
    resolveChannel: async () => channel,
    sendText: async (_, message) => {
      assert.equal(message.to, phone);
      sentText = message.text;
      return { provider: "evolution", externalMessageId: "fixture-delivery-status", payload: {} };
    },
  });
  assert.equal(sent.status, "accepted");
  assert.match(sentText, /remessas do pedido #2180.*entregues/);

  const revised = await observeOrder("2180", 2, "paid", false, "159.00");
  assert.equal(revised.get("commercialPostSale.status"), "waiting_delivery");
  assert.equal((await task.ref.get()).get("crmTaskIndex.state"), "suggested");
  assert.ok(!(await agendaQueue()).items.some((item) => item.id === task.id));
  assert.equal((await openReturn()).status, 409);
  const staleCompletion = await changeTask("done", current.version, current.expectedRevision);
  assert.equal(staleCompletion.status, 409);
  assert.equal((await staleCompletion.json()).code, "task_version_conflict");
  const unverifiedReopen = await changeTask("pending");
  assert.equal(unverifiedReopen.status, 409);
  assert.equal((await unverifiedReopen.json()).code, "shopify_post_sale_unavailable");
  assert.equal((await crmOrder()).journeyState, "shipped");
  assert.deepEqual(await runShopifyPostSalePass({ limit }), { checked: 1, scheduled: 0 });
  assert.equal((await crmOrder()).journeyState, "delivered");
  assert.equal((await tasks()).length, 1);
  assert.equal((await agendaQueue()).items.find((item) => item.id === task.id)?.status, "pending");
  assert.equal((await task.ref.get()).get("dueAt").toMillis(), startMs + 23 * hour);

  await task.ref.update({ source: "manual", priority: "high", dueAt: new Date(Date.now() - 1_000) });
  const count = async () => (await adminDb.collection("messages").where("tenantId", "==", tenantId).count().get()).data().count;
  const messageCount = await count();
  assert.equal((await openReturn(unrelatedChat)).status, 409);
  const prepared = await openReturn(chatId);
  assert.equal(prepared.status, 200);
  const result = await prepared.json();
  assert.equal(result.chatId, chatId);
  assert.match(result.draft, /pedido #2180/);
  assert.equal(result.proof.taskId, task.id);
  assert.equal(await count(), messageCount);
  const firstSend = { tenantId, chatId, actor: { id: seller, name: "Vendedor QA" },
    text: `Olá, cliente! ${result.draft}`, postSaleProof: result.proof, clientRequestId: "return-initial" };
  const accepted = await queueTenantChatText(firstSend);
  assert.equal((await queueTenantChatText(firstSend)).replayed, true);
  await processChatOutboundJobs({ jobId: accepted.jobId, limit: 1 });
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(accepted.jobId).get()).get("status"), "completed");
  assert.deepEqual(sentReturns, [firstSend.text]);
  const idempotencyReplay = await queueTenantChatText(firstSend);
  assert.equal(idempotencyReplay.status, "completed");
  const pendingReturn = await queueTenantChatText({ ...firstSend, clientRequestId: "return-before-recheck" });

  await adminDb.collection("tenant_channels").doc(channelId).update({ status: "inactive" });
  assert.equal((await openReturn(chatId)).status, 409);
  await adminDb.collection("tenant_channels").doc(channelId).update({ status: "active" });
  await observeOrder("2180", 3, "paid", false, "160.00");
  assert.equal((await task.ref.get()).get("status"), "draft");
  await assert.rejects(queueTenantChatText({ ...firstSend, clientRequestId: "return-after-recheck" }), {
    code: "POST_SALE_AUTHORITY_REVOKED",
  });
  await processChatOutboundJobs({ jobId: pendingReturn.jobId, limit: 1 });
  const prevented = await adminDb.collection("chat_outbound_jobs").doc(pendingReturn.jobId).get();
  assert.equal(prevented.get("status"), "dead_letter");
  assert.equal(prevented.get("errorCode"), "POST_SALE_AUTHORITY_REVOKED");
  assert.equal(prevented.get("providerAttemptStartedAt"), undefined);
  assert.equal((await adminDb.collection("messages").doc(pendingReturn.messageId).get()).get("deliveryStatus"), "failed");
  assert.deepEqual(sentReturns, [firstSend.text]);
  await observeOrder("2180", 4, "paid", true, "160.00");
  assert.equal((await crmOrder()).journeyState, "cancelled");
  assert.equal((await task.ref.get()).get("status"), "canceled");
  assert.equal((await agenda()).items.find((item) => item.recordId === task.id)?.status, "canceled");
  assert.ok(!(await agendaQueue()).items.some((item) => item.id === task.id));
  assert.equal((await openReturn(chatId)).status, 409);
  const canceledReopen = await changeTask("pending");
  assert.equal(canceledReopen.status, 409);
  assert.equal((await canceledReopen.json()).code, "shopify_post_sale_unavailable");

  await observeOrder("2181", 3);
  beforeReply = () => observeOrder("2181", 4, "refunded");
  const changedDuringRead = await runShopifyPostSalePass({ limit, nowMs: Date.now() + 2 * hour });
  assert.deepEqual(changedDuringRead, { checked: 1, scheduled: 0 });
  assert.equal((await tasks()).length, 1);
  assert.equal(probes, 5);

  await createOperatingPlanVersion({ tenantId, versionId: "self-service", name: "Loja QA", businessType: "retail",
    intakeFields: [], entryAssignment: { roleId: "sales", assignee: owner },
    roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }], actions: { send_text: "deny", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "self-service", expectedRevision: 1, activationId: "self-service" });
  await seedCommercialOsExecutionCertificate(tenantId);
  beforeReply = undefined;
  const selfService = await observeOrder("2182", 5);
  assert.deepEqual(await runShopifyPostSalePass({ limit }), { checked: 1, scheduled: 0 });
  assert.equal((await tasks()).length, 1);
  assert.equal((await crmOrder(selfService.id)).journeyState, "delivered");
  const independentRequest = await askAboutOrder("2182");
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "return-to-assistant", expectedVersion: independentRequest.caseVersion,
    to: owner, reason: "Seller returned the conversation to the assistant" });
  const independent = await coordinateCommercialCase(target, modelMustNotRun);
  assert.equal(independent.decision.outcome, "present_order_status");
  if (independent.decision.outcome !== "present_order_status") assert.fail("Expected delivery confirmation");
  assert.equal(independent.decision.orderStatusProof.status, "delivered");
  assert.equal(probes, 6);
});
