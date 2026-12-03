import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import { inspectVercelPilotDeployment, type VercelPilotConfig } from "./verify-vercel-pilot-deployment.mts";

const kinds = ["text", "audio", "image", "document"] as const;
const id = z.string().trim().min(1).max(240).regex(/^[^/\s]+$/);
const catalogId = z.string().trim().min(1).max(240).regex(/^\S+$/);
const timestamp = z.iso.datetime({ offset: true });
const capture = z.strictObject({ messageId: id, observedAt: timestamp, observationRef: z.string().trim().min(1).max(300), copies: z.literal(1) });
const captures = z.strictObject({ text: capture, audio: capture, image: capture, document: capture });
const catalogPhotoSeries = z.strictObject({
  connectionId: id,
  storeId: z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/),
  request: capture,
  photos: z.array(capture.extend({ mediaId: catalogId })).min(2).max(10),
});

const manifestSchema = z.strictObject({
  projectId: id, tenantId: id, channelId: id, chatId: id,
  deploymentId: z.string().regex(/^dpl_[a-zA-Z0-9]+$/), commit: z.string().regex(/^[a-f0-9]{40}$/),
  startedAt: timestamp, endedAt: timestamp, planRevision: z.number().int().positive(),
  inbound: captures, outbound: captures,
  recoveredInboundKind: z.enum(kinds),
  expectedCatalogImage: z.strictObject({ productId: catalogId, variantId: catalogId, mediaId: catalogId }),
  catalogPhotoSeries: catalogPhotoSeries.optional(),
});

type Manifest = z.infer<typeof manifestSchema>;

export function parseTransportManifest(raw: unknown) {
  const manifest = manifestSchema.parse(raw);
  const start = Date.parse(manifest.startedAt), end = Date.parse(manifest.endedAt);
  if (end <= start || end > Date.now() || end - start > 24 * 60 * 60_000) throw new Error("invalid_pilot_window");
  const series = manifest.catalogPhotoSeries;
  const rows = [...Object.values(manifest.inbound), ...Object.values(manifest.outbound),
    ...(series ? [series.request, ...series.photos] : [])];
  if (rows.length !== new Set(rows.map(row => row.messageId)).size) throw new Error("duplicated_manifest_message");
  if (rows.some(row => Date.parse(row.observedAt) < start || Date.parse(row.observedAt) > end)) throw new Error("device_observation_outside_pilot");
  if (series) {
    const mediaIds = [manifest.expectedCatalogImage.mediaId, ...series.photos.map(({ mediaId }) => mediaId)];
    if (new Set(mediaIds).size !== mediaIds.length) throw new Error("duplicated_catalog_series_image");
    const observed = [manifest.outbound.image, series.request, ...series.photos].map((row) => Date.parse(row.observedAt));
    if (observed.some((time, index) => index > 0 && time < observed[index - 1])) throw new Error("invalid_catalog_series_order");
  }
  return manifest;
}

function receiptStatus(value: unknown) { return value === "delivered" || value === "read"; }

function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function timeMs(value: unknown) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") return Number(value.toMillis());
  return 0;
}

