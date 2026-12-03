import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { FieldValue } from "firebase-admin/firestore";

const projectId = "demo-altum-commercial-os-purchase-link";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId, GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  COMMERCIAL_OS_EXECUTION_ENABLED: "1",
});

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { getCommercialHandoffPacket, recordCommercialEvent, transferCommercialCase } =
  await import("../lib/server/commercial-os/case-store.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { runPendingCatalogTask } = await import("../lib/server/commercial-os/catalog-worker.ts");
const { getCommercialAction, claimCommercialAction, recordCommercialActionReceipt } =
  await import("../lib/server/commercial-os/action-store.ts");
const { executeCommercialTextAction, projectAcceptedCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { coordinateCommercialCase } = await import("../lib/server/commercial-os/coordinator.ts");
const { runGlobalCommercialRepairPass } = await import("../lib/server/commercial-os/repair-worker.ts");

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `purchase-link-${suffix}`;
const connectionId = `shop-${suffix}`;
const connection = adminDb.collection("ecommerce_connections").doc(connectionId);
const catalogConnection = { tenantId, provider: "shopify", status: "active",
  storeId: "fictitious-checkout.myshopify.com", authorizationVersion: "original-shop" };
const owner = { kind: "agent" as const, id: "reception" };
const salesHuman = { kind: "human" as const, id: `seller-${suffix}` };
const phone = "5531999999999";
const productId = "gid://shopify/Product/2";
const variantId = "gid://shopify/ProductVariant/20";
const createdChats: string[] = [], createdMessages: string[] = [];

async function customerMessage(caseId: string, key: string, text: string) {
  const messageId = `${key}-${caseId}`;
  createdMessages.push(messageId);
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId, sender: "client", text });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: messageId,
    kind: "customer_message", referenceId: messageId });
}

async function seedSelection(caseId: string) {
  const caseRef = adminDb.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const selectionSourceId = `variant-reply-${caseId}`;
  createdChats.push(caseId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", channelPhoneNumberId: "phone-1", contactPhone: phone });
  await customerMessage(caseId, "initial", "Quero a camisa tamanho M");
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Atendimento ativo" });
  const selected = await recordCommercialEvent({ tenantId, caseId,
    kind: "system_event", sourceId: `catalog-variant-selection:${selectionSourceId}`, referenceId: selectionSourceId });
  await caseRef.collection("catalog_variant_selections").doc(digest(selectionSourceId)).set({
    tenantId, caseId, customerSourceId: selectionSourceId, offerSourceId: "offer-1",
    productSelectionSourceId: "product-reply", actionId: "variant-action", connectionId,
    productId, variantId, variantTitle: "Tamanho M", choiceNumber: 1, caseVersion: selected.caseVersion,
    status: "variant_selected_media_unverified", createdAt: new Date(),
  });
  await caseRef.collection("catalog_selections").doc(digest("product-reply")).set({
    tenantId, caseId, customerSourceId: "product-reply", offerSourceId: "product-offer",
    actionId: "product-action", connectionId, productId, productName: "Camisa Atlético Mineiro",
    sourceCheckedAt: new Date().toISOString(), variantsComplete: true,
    variants: [{ variantId, title: "Tamanho M", options: [{ name: "Tamanho", value: "M" }] }],
    choiceNumber: 1, caseVersion: 2, status: "product_selected_variant_unconfirmed", createdAt: new Date(),
  });
  return caseRef;
}

async function setup(caseId: string, availability: "in_stock" | "out_of_stock" = "in_stock") {
  const caseRef = await seedSelection(caseId);
  await customerMessage(caseId, "purchase", "Quero comprar, pode mandar o link?");
  const requested = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("The confirmed variant determines the checkout request"));
  assert.equal(requested.decision.outcome, "request_purchase_link");
  const taskId = requested.application.resultId;
  const outcome = await runPendingCatalogTask({ tenantId, caseId, taskId }, { db: adminDb,
    lookupPurchase: async (input) => {
      assert.deepEqual(input, { tenantId, connectionId, productId });
      return { source: "shopify_live", connectionId, checkedAt: new Date().toISOString(),
        currency: "BRL", productsComplete: true, products: [{ id: productId,
          name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "", imageUrl: null,
          onlineStoreUrl: "https://loja.example.com/products/camisa", variantsComplete: true,
          variants: [{ id: variantId, title: "Tamanho M", sku: "CAM-M", price: "199.90",
            options: [{ name: "Tamanho", value: "M" }], availableForSale: availability === "in_stock",
            inventoryQuantity: availability === "in_stock" ? 2 : 0,
            sellableOnlineQuantity: availability === "in_stock" ? 2 : 0,
            inventoryPolicy: "DENY", availability }] }] };
    },
  });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.evidence.source, "shopify_purchase_link");
  if (outcome.evidence.source !== "shopify_purchase_link") {
    throw new Error("purchase_evidence_missing");
  }
  return { caseRef, taskId, evidence: outcome.evidence };
}

