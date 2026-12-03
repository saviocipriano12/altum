import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { inspectPersistedTransport, parseTransportManifest } from "../scripts/verify-whatsapp-transport.mts";
import { nextCatalogPhotoActionId } from "../lib/server/commercial-os/catalog-photo-series.ts";

Object.assign(process.env, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { whatsappDeliveryStateRef } = await import("../lib/server/whatsapp-delivery-status.ts");
const { whatsappWebhookEventRef } = await import("../lib/server/messaging/whatsapp-webhook-claim.ts");

const tenantId = `qa_transport_proof_${Date.now()}`, channelId = `${tenantId}_channel`, chatId = `${tenantId}_chat`;
const caseId = `${tenantId}_case`, actionId = `${tenantId}_image_action`, phoneNumberId = `provider_${"1".repeat(175)}`;
const productId = "gid://shopify/Product/111", variantId = "gid://shopify/ProductVariant/222", mediaId = "gid://shopify/MediaImage/333";
const kinds = ["text", "audio", "image", "document"] as const;
const now = Date.now(), occurred = new Date(now - 30_000);
const hash = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const captures = (direction: "inbound" | "outbound") => Object.fromEntries(kinds.map(kind => [kind,
  { messageId: `${tenantId}_${direction}_${kind}`, observedAt: new Date(now - 10_000).toISOString(), observationRef: `synthetic-${direction}-${kind}`, copies: 1 }]));
const manifestData = { projectId: "demo-altum-qa-lab", tenantId, channelId, chatId, deploymentId: "dpl_SyntheticEmulator",
  commit: "0".repeat(40), startedAt: new Date(now - 60_000).toISOString(), endedAt: new Date(now - 5_000).toISOString(), planRevision: 3,
  inbound: captures("inbound"), outbound: captures("outbound"), recoveredInboundKind: "audio", expectedCatalogImage: { productId, variantId, mediaId } };
const manifest = parseTransportManifest(manifestData);
const messages = adminDb.collection("messages");
const commercialCase = adminDb.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
const imageAction = commercialCase.collection("actions").doc(hash(actionId));
const legacyTextReceipt = adminDb.collection("whatsapp_webhook_events").doc(`${tenantId}_${phoneNumberId}_${tenantId}-in-text`.slice(0, 220));
const run = promisify(execFile);
const connectionId = `${tenantId}_shop`, storeId = "verified-shop.myshopify.com";
const seriesRequestId = `${tenantId}_more_photos`;
const requestSource = "message:" + seriesRequestId;
const morePhotosTaskId = "decision-" + hash(requestSource);
const taskResultSource = "task-result:" + morePhotosTaskId;
const firstSeriesActionId = "decision-" + hash(taskResultSource);
const selectionSourceId = "message:chosen_variant", planVersionId = "plan-test", activationCertificateId = "certificate-test";
const firstSeriesMediaId = "gid://shopify/MediaImage/334", nextSeriesMediaId = "gid://shopify/MediaImage/335";
const seriesRows = [[firstSeriesActionId, firstSeriesMediaId],
  [nextCatalogPhotoActionId(firstSeriesActionId, nextSeriesMediaId), nextSeriesMediaId]].map(([actionId, mediaId], index) => ({
    actionId, mediaId, url: `https://fixture.invalid/photo-${index}.jpg`,
    messageId: hash(tenantId, caseId, actionId, "outbound"),
  }));
const seriesManifest = parseTransportManifest({ ...manifest, catalogPhotoSeries: {
  connectionId, storeId,
  request: { ...manifest.inbound.text, messageId: seriesRequestId, observationRef: "fixture-request" },
  photos: seriesRows.map(({ messageId, mediaId }, index) => ({
    ...manifest.outbound.image, messageId, mediaId, observationRef: `fixture-photo-${index}`,
  })),
} });

test.before(async () => {
  const batch = adminDb.batch();
  batch.set(adminDb.collection("tenant_channels").doc(channelId), { tenantId, type: "whatsapp", provider: "evolution", status: "active",
    phoneNumberId, metadata: { gatewayEndpoint: "https://transport-proof.invalid" } });
  batch.set(adminDb.collection("chats").doc(chatId), { tenantId, channel: "whatsapp", channelId, channelPhoneNumberId: phoneNumberId });
  batch.set(commercialCase, { tenantId, caseId, primaryChatId: chatId, version: 4 });
  for (const kind of kinds) {
    const base = { tenantId, chatId, channel: "whatsapp", channelId, channelPhoneNumberId: phoneNumberId, type: kind, createdAt: occurred,
      ...(kind === "text" ? {} : { mediaUrl: "https://fixture.invalid/media" }) };
    const incomingId = `incoming-${kind}`, incomingEventKey = `${tenantId}-in-${kind}`, outgoingId = `outgoing-${kind}`;
    const inbound = manifest.inbound[kind], outbound = manifest.outbound[kind];
    batch.set(messages.doc(inbound.messageId), { ...base, sender: "client", inboundMetaMessageId: incomingId,
      inboundEventKey: incomingEventKey, source: kind === "audio" ? "whatsapp_history_recovery" : "whatsapp_gateway" });
    const receipt = kind === "text" ? legacyTextReceipt : whatsappWebhookEventRef(tenantId, phoneNumberId, incomingEventKey);
    batch.set(receipt, { tenantId, phoneNumberId, status: "processed",
      metaMessageId: incomingEventKey, messageDocId: inbound.messageId });
    const sourceId = `message:${inbound.messageId}`;
    const source = { tenantId, caseId, sourceId, kind: "customer_message", referenceId: inbound.messageId };
    batch.set(adminDb.collection("commercial_source_claims_v1").doc(hash(tenantId, sourceId)), { ...source, chatId });
    batch.set(commercialCase.collection(kind === "audio" ? "historical_events" : "events").doc(hash(sourceId)),
      { ...source, ...(kind === "audio" ? { requiresHumanReview: true } : {}) });
    batch.set(messages.doc(outbound.messageId), { ...base, sender: "agent", deliveryStatus: "delivered", metaMessageId: outgoingId,
      ...(kind === "image" ? { source: "commercial_os", commercialCaseId: caseId, commercialActionId: actionId, commercialDeliveryVerified: true,
        catalogProductId: productId, catalogVariantId: variantId, catalogMediaId: mediaId } : {}) });
    batch.set(whatsappDeliveryStateRef(tenantId, phoneNumberId, outgoingId), { recordType: "state", tenantId, phoneNumberId, chatId,
      metaMessageId: outgoingId, localMessageId: outbound.messageId, deliveryStatus: "delivered" });
    batch.set(adminDb.collection("whatsapp_delivery_events").doc(`${tenantId}_receipt_${kind}`), { recordType: "event", tenantId, phoneNumberId,
      metaMessageId: outgoingId, status: "delivered", createdAt: new Date(now - 31_000) });
  }
  batch.set(imageAction, { tenantId, caseId, actionId, kind: "send_media", status: "delivered", planRevision: 3,
    providerReference: "outgoing-image", providerChannelId: channelId, providerPhoneNumberId: phoneNumberId,
    catalogMediaProof: { source: "shopify_variant_media", productId, variantId, mediaId } });
  await batch.commit();
});

test.after(async () => { await adminDb.terminate(); });

test("a single WhatsApp request proves a complete Shopify photo sequence with delivery for each photo", async () => {
  const batch = adminDb.batch();
  const eventRef = (source: string) => commercialCase.collection("events").doc(hash(source));
  const decisionRef = (source: string) => commercialCase.collection("decisions").doc(hash(source));
  const assistantEvent = (messageId: string, version: number) => ({
    tenantId, caseId, kind: "assistant_message", sourceId: "message:" + messageId, referenceId: messageId, version,
  });
  const baselineUrl = "https://fixture.invalid/media";
  batch.set(adminDb.collection("ecommerce_connections").doc(connectionId), { tenantId, provider: "shopify", status: "active", storeId });
  batch.update(commercialCase, { version: 18 });
  batch.update(imageAction, { caseVersion: 10, "catalogMediaProof.connectionId": connectionId,
    "catalogMediaProof.selectionSourceId": selectionSourceId, "catalogMediaProof.mediaUrl": baselineUrl });
  batch.set(eventRef("message:" + manifest.outbound.image.messageId), assistantEvent(manifest.outbound.image.messageId, 11));
  const baseRequest = (await messages.doc(manifest.inbound.text.messageId).get()).data()!;
  batch.set(messages.doc(seriesRequestId), { ...baseRequest, inboundMetaMessageId: "series-request-on-whatsapp",
    inboundEventKey: "fixture-photo-request", text: "Tem mais fotos?" });
  batch.set(whatsappWebhookEventRef(tenantId, phoneNumberId, "fixture-photo-request"), {
    tenantId, phoneNumberId, status: "processed", metaMessageId: "fixture-photo-request", messageDocId: seriesRequestId,
  });
  const request = { tenantId, caseId, sourceId: requestSource, referenceId: seriesRequestId, kind: "customer_message", version: 12 };
  batch.set(adminDb.collection("commercial_source_claims_v1").doc(hash(tenantId, requestSource)), { ...request, chatId });
  batch.set(eventRef(requestSource), request);
  const baseDecision = { tenantId, caseId, planRevision: 3, planVersionId, status: "applied" };
  batch.set(decisionRef(requestSource), { ...baseDecision, sourceId: requestSource,
    resultId: morePhotosTaskId, decision: { outcome: "request_specialist", roleId: "catalog",
      taskKind: "catalog_more_variant_media", selectionSourceId } });
  const checkedAt = occurred.toISOString();
  batch.set(commercialCase.collection("tasks").doc(hash(morePhotosTaskId)), { tenantId, caseId,
    taskId: morePhotosTaskId, sourceId: requestSource, selectionSourceId, status: "completed",
    roleId: "catalog", taskKind: "catalog_more_variant_media", planRevision: 3, planVersionId, completedCaseVersion: 14,
    result: { source: "shopify_variant_media", additionalPhotos: true, variantFound: true, mediaComplete: true,
      mediaState: "images", connectionId, selectionSourceId, productId, variantId, checkedAt,
      images: [{ mediaId, url: baselineUrl }, ...seriesRows.map(({ mediaId, url }) => ({ mediaId, url }))] },
  });
  batch.set(eventRef(taskResultSource), { tenantId, caseId, sourceId: taskResultSource, referenceId: morePhotosTaskId,
    kind: "specialist_result", roleId: "catalog", version: 14 });
  batch.set(decisionRef(taskResultSource), { ...baseDecision, sourceId: taskResultSource,
    caseVersion: 14, resultId: firstSeriesActionId, decision: { outcome: "present_catalog_media",
      taskId: morePhotosTaskId, productId, variantId, mediaId: firstSeriesMediaId, remainingMediaIds: [nextSeriesMediaId] } });
  for (const [index, photo] of seriesRows.entries()) {
    const providerReference = `provider-photo-${index}`, caseVersion = 15 + 2 * index;
    batch.set(messages.doc(photo.messageId), { tenantId, chatId, sender: "agent", channel: "whatsapp", channelId,
      type: "image", createdAt: occurred, mediaUrl: photo.url, source: "commercial_os",
      channelPhoneNumberId: phoneNumberId, metaMessageId: providerReference, deliveryStatus: "delivered",
      commercialCaseId: caseId, commercialActionId: photo.actionId, commercialDeliveryVerified: true,
      catalogProductId: productId, catalogVariantId: variantId, catalogMediaId: photo.mediaId });
    batch.set(commercialCase.collection("actions").doc(hash(photo.actionId)), { tenantId, caseId,
      actionId: photo.actionId, kind: "send_media", status: "delivered", authority: "execute", planRevision: 3,
      planVersionId, activationCertificateId, caseVersion, providerReference, providerChannelId: channelId,
      providerPhoneNumberId: phoneNumberId, catalogMediaProof: { source: "shopify_variant_media",
        taskId: morePhotosTaskId, connectionId, selectionSourceId, productId, variantId,
        mediaId: photo.mediaId, mediaUrl: photo.url, checkedAt, series: index === 0
          ? { remainingMediaIds: [nextSeriesMediaId] } : { remainingMediaIds: [], afterActionId: firstSeriesActionId } } });
    batch.set(eventRef("message:" + photo.messageId), assistantEvent(photo.messageId, caseVersion + 1));
    batch.set(whatsappDeliveryStateRef(tenantId, phoneNumberId, providerReference), { tenantId, phoneNumberId, chatId,
      recordType: "state", metaMessageId: providerReference, localMessageId: photo.messageId, deliveryStatus: "delivered" });
    batch.set(adminDb.collection("whatsapp_delivery_events").doc(`${tenantId}_photo_receipt_${index}`),
      { tenantId, phoneNumberId, recordType: "event", metaMessageId: providerReference, status: "delivered", createdAt: occurred });
  }
  await batch.commit();
  const passed = await inspectPersistedTransport(adminDb, seriesManifest);
  assert.equal(passed.length, 11);
  assert.deepEqual(passed.flatMap(({ errors }) => errors), []);

  const differentStore = parseTransportManifest({ ...seriesManifest,
    catalogPhotoSeries: { ...seriesManifest.catalogPhotoSeries, storeId: "another-store.myshopify.com" } });
  assert.deepEqual((await inspectPersistedTransport(adminDb, differentStore)).find(({ messageId }) =>
    messageId === seriesRequestId)?.errors, ["catalog_series_store_mismatch"]);

  const tail = commercialCase.collection("actions").doc(hash(seriesRows[1].actionId));
  await tail.update({ "catalogMediaProof.series.afterActionId": actionId });
  try {
    assert.deepEqual((await inspectPersistedTransport(adminDb, seriesManifest)).find(({ messageId }) =>
      messageId === seriesRequestId)?.errors, ["catalog_series_chain_mismatch"]);
  } finally {
    await tail.update({ "catalogMediaProof.series.afterActionId": firstSeriesActionId });
  }

  const missingReceipt = adminDb.collection("whatsapp_delivery_events").doc(`${tenantId}_photo_receipt_1`);
  await missingReceipt.update({ status: "sent" });
  try {
    assert.deepEqual((await inspectPersistedTransport(adminDb, seriesManifest)).find(({ messageId }) =>
      messageId === seriesRows[1].messageId)?.errors, ["missing_provider_receipt_in_pilot"]);
  } finally {
    await missingReceipt.update({ status: "delivered" });
  }
});

test("matches both directions, Shopify identifiers and legacy receipts to their persisted messages", async () => {
  const result = await inspectPersistedTransport(adminDb, manifest);
  assert.equal(result.length, 8);
  assert.deepEqual(result.flatMap(row => row.errors), []);
});

test("CLI labels emulator reports and refuses live mode while the emulator is configured", async () => {
  const directory = await mkdtemp(join(tmpdir(), "altum-transport-proof-"));
  const file = join(directory, "manifest.json");
  try {
    await writeFile(file, JSON.stringify(manifest));
    const base = ["--conditions=react-server", "--import", "tsx", "scripts/verify-whatsapp-transport.mts"];
    const result = await run(process.execPath, [...base, "--emulator", file]);
    const output = JSON.parse(result.stdout);
    assert.equal(output.mode, "emulator");
    assert.equal(output.persistedEvidencePassed, true);
    assert.equal(output.catalogPhotoSeries, null);
    assert.equal(output.independentlyVerifiesDeviceOrDeployment, false);
    await assert.rejects(() => run(process.execPath, [...base, "--live-read-only", file]), /pilot_project_mode_mismatch/);
    await assert.rejects(() => run(process.execPath, [...base, "--emulator", file, "--require-catalog-series"]),
      /missing_catalog_photo_series/);
    await writeFile(file, JSON.stringify(seriesManifest));
    const photoReport = JSON.parse((await run(process.execPath, [...base, "--emulator", file, "--require-catalog-series"])).stdout);
    assert.deepEqual(photoReport.catalogPhotoSeries, { storeId, photosChecked: 2, persistedEvidencePassed: true });
  } finally {
    await unlink(file);
    await rmdir(directory);
  }
});

test("approval without a receipt, wrong catalog variant and a native outbound echo fail the independent checks", async () => {
  const state = whatsappDeliveryStateRef(tenantId, phoneNumberId, "outgoing-audio");
  const receipt = adminDb.collection("whatsapp_delivery_events").doc(`${tenantId}_receipt_audio`);
  const echo = messages.doc(manifest.outbound.document.messageId);
  await Promise.all([state.update({ deliveryStatus: "sent" }), receipt.update({ status: "sent" }),
    imageAction.update({ "catalogMediaProof.variantId": "gid://shopify/ProductVariant/999" }), echo.update({ source: "whatsapp_external" })]);
  const result = await inspectPersistedTransport(adminDb, manifest);
  const errorsFor = (kind: typeof kinds[number]) => result.find(row => row.direction === "outbound" && row.kind === kind)?.errors;
  assert.deepEqual(errorsFor("audio"), ["missing_scoped_delivery_projection", "missing_provider_receipt_in_pilot"]);
  assert.deepEqual(errorsFor("image"), ["catalog_variant_delivery_mismatch"]);
  assert.deepEqual(errorsFor("document"), ["message_originated_on_device"]);
});

test("an ambiguous provider id and a misplaced webhook acknowledgment fail inbound evidence", async () => {
  const text = messages.doc(manifest.inbound.text.messageId);
  await messages.doc(`${tenantId}_duplicate`).set((await text.get()).data()!);
  await legacyTextReceipt.update({ messageDocId: `${tenantId}_foreign` });
  const result = await inspectPersistedTransport(adminDb, manifest);
  assert.deepEqual(result.find(row => row.direction === "inbound" && row.kind === "text")?.errors,
    ["duplicate_or_ambiguous_message", "missing_scoped_webhook_record"]);
});

test("a persisted message needs one linked case event, including review for previously missed history", async () => {
  const audioKey = hash(`message:${manifest.inbound.audio.messageId}`);
  await commercialCase.collection("historical_events").doc(audioKey).update({ requiresHumanReview: false });
  await adminDb.collection("commercial_source_claims_v1").doc(hash(tenantId, `message:${manifest.inbound.document.messageId}`)).delete();
  const result = await inspectPersistedTransport(adminDb, manifest);
  const errorsFor = (kind: typeof kinds[number]) => result.find(row => row.direction === "inbound" && row.kind === kind)?.errors;
  assert.deepEqual(errorsFor("audio"), ["missing_or_ambiguous_case_event"]);
  assert.deepEqual(errorsFor("document"), ["missing_case_routing"]);
});

test("a manifest requires all formats, distinct message ids and scoped timestamps", () => {
  const { document, ...incomplete } = manifest.inbound;
  assert.throws(() => parseTransportManifest({ ...manifest, inbound: incomplete }));
  assert.throws(() => parseTransportManifest({ ...manifest, inbound: { ...manifest.inbound, text: document } }), /duplicated_manifest_message/);
  assert.throws(() => parseTransportManifest({ ...manifest, inbound: { ...manifest.inbound, text: { ...manifest.inbound.text,
    observedAt: new Date(now - 120_000).toISOString() } } }), /device_observation_outside_pilot/);
  const series = seriesManifest.catalogPhotoSeries!;
  assert.throws(() => parseTransportManifest({ ...seriesManifest, catalogPhotoSeries: { ...series,
    photos: [series.photos[0], { ...series.photos[1], mediaId: series.photos[0].mediaId }] } }), /duplicated_catalog_series_image/);
  assert.throws(() => parseTransportManifest({ ...seriesManifest, catalogPhotoSeries: { ...series,
    request: { ...series.request, observedAt: new Date(now - 6_000).toISOString() } } }), /invalid_catalog_series_order/);
});