async function inspectCatalogPhotoSeries(db: Firestore, manifest: Manifest,
  series: NonNullable<Manifest["catalogPhotoSeries"]>) {
  const { nextCatalogPhotoActionId } = await import("../lib/server/commercial-os/catalog-photo-series.ts");
  const { tenantId, chatId, planRevision, expectedCatalogImage } = manifest;
  const photos = [manifest.outbound.image, ...series.photos];
  const messageDocs = await db.getAll(...photos.map(({ messageId }) => db.collection("messages").doc(messageId)));
  const caseId = messageDocs[0].get("commercialCaseId");
  if (!id.safeParse(caseId).success || messageDocs.some(doc => doc.get("commercialCaseId") !== caseId)) {
    return ["catalog_series_case_mismatch"];
  }
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const actionIds = messageDocs.map((doc) => doc.get("commercialActionId"));
  if (actionIds.some((actionId) => !id.safeParse(actionId).success) || new Set(actionIds).size !== actionIds.length) {
    return ["catalog_series_action_mismatch"];
  }
  const requestSource = "message:" + series.request.messageId;
  const [connection, commercialCase, requestEvent, requestDecision, ...actions] = await db.getAll(
    db.collection("ecommerce_connections").doc(series.connectionId), caseRef,
    caseRef.collection("events").doc(digest(requestSource)),
    caseRef.collection("decisions").doc(digest(requestSource)),
    ...actionIds.map((actionId) => caseRef.collection("actions").doc(digest(actionId))),
  );
  if (connection.get("tenantId") !== tenantId || connection.get("provider") !== "shopify" ||
      connection.get("status") !== "active" || connection.get("storeId") !== series.storeId) {
    return ["catalog_series_store_mismatch"];
  }
  const request = requestDecision.get("decision");
  const taskId = requestDecision.get("resultId"), selectionSourceId = request?.selectionSourceId;
  if (commercialCase.get("primaryChatId") !== chatId || requestEvent.get("tenantId") !== tenantId ||
      requestEvent.get("caseId") !== caseId || requestEvent.get("referenceId") !== series.request.messageId ||
      requestEvent.get("kind") !== "customer_message" || requestEvent.get("requiresHumanReview") === true ||
      requestDecision.get("tenantId") !== tenantId || requestDecision.get("caseId") !== caseId ||
      requestDecision.get("sourceId") !== requestSource || requestDecision.get("planRevision") !== planRevision ||
      requestDecision.get("status") !== "applied" || request?.outcome !== "request_specialist" ||
      request?.taskKind !== "catalog_more_variant_media" || request?.roleId !== "catalog" ||
      !id.safeParse(taskId).success || !id.safeParse(selectionSourceId).success) {
    return ["catalog_series_request_mismatch"];
  }
  const resultSource = "task-result:" + taskId;
  const [task, resultEvent, seriesDecision, ...photoEvents] = await db.getAll(
    caseRef.collection("tasks").doc(digest(taskId)),
    caseRef.collection("events").doc(digest(resultSource)),
    caseRef.collection("decisions").doc(digest(resultSource)),
    ...photos.map(({ messageId }) => caseRef.collection("events").doc(digest("message:" + messageId))),
  );
  const { productId, variantId } = expectedCatalogImage;
  const evidence = task.get("result");
  const mediaIds = series.photos.map(({ mediaId }) => mediaId);
  const openedVersion = requestEvent.get("version"), resultVersion = resultEvent.get("version");
  const planVersionId = requestDecision.get("planVersionId");
  const checkedAt = Date.parse(evidence?.checkedAt);
  if (task.get("tenantId") !== tenantId || task.get("caseId") !== caseId || task.get("taskId") !== taskId ||
      task.get("sourceId") !== requestSource || task.get("selectionSourceId") !== selectionSourceId ||
      task.get("roleId") !== "catalog" || task.get("taskKind") !== "catalog_more_variant_media" ||
      task.get("status") !== "completed" || task.get("planRevision") !== planRevision ||
      !id.safeParse(planVersionId).success || task.get("planVersionId") !== planVersionId ||
      !Number.isSafeInteger(openedVersion) || !Number.isSafeInteger(resultVersion) || resultVersion <= openedVersion ||
      resultVersion !== task.get("completedCaseVersion") || resultEvent.get("tenantId") !== tenantId ||
      resultEvent.get("caseId") !== caseId || resultEvent.get("sourceId") !== resultSource ||
      resultEvent.get("kind") !== "specialist_result" || resultEvent.get("roleId") !== "catalog" ||
      resultEvent.get("referenceId") !== taskId || evidence?.source !== "shopify_variant_media" ||
      !Number.isFinite(checkedAt) || checkedAt < Date.parse(manifest.startedAt) || checkedAt > Date.parse(manifest.endedAt) ||
      evidence.additionalPhotos !== true || evidence.mediaState !== "images" || !evidence.variantFound ||
      !evidence.mediaComplete || evidence.connectionId !== series.connectionId || evidence.productId !== productId ||
      evidence.variantId !== variantId || evidence.selectionSourceId !== selectionSourceId || !Array.isArray(evidence.images)) {
    return ["catalog_series_lookup_mismatch"];
  }
  const first = seriesDecision.get("decision");
  if (seriesDecision.get("tenantId") !== tenantId || seriesDecision.get("caseId") !== caseId ||
      seriesDecision.get("sourceId") !== resultSource || seriesDecision.get("status") !== "applied" ||
      seriesDecision.get("planRevision") !== planRevision || seriesDecision.get("planVersionId") !== planVersionId ||
      seriesDecision.get("caseVersion") !== resultVersion || seriesDecision.get("resultId") !== actionIds[1] ||
      first?.outcome !== "present_catalog_media" || first.taskId !== taskId || first.productId !== productId ||
      first.variantId !== variantId || first.mediaId !== mediaIds[0] ||
      JSON.stringify(first.remainingMediaIds) !== JSON.stringify(mediaIds.slice(1))) {
    return ["catalog_series_decision_mismatch"];
  }
  const baseline = actions[0].get("catalogMediaProof");
  const certificateId = actions[1].get("activationCertificateId");
  if (baseline?.connectionId !== series.connectionId || baseline.selectionSourceId !== selectionSourceId ||
      !id.safeParse(certificateId).success || !Number.isSafeInteger(photoEvents[0].get("version")) ||
      photoEvents[0].get("version") >= openedVersion) return ["catalog_series_anchor_mismatch"];

  const urls = new Set<string>();
  for (const [index, action] of actions.entries()) {
    const event = photoEvents[index], message = messageDocs[index], proof = action.get("catalogMediaProof");
    if (event.get("tenantId") !== tenantId || event.get("caseId") !== caseId || event.get("kind") !== "assistant_message" ||
        event.get("sourceId") !== "message:" + message.id || event.get("referenceId") !== message.id ||
        event.get("version") !== action.get("caseVersion") + 1 || event.get("version") > commercialCase.get("version") ||
        event.get("lateProjection") === true ||
        !proof?.mediaUrl || message.get("mediaUrl") !== proof.mediaUrl || urls.has(proof.mediaUrl)) {
      return ["catalog_series_projection_mismatch"];
    }
    urls.add(proof.mediaUrl);
    if (index === 0) continue;
    const previousAction = index > 1 ? actionIds[index - 1] : undefined;
    if (message.id !== digest(tenantId, caseId, actionIds[index], "outbound") ||
        action.get("caseVersion") !== resultVersion + 1 + 2 * (index - 1) || action.get("authority") !== "execute" ||
        action.get("planVersionId") !== planVersionId || action.get("activationCertificateId") !== certificateId ||
        proof.taskId !== taskId || proof.selectionSourceId !== selectionSourceId || proof.checkedAt !== evidence.checkedAt ||
        proof.connectionId !== series.connectionId || proof.series?.afterActionId !== previousAction ||
        JSON.stringify(proof.series?.remainingMediaIds) !== JSON.stringify(mediaIds.slice(index)) ||
        previousAction && actionIds[index] !== nextCatalogPhotoActionId(previousAction, proof.mediaId) ||
        !evidence.images.some((asset: { mediaId: string; url: string }) => asset.mediaId === proof.mediaId && asset.url === proof.mediaUrl)) {
      return ["catalog_series_chain_mismatch"];
    }
  }
  return [];
}