async function requestAlternatives(caseId: string) {
  const result = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("The exact sold-out result requires an alternative lookup"));
  assert.equal(result.decision.outcome, "request_catalog_alternatives");
  return result;
}

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
    "commercial_os_activation_heads_v1", "commercial_provider_dispatch_fences_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await Promise.all([...createdChats.map((id) => adminDb.collection("chats").doc(id).delete()),
    ...createdMessages.map((id) => adminDb.collection("messages").doc(id).delete()),
    adminDb.collection("ecommerce_connections").doc(connectionId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    adminDb.collection("tenant_users").doc(`${tenantId}_${salesHuman.id}`).delete(),
    adminDb.collection("users").doc(salesHuman.id).delete(),
    adminDb.collection("tenant_channels").doc("channel-1").delete()]);
  await adminDb.recursiveDelete(adminDb.collection("commercial_os_repairs_v1").doc(tenantId));
  await adminDb.terminate();
});

test("the exact selected variant is rechecked and dispatches with immutable purchase proof", async () => {
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Store", businessType: "retail",
    roles: [{ roleId: "reception", assignees: [owner],
      actions: { send_text: "execute", send_media: "deny" } },
    { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }],
      actions: { send_text: "deny", send_media: "deny" } },
    { roleId: "sales", assignees: [salesHuman],
      actions: { send_text: "execute", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await seedCommercialOsExecutionCertificate(tenantId);
  await connection.set(catalogConnection);
  await adminDb.collection("tenant_users").doc(`${tenantId}_${salesHuman.id}`).set({
    tenantId, userId: salesHuman.id, role: "client_agent", status: "active",
    capabilitiesConfigured: true, capabilities: ["respond_inbox"],
  });
  await adminDb.collection("users").doc(salesHuman.id).set({ name: "Vendedora LF", status: "active" });
  await adminDb.collection("tenant_channels").doc("channel-1").set({ tenantId, channelScope: "shared" });

  const caseId = `happy-${suffix}`;
  const { taskId } = await setup(caseId);
  const coordinated = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "present_purchase_link", fieldId: "", roleId: "", request: "", reason: "" },
    model: "purchase-link-test",
  }));
  const proposed = await getCommercialAction({ tenantId, caseId, actionId: coordinated.application.resultId });
  assert.equal(proposed?.purchaseLinkProof?.taskId, taskId);
  assert.equal(proposed?.purchaseLinkProof?.variantId, variantId);
  assert.equal(proposed?.catalogTextProof?.taskId, taskId);
  await connection.update({ lastSyncAt: new Date() });
  assert.equal((await claimCommercialAction({ tenantId, caseId: `happy-${suffix}`,
    actionId: coordinated.application.resultId })).status, "dispatching");
});

test("a link after a new unanswered product request asks for confirmation before any checkout lookup", async () => {
  const caseId = `switch-${suffix}`;
  const caseRef = await seedSelection(caseId);
  await customerMessage(caseId, "new-product", "Na verdade quero a camisa do Flamengo");
  await customerMessage(caseId, "ask-link", "Manda o link");
  const proposed = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("A generic request cannot choose between the old and new subjects"));
  assert.equal(proposed.decision.outcome, "clarify");
  const action = await getCommercialAction({ tenantId, caseId, actionId: proposed.application.resultId });
  assert.equal(action?.text, "Qual produto e qual versão você quer comprar?");
  assert.equal(action?.purchaseLinkProof, undefined);
  assert.equal((await caseRef.collection("tasks").get()).size, 0);
});