export async function inspectPersistedTransport(db: Firestore, manifest: Manifest) {
  const { isProcessedWhatsAppWebhookClaim, readWhatsAppWebhookClaim } = await import("../lib/server/messaging/whatsapp-webhook-claim.ts");
  const { whatsappDeliveryStateRef } = await import("../lib/server/whatsapp-delivery-status.ts");
  const { getCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
  const { readEvolutionSessionTarget } = await import("../app/lib/server/whatsapp-channel.ts");
  const { tenantId, channelId, chatId } = manifest;
  const [channel, chat] = await db.getAll(db.collection("tenant_channels").doc(channelId), db.collection("chats").doc(chatId));
  const phoneNumberId = String(channel.get("phoneNumberId") || channelId);
  if (readEvolutionSessionTarget(channelId, channel.data())?.tenantId !== tenantId || chat.get("tenantId") !== tenantId ||
      chat.get("channel") !== "whatsapp" || chat.get("channelId") !== channelId || chat.get("isGroup") === true || chat.get("groupJid") ||
      (chat.get("channelPhoneNumberId") && chat.get("channelPhoneNumberId") !== phoneNumberId)) throw new Error("pilot_scope_mismatch");

  const messages = db.collection("messages");
  const start = Date.parse(manifest.startedAt), end = Date.parse(manifest.endedAt);
  const occurredDuringPilot = (value: unknown) => timeMs(value) >= start && timeMs(value) <= end;
  const inspectMessage = async (direction: "inbound" | "outbound", kind: typeof kinds[number],
    input: z.infer<typeof capture>, expected = manifest.expectedCatalogImage,
    recovery = direction === "inbound" && manifest.recoveredInboundKind === kind) => {
    const message = await messages.doc(input.messageId).get();
    const data = message.data();
    const errors: string[] = [];
    const expectedSender = direction === "inbound" ? "client" : "agent";
    if (!data || data.tenantId !== tenantId || data.chatId !== chatId || data.channel !== "whatsapp" ||
        (data.channelId && data.channelId !== channelId) || data.channelPhoneNumberId !== phoneNumberId ||
        data.sender !== expectedSender || data.type !== kind) {
      return { direction, kind, messageId: message.id, errors: ["message_scope_or_type_mismatch"] };
    }
    if (!occurredDuringPilot(data.createdAt)) errors.push("message_outside_pilot");
    if (direction === "outbound" && data.source === "whatsapp_external") errors.push("message_originated_on_device");
    if (kind !== "text" && !data.mediaUrl && !data.mediaStoragePath && !data.mediaRecovery) errors.push("missing_media_reference");
    const providerField = direction === "inbound" ? "inboundMetaMessageId" : "metaMessageId";
    const externalId = data[providerField];
    if (!id.safeParse(externalId).success) return { direction, kind, messageId: message.id, errors: [...errors, "missing_provider_message"] };
    const duplicates = await messages.where("tenantId", "==", tenantId).where(providerField, "==", externalId).limit(21).get();
    const sameChannel = duplicates.docs.filter(row => !row.get("channelPhoneNumberId") || row.get("channelPhoneNumberId") === phoneNumberId);
    if (duplicates.size >= 21 || sameChannel.length !== 1 || sameChannel[0].id !== message.id) errors.push("duplicate_or_ambiguous_message");

    if (direction === "inbound") {
      if (!id.safeParse(data.inboundEventKey).success) errors.push("missing_webhook_identity");
      else {
        const { data: claim } = await readWhatsAppWebhookClaim({ tenantId, phoneNumberId, inboundEventKey: data.inboundEventKey }, { db });
        if (claim?.messageDocId !== message.id || !isProcessedWhatsAppWebhookClaim(claim)) errors.push("missing_scoped_webhook_record");
      }
      if (recovery && data.source !== "whatsapp_history_recovery") errors.push("missing_history_recovery");
      const sourceId = `message:${message.id}`;
      const claim = await db.collection("commercial_source_claims_v1").doc(digest(tenantId, sourceId)).get();
      const routedCase = claim.get("caseId");
      if (!id.safeParse(routedCase).success || claim.get("tenantId") !== tenantId || claim.get("chatId") !== chatId ||
          claim.get("sourceId") !== sourceId || claim.get("referenceId") !== message.id || claim.get("kind") !== "customer_message") {
        errors.push("missing_case_routing");
      } else {
        const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, routedCase));
        const eventId = digest(sourceId);
        const [commercialCase, ...events] = await db.getAll(caseRef, caseRef.collection("events").doc(eventId), caseRef.collection("historical_events").doc(eventId));
        const matching = events.filter(event => event.exists);
        if (commercialCase.get("tenantId") !== tenantId || commercialCase.get("caseId") !== routedCase || matching.length !== 1 ||
            matching[0].get("tenantId") !== tenantId || matching[0].get("caseId") !== routedCase || matching[0].get("sourceId") !== sourceId ||
            matching[0].get("kind") !== "customer_message" || matching[0].get("referenceId") !== message.id ||
            (recovery && matching[0].get("requiresHumanReview") !== true)) errors.push("missing_or_ambiguous_case_event");
      }
    } else {
      const [state, receipts] = await Promise.all([
        whatsappDeliveryStateRef(tenantId, phoneNumberId, externalId, db).get(),
        db.collection("whatsapp_delivery_events").where("tenantId", "==", tenantId).where("phoneNumberId", "==", phoneNumberId)
          .where("metaMessageId", "==", externalId).limit(21).get(),
      ]);
      if (state.get("recordType") !== "state" || state.get("tenantId") !== tenantId || state.get("phoneNumberId") !== phoneNumberId ||
          state.get("metaMessageId") !== externalId || state.get("localMessageId") !== message.id || state.get("chatId") !== chatId ||
          !receiptStatus(state.get("deliveryStatus")) || !receiptStatus(data.deliveryStatus)) errors.push("missing_scoped_delivery_projection");
      if (receipts.size >= 21 || !receipts.docs.some(row => row.get("recordType") === "event" && receiptStatus(row.get("status")) &&
          occurredDuringPilot(row.get("createdAt")))) errors.push("missing_provider_receipt_in_pilot");
      if (kind === "image") {
        const action = data.commercialCaseId && data.commercialActionId
          ? await getCommercialAction({ tenantId, caseId: data.commercialCaseId, actionId: data.commercialActionId }, db) : null;
        const proof = action?.catalogMediaProof;
        if (data.source !== "commercial_os" || data.commercialDeliveryVerified !== true ||
            data.catalogProductId !== expected.productId || data.catalogVariantId !== expected.variantId || data.catalogMediaId !== expected.mediaId ||
            action?.kind !== "send_media" || action.status !== "delivered" || action.planRevision !== manifest.planRevision ||
            action.providerReference !== externalId || action.providerChannelId !== channelId || action.providerPhoneNumberId !== phoneNumberId ||
            proof?.source !== "shopify_variant_media" || proof.productId !== expected.productId || proof.variantId !== expected.variantId ||
            proof.mediaId !== expected.mediaId) errors.push("catalog_variant_delivery_mismatch");
      }
    }
    return { direction, kind, messageId: message.id, errors };
  };
  const checks = await Promise.all((["inbound", "outbound"] as const).flatMap(direction =>
    kinds.map(kind => inspectMessage(direction, kind, manifest[direction][kind]))));
  const series = manifest.catalogPhotoSeries;
  if (!series) return checks;
  const [request, ...photos] = await Promise.all([
    inspectMessage("inbound", "text", series.request, manifest.expectedCatalogImage, false),
    ...series.photos.map((photo) => inspectMessage("outbound", "image", photo,
      { ...manifest.expectedCatalogImage, mediaId: photo.mediaId })),
  ]);
  if ([checks.find(({ messageId }) => messageId === manifest.outbound.image.messageId), request, ...photos]
    .every((check) => check?.errors.length === 0)) {
    request.errors.push(...await inspectCatalogPhotoSeries(db, manifest, series));
  }
  return [...checks, request, ...photos];
}