test("a different Shopify authorization after reservation blocks the prepared checkout link", async () => {
  const caseId = `checkout-connection-race-${suffix}`;
  await setup(caseId);
  const current = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("The checkout uses the exact Shopify result"));
  assert.equal(current.decision.outcome, "present_purchase_link");
  const target = { tenantId, caseId, actionId: current.application.resultId };
  let checks = 0, sends = 0;
  try {
    const sent = await executeCommercialTextAction(target, {
      resolveChannel: async () => {
        if (++checks === 2) await connection.update({ authorizationVersion: "new-authorization" });
        return { id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => { sends++; throw new Error("stale checkout reached the provider"); },
    });
    assert.equal(checks, 2);
    assert.equal(sends, 0);
    assert.equal(sent.status, "failed_preflight");
    assert.equal((await getCommercialAction(target))?.status, "failed");
  } finally {
    await connection.set(catalogConnection);
  }
});

test("edited price evidence after reservation blocks the prepared stock response", async () => {
  const caseId = `price-evidence-race-${suffix}`;
  const caseRef = await seedSelection(caseId);
  await customerMessage(caseId, "stock", "Vocês têm no tamanho M?");
  const requested = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("The known product determines the size lookup"));
  assert.equal(requested.decision.outcome, "request_catalog_alternatives");
  const taskId = requested.application.resultId;
  await runPendingCatalogTask({ tenantId, caseId, taskId }, {
    lookupAlternatives: async () => ({
      source: "shopify_live", connectionId, checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
      products: [{ id: productId, name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "",
        imageUrl: null, onlineStoreUrl: null, variantsComplete: true,
        variants: [{ id: variantId, title: "Tamanho M", sku: "CAM-M", price: "199.90",
          options: [{ name: "Tamanho", value: "M" }], availableForSale: true, inventoryQuantity: 2,
          sellableOnlineQuantity: 2, inventoryPolicy: "DENY", availability: "in_stock" }] }],
    }),
  });
  const current = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("The exact size and current stock determine the response"));
  assert.equal(current.decision.outcome, "present_catalog_alternatives");
  if (current.decision.outcome !== "present_catalog_alternatives") throw new Error("stock_action_missing");
  assert.match(current.decision.text, /199\.90 \(em estoque\)/);
  const target = { tenantId, caseId, actionId: current.application.resultId };
  const stored = await getCommercialAction(target);
  assert.ok(stored?.catalogTextProof);
  const actionRef = caseRef.collection("actions").doc(digest(target.actionId));
  await actionRef.update({ catalogTextProof: FieldValue.delete(), payloadHash: digest(current.decision.text) });
  await assert.rejects(() => claimCommercialAction(target), /catalog_text_proof_required/);
  await actionRef.update({ catalogTextProof: stored.catalogTextProof, payloadHash: stored.payloadHash });
  let checks = 0, sends = 0;
  const result = await executeCommercialTextAction(target, {
    resolveChannel: async () => {
      if (++checks === 2) {
        const taskRef = caseRef.collection("tasks").doc(digest(taskId));
        const options = (await taskRef.get()).get("result.alternatives") as Array<{ price: string }>;
        await taskRef.update({ "result.alternatives": options.map((option) => ({ ...option, price: "299.90" })) });
      }
      return { id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution",
        phoneNumberId: "phone-1", accessToken: "test" };
    },
    sendText: async () => { sends++; throw new Error("stale price reached the provider"); },
  });
  assert.equal(checks, 2);
  assert.equal(sends, 0);
  assert.equal(result.status, "failed_preflight");
  assert.equal((await getCommercialAction(target))?.status, "failed");
});

test("an explicit new purchase request starts a fresh catalog task without inheriting the previous selection", async () => {
  const caseId = `new-product-${suffix}`;
  const caseRef = await seedSelection(caseId);
  await customerMessage(caseId, "new-product", "Quero comprar a camisa do Flamengo no tamanho G");
  const requested = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "request_specialist", fieldId: "", roleId: "catalog",
      request: "Buscar camisa do Flamengo no tamanho G", reason: "" }, model: "catalog-test",
  }));
  const task = await caseRef.collection("tasks").doc(digest(requested.application.resultId)).get();
  assert.equal(task.get("taskKind"), "generic");
  assert.equal(task.get("selectionSourceId"), undefined);
  await customerMessage(caseId, "link-after-search", "Manda o link");
  const afterSearch = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" },
    async () => assert.fail("A new catalog task invalidates the old purchase subject"));
  assert.equal(afterSearch.decision.outcome, "clarify");
  assert.equal((await caseRef.collection("tasks").get()).size, 1);
});

test("mutating the Shopify evidence after proposal prevents dispatch", async () => {
  const caseId = `stale-${suffix}`;
  const { caseRef, taskId, evidence } = await setup(caseId);
  const coordinated = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "present_purchase_link", fieldId: "", roleId: "", request: "", reason: "" },
    model: "purchase-link-test",
  }));
  await caseRef.collection("tasks").doc(digest(taskId)).update({
    "result.purchaseUrl": "https://loja.example.com/products/outro?variant=99",
  });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId,
    actionId: coordinated.application.resultId }),
    /stale_purchase_link_proof/);
  await caseRef.collection("tasks").doc(digest(taskId)).update({ "result.purchaseUrl": evidence.purchaseUrl });
  await customerMessage(caseId, "switch-before-send", "Troquei de ideia, quero a do Flamengo");
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId,
    actionId: coordinated.application.resultId }), /stale_action_authority/);
});

test("a sold-out exact variant starts an alternative lookup before sending a reply", async () => {
  const caseId = `sold-out-${suffix}`;
  const { evidence, caseRef } = await setup(caseId, "out_of_stock");
  assert.equal(evidence.purchaseState, "unavailable");
  assert.equal(evidence.purchaseUrl, null);
  const coordinated = await requestAlternatives(caseId);
  const task = await caseRef.collection("tasks").doc(digest(coordinated.application.resultId)).get();
  assert.equal(task.get("taskKind"), "catalog_variant_alternatives");
  assert.equal(task.get("selectionSourceId"), evidence.selectionSourceId);
  assert.equal((await caseRef.collection("actions").get()).size, 0);
});

test("sold-out continuation rechecks alternatives and a numeric reply selects the exact verified variant", async () => {
  const caseId = `alternatives-${suffix}`;
  const { caseRef } = await setup(caseId, "out_of_stock");
  const request = await requestAlternatives(caseId);
  const worked = await runPendingCatalogTask({ tenantId, caseId, taskId: request.application.resultId }, {
    db: adminDb, lookupAlternatives: async (input) => {
      assert.deepEqual(input, { tenantId, connectionId, productId });
      return { source: "shopify_live", connectionId, checkedAt: new Date().toISOString(),
        currency: "BRL", productsComplete: true, products: [{ id: productId,
          name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "", imageUrl: null,
          onlineStoreUrl: "https://loja.example.com/products/camisa", variantsComplete: true,
          variants: [
            { id: variantId, title: "Tamanho M", sku: "M", price: "199.90",
              options: [{ name: "Tamanho", value: "M" }], availableForSale: false,
              inventoryQuantity: 0, sellableOnlineQuantity: 0, inventoryPolicy: "DENY",
              availability: "out_of_stock" as const },
            { id: "gid://shopify/ProductVariant/22", title: "Tamanho G", sku: "G", price: "209.90",
              options: [{ name: "Tamanho", value: "G" }], availableForSale: true,
              inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY",
              availability: "in_stock" as const },
          ] }] };
    },
  });
  assert.equal(worked.evidence.source, "shopify_variant_alternatives");
  const offered = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "present_catalog_alternatives", fieldId: "", roleId: "", request: "", reason: "" },
    model: "alternatives-present-test",
  }));
  const offeredAction = await getCommercialAction({ tenantId, caseId, actionId: offered.application.resultId });
  assert.match(offeredAction?.text || "", /Tamanho G — BRL 209\.90 \(em estoque\)/);
  await caseRef.collection("actions").doc(digest(offered.application.resultId)).update({ status: "accepted" });
  const offeredMessageId = digest(tenantId, caseId, offered.application.resultId, "outbound");
  createdMessages.push(offeredMessageId);
  await adminDb.collection("messages").doc(offeredMessageId).set({ tenantId, chatId: caseId,
    sender: "agent", aiGenerated: true, text: offeredAction?.text,
    commercialActionId: offered.application.resultId });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId,
    sourceId: `message:${offeredMessageId}`, kind: "assistant_message", referenceId: offeredMessageId });
  const choiceMessageId = `alternative-choice-${caseId}`;
  createdMessages.push(choiceMessageId);
  await adminDb.collection("messages").doc(choiceMessageId).set({ tenantId, chatId: caseId,
    sender: "client", text: "1" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: choiceMessageId,
    kind: "customer_message", referenceId: choiceMessageId });
  const continued = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async ({ context }) => {
    assert.equal(context.catalogVariantSelections.at(-1)?.variantId, "gid://shopify/ProductVariant/22");
    assert.equal(context.catalogVariantSelections.at(-1)?.variantTitle, "Tamanho G");
    return { candidate: { outcome: "wait" as const, fieldId: "", roleId: "", request: "",
      reason: "Aguardar próxima ação do catálogo" }, model: "alternatives-selected-test" };
  });
  assert.equal(continued.decision.outcome, "wait");
});