async function main() {
  const [mode, manifestFile, ...extra] = process.argv.slice(2);
  const requireCatalogSeries = extra.includes("--require-catalog-series");
  const verifyDeployment = extra.includes("--verify-vercel");
  if (!["--emulator", "--live-read-only"].includes(mode) || !manifestFile ||
      extra.length !== Number(requireCatalogSeries) + Number(verifyDeployment) ||
      verifyDeployment && mode !== "--live-read-only") throw new Error("invalid_transport_arguments");
  const raw = await readFile(manifestFile, "utf8");
  const manifest = parseTransportManifest(JSON.parse(raw.replace(/^\uFEFF/, "")));
  if (requireCatalogSeries && !manifest.catalogPhotoSeries) throw new Error("missing_catalog_photo_series");
  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  if (emulator !== (mode === "--emulator") || emulator !== manifest.projectId.startsWith("demo-")) throw new Error("pilot_project_mode_mismatch");
  const vercelConfig: VercelPilotConfig | null = verifyDeployment ? {
    token: process.env.VERCEL_TOKEN || "", teamId: process.env.VERCEL_TEAM_ID || "",
    projectId: process.env.VERCEL_PROJECT_ID || "", hostname: process.env.VERCEL_PILOT_DOMAIN || "",
  } : null;
  // The expected project is an explicit input. Do not auto-load environment files.
  const { getApp } = await import("firebase-admin/app");
  const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
  try {
    if (getApp().options.projectId !== manifest.projectId) throw new Error("pilot_project_mismatch");
    const [checks, deployment] = await Promise.all([
      inspectPersistedTransport(adminDb, manifest),
      vercelConfig ? inspectVercelPilotDeployment(manifest, vercelConfig) : null,
    ]);
    const persistedEvidencePassed = checks.every(check => check.errors.length === 0);
    const series = manifest.catalogPhotoSeries;
    const seriesMessageIds = series && new Set([manifest.outbound.image.messageId, series.request.messageId,
      ...series.photos.map(({ messageId }) => messageId)]);
    console.log(JSON.stringify({ mode: emulator ? "emulator" : "live_read_only", persistedEvidencePassed,
      manifestSha256: createHash("sha256").update(raw).digest("hex"), deploymentId: manifest.deploymentId, commit: manifest.commit,
      tenantId: manifest.tenantId, channelId: manifest.channelId, chatId: manifest.chatId,
      startedAt: manifest.startedAt, endedAt: manifest.endedAt, planRevision: manifest.planRevision,
      checks, catalogPhotoSeries: series && seriesMessageIds ? {
        storeId: series.storeId, photosChecked: series.photos.length,
        persistedEvidencePassed: checks.filter(({ messageId }) => seriesMessageIds.has(messageId))
          .every(({ errors }) => errors.length === 0),
      } : null,
      ...(deployment ? { deploymentEvidence: deployment, independentlyVerifiesDeployment: deployment.passed,
        independentlyVerifiesDevice: false } : { independentlyVerifiesDeviceOrDeployment: false }) }, null, 2));
    if (!persistedEvidencePassed || deployment?.passed === false) process.exitCode = 1;
  } finally { await adminDb.terminate(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Avoid printing paths, credentials, provider payloads or message text.
    const message = error instanceof z.ZodError ? "invalid_transport_manifest" : error instanceof Error && /^[a-z_]+$/.test(error.message)
      ? error.message : "whatsapp_transport_verification_failed";
    console.error(message);
    process.exitCode = 1;
  });
}