test("no verified alternative notifies the customer before a durable human handoff", async () => {
  const caseId = `no-alternative-${suffix}`;
  const { caseRef } = await setup(caseId, "out_of_stock");
  const request = await requestAlternatives(caseId);
  await runPendingCatalogTask({ tenantId, caseId, taskId: request.application.resultId }, {
    db: adminDb, lookupAlternatives: async () => ({ source: "shopify_live", connectionId,
      checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
      products: [{ id: productId, name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "",
        imageUrl: null, onlineStoreUrl: "https://loja.example.com/products/camisa", variantsComplete: true,
        variants: [{ id: variantId, title: "Tamanho M", sku: "M", price: "199.90",
          options: [{ name: "Tamanho", value: "M" }], availableForSale: false,
          inventoryQuantity: 0, sellableOnlineQuantity: 0, inventoryPolicy: "DENY",
          availability: "out_of_stock" as const }] }] }),
  });
  const notice = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "present_no_catalog_alternatives", fieldId: "", roleId: "", request: "", reason: "" },
    model: "no-alternatives-test",
  }));
  assert.equal(notice.decision.outcome, "present_no_catalog_alternatives");
  const noticeAction = await getCommercialAction({ tenantId, caseId, actionId: notice.application.resultId });
  assert.match(noticeAction?.text || "", /Vou chamar uma pessoa da equipe/);
  assert.equal(noticeAction?.catalogNoAlternativeHandoffProof?.humanId, salesHuman.id);
  assert.equal((await caseRef.get()).data()?.owner?.kind, "agent");

  const handoffProof = noticeAction?.catalogNoAlternativeHandoffProof;
  assert.ok(handoffProof);
  const alternativesTaskRef = caseRef.collection("tasks").doc(digest(handoffProof!.taskId));
  await alternativesTaskRef.update({ "result.productId": "gid://shopify/Product/999" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId,
    actionId: notice.application.resultId }), /stale_catalog_handoff_proof/);
  await alternativesTaskRef.update({ "result.productId": productId });
  await claimCommercialAction({ tenantId, caseId, actionId: notice.application.resultId });
  await recordCommercialActionReceipt({ tenantId, caseId, actionId: notice.application.resultId,
    receiptId: "provider-uncertain", status: "uncertain", provider: "test-whatsapp",
    providerReference: `uncertain-${caseId}`, channelId: "channel-1", phoneNumberId: "phone-1" });
  assert.equal((await caseRef.get()).data()?.owner?.kind, "agent");
  await adminDb.collection("tenant_users").doc(`${tenantId}_${salesHuman.id}`).update({ status: "inactive" });
  await recordCommercialActionReceipt({ tenantId, caseId, actionId: notice.application.resultId,
    receiptId: "provider-accepted", status: "accepted", provider: "test-whatsapp",
    providerReference: `wamid-${caseId}`, channelId: "channel-1", phoneNumberId: "phone-1" });
  assert.equal((await caseRef.get()).data()?.owner?.kind, "agent");
  await projectAcceptedCommercialTextAction({ tenantId, caseId, actionId: notice.application.resultId });
  assert.equal((await caseRef.get()).data()?.owner?.kind, "agent");
  await adminDb.collection("tenant_users").doc(`${tenantId}_${salesHuman.id}`).update({ status: "active" });
  const repairPass = await runGlobalCommercialRepairPass({ limit: 20 });
  if (repairPass.failed) {
    const failedRepairs = await adminDb.collection("commercial_os_repairs_v1").doc(tenantId)
      .collection("items").where("status", "==", "pending").get();
    assert.fail(`handoff repair failed: ${JSON.stringify(failedRepairs.docs.map((row) => row.data()))}`);
  }
  assert.equal(repairPass.repaired, 1);
  const ownRepairs = await adminDb.collection("commercial_os_repairs_v1").doc(tenantId).collection("items")
    .where("caseId", "==", caseId).get();
  assert.deepEqual(Object.fromEntries(ownRepairs.docs.map(row => [row.get("kind"), row.get("status")])),
    { deferred_handoff: "resolved", whatsapp_receipt: "pending" });
  const transferred = (await caseRef.get()).data();
  assert.deepEqual(transferred?.owner, salesHuman);
  assert.equal(transferred?.workflow?.state, "awaiting_human");
  const packet = await getCommercialHandoffPacket({ tenantId, caseId,
    transferId: `handoff-${notice.application.resultId}` });
  assert.equal(packet?.to.id, salesHuman.id);
  assert.equal(packet?.recentMessages.some((message) => message.text.includes("Vou chamar uma pessoa da equipe")), true);
  assert.equal(packet?.specialistChecks.at(-1)?.source, "shopify_variant_alternatives");
  assert.equal(packet?.specialistChecks.at(-1)?.status, "none");
});

test("incomplete catalog coverage admits uncertainty and hands the full context to a human", async () => {
  const caseId = `incomplete-alternatives-${suffix}`;
  const { caseRef } = await setup(caseId, "out_of_stock");
  const request = await requestAlternatives(caseId);
  const worked = await runPendingCatalogTask({ tenantId, caseId, taskId: request.application.resultId }, {
    db: adminDb, lookupAlternatives: async () => ({ source: "shopify_live", connectionId,
      checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
      products: [{ id: productId, name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "",
        imageUrl: null, onlineStoreUrl: "https://loja.example.com/products/camisa", variantsComplete: false,
        variants: [{ id: variantId, title: "Tamanho M", sku: "M", price: "199.90",
          options: [{ name: "Tamanho", value: "M" }], availableForSale: false,
          inventoryQuantity: 0, sellableOnlineQuantity: 0, inventoryPolicy: "DENY",
          availability: "out_of_stock" as const }] }] }),
  });
  assert.equal(worked.evidence.source, "shopify_variant_alternatives");
  if (worked.evidence.source !== "shopify_variant_alternatives") throw new Error("alternatives_evidence_missing");
  assert.equal(worked.evidence.alternativesState, "incomplete");
  const notice = await coordinateCommercialCase({ tenantId, caseId, roleId: "reception" }, async () => ({
    candidate: { outcome: "present_catalog_alternatives_incomplete", fieldId: "", roleId: "", request: "", reason: "" },
    model: "incomplete-alternatives-test",
  }));
  assert.equal(notice.decision.outcome, "present_catalog_alternatives_incomplete");
  const action = await getCommercialAction({ tenantId, caseId, actionId: notice.application.resultId });
  assert.equal(action?.catalogNoAlternativeHandoffProof?.alternativesState, "incomplete");
  assert.match(action?.text || "", /Não consegui confirmar com segurança/);
  await claimCommercialAction({ tenantId, caseId, actionId: notice.application.resultId });
  await recordCommercialActionReceipt({ tenantId, caseId, actionId: notice.application.resultId,
    receiptId: "provider-accepted", status: "accepted", provider: "test-whatsapp",
    providerReference: `wamid-${caseId}`, channelId: "channel-1", phoneNumberId: "phone-1" });
  await projectAcceptedCommercialTextAction({ tenantId, caseId, actionId: notice.application.resultId });
  const transferred = (await caseRef.get()).data();
  assert.deepEqual(transferred?.owner, salesHuman);
  const packet = await getCommercialHandoffPacket({ tenantId, caseId,
    transferId: `handoff-${notice.application.resultId}` });
  assert.equal(packet?.specialistChecks.at(-1)?.status, "incomplete");
  assert.equal(packet?.recentMessages.some((message) => message.text.includes("Não consegui confirmar")), true);
});
