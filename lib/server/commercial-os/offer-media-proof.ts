import { createHash } from "node:crypto";
import type { DocumentData, DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { adminDb, adminStorage } from "@/app/lib/server/firebase-admin";
import { normalizeCommercialOffer } from "@/lib/commercial-offer";
import { firebaseStorageBucketCandidates } from "@/lib/server/firebase-storage";
import type { CaseContextEvent, CommercialCaseContext } from "./case-context";
import { verifiedOfferDocument, type OfferMatch } from "./offer-specialist";

type OfferPhoto = { bucket: string; objectPath: string; mediaUrl: string; token: string };
export type OfferMediaProof = {
  source: "tenant_offer_media"; offerId: string; offerHash: string;
  selectionSourceId: string; triggerSourceId: string; mediaId: string;
  bucket: string; objectPath: string; generation: string; mediaUrl: string; checkedAt: string;
};

function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function normalizedText(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[,.!?]+/g, " ").replace(/\s+/g, " ").trim();
}

function isPhotoRequest(text: string, offer: Pick<OfferMatch, "kind" | "name">) {
  const message = normalizedText(text);
  const request = /^(?:(?:voce )?(?:pode |consegue )?(?:me )?(?:manda(?:r)?|envia(?:r)?|mostra(?:r)?) |(?:quero|posso|queria|gostaria de) (?:ver |receber )?|tem |qual e )?(?:a |uma )?(?:foto|imagem)(?: (dele|dela|desse (?:produto|item)|dessa (?:camisa|peca|oferta|unidade)))?(?: por favor)?$/u.exec(message);
  if (!request) return false;
  switch (request[1]) {
    case "desse produto":
    case "dessa peca": return offer.kind === "produto";
    case "dessa camisa": return offer.kind === "produto" && /\b(?:camisa|camiseta)\b/.test(normalizedText(offer.name));
    case "dessa unidade": return offer.kind === "imovel";
    default: return true;
  }
}

function authorizedPhoto(tenantId: string, document: DocumentData): OfferPhoto | null {
  const images = normalizeCommercialOffer(document).mediaItems
    .filter((item) => item.usage === "auto" && item.mediaType === "image");
  if (images.length !== 1) return null;
  const { mediaUrl, mediaStoragePath: objectPath } = images[0];
  if (!objectPath?.startsWith(`kb-media/${tenantId}/`) || objectPath.split("/").some((part) => !part || part === "." || part === "..")) return null;
  const url = new URL(mediaUrl);
  const parts = /^\/v0\/b\/([a-z0-9.-]+)\/o\/(.+)$/.exec(url.pathname);
  const token = url.searchParams.get("token");
  if (url.origin !== "https://firebasestorage.googleapis.com" || !parts ||
      parts[2] !== encodeURIComponent(objectPath) || !firebaseStorageBucketCandidates().includes(parts[1]) ||
      url.searchParams.get("alt") !== "media" || !token || !/^[0-9a-f-]{36}$/i.test(token)) return null;
  return { bucket: parts[1], objectPath, mediaUrl, token };
}

function matchingObject(metadata: DocumentData, tenantId: string, photo: OfferPhoto) {
  const { generation, contentType } = metadata;
  const size = Number(metadata.size);
  if (metadata.metadata?.tenantId !== tenantId || metadata.metadata?.purpose !== "kb_media" ||
      !String(metadata.metadata?.firebaseStorageDownloadTokens || "").split(",").includes(photo.token) ||
      !/^\d+$/.test(String(generation || "")) || !["image/jpeg", "image/png"].includes(contentType) ||
      !Number.isSafeInteger(size) || size <= 0 || size > 5 * 1024 * 1024) throw new Error("offer_media_object_unavailable");
  return { generation: String(generation), contentType: String(contentType), size };
}

/** A same-item photo request can use only the latest offer explicitly selected in this case. */
export async function findOfferMediaProof(context: CommercialCaseContext, latest: CaseContextEvent,
  db: Firestore = adminDb): Promise<OfferMediaProof | null> {
  const selection = context.offerSelections?.at(-1);
  if (!selection || latest.kind !== "customer_message" || latest.requiresHumanReview ||
      !isPhotoRequest(latest.message?.text || "", selection.offer) || selection.caseVersion >= latest.version ||
      !context.events.some((event) => event.kind === "customer_message" && event.sourceId === selection.customerSourceId) ||
      (context.agentReturnVersion !== undefined && context.agentReturnVersion >= selection.caseVersion) ||
      context.events.some((event) => event.version > selection.caseVersion && event.version < latest.version &&
        (event.kind === "human_message" || event.kind === "automation_message" || event.kind === "customer_message" ||
          event.kind === "specialist_result" && ["offers", "catalog"].includes(event.specialistRoleId || "")))) return null;
  const row = await db.collection("kb_docs").doc(selection.offer.documentId).get();
  const document = row.data();
  if (!document || verifiedOfferDocument(row.id, document, context.tenantId)?.sourceHash !== selection.offer.sourceHash) return null;
  const photo = authorizedPhoto(context.tenantId, document);
  if (!photo) return null;
  try {
    const [metadata] = await adminStorage.bucket(photo.bucket).file(photo.objectPath).getMetadata();
    const { generation } = matchingObject(metadata, context.tenantId, photo);
    return { source: "tenant_offer_media", offerId: row.id, offerHash: selection.offer.sourceHash,
      selectionSourceId: selection.customerSourceId, triggerSourceId: latest.sourceId,
      mediaId: digest(photo.bucket, photo.objectPath, generation), bucket: photo.bucket,
      objectPath: photo.objectPath, generation, mediaUrl: photo.mediaUrl, checkedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}

export async function verifyOfferMediaSource(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: { tenantId: string; caseId: string; proof: OfferMediaProof }) {
  const { tenantId, caseId, proof } = input;
  if (!proof.offerId || proof.offerId.includes("/")) throw new Error("stale_media_asset_proof");
  const [selectionRow, triggerRow, offerRow, caseRow] = await tx.getAll(
    caseRef.collection("offer_selections").doc(digest(proof.selectionSourceId)),
    caseRef.collection("events").doc(digest(proof.triggerSourceId)), db.collection("kb_docs").doc(proof.offerId), caseRef,
  );
  const selection = selectionRow.data(), trigger = triggerRow.data(), offer = offerRow.data(), state = caseRow.data();
  const photo = offer && authorizedPhoto(tenantId, offer);
  const current = offer && verifiedOfferDocument(proof.offerId, offer, tenantId);
  if (selection?.tenantId !== tenantId || selection.caseId !== caseId ||
      selection.customerSourceId !== proof.selectionSourceId || selection.offer?.documentId !== proof.offerId ||
      selection.offer?.sourceHash !== proof.offerHash || trigger?.tenantId !== tenantId || trigger.caseId !== caseId ||
      trigger.sourceId !== proof.triggerSourceId || trigger.kind !== "customer_message" ||
      !(trigger.version > selection.caseVersion) || !current || current.sourceHash !== proof.offerHash ||
      !photo || photo.bucket !== proof.bucket || photo.objectPath !== proof.objectPath || photo.mediaUrl !== proof.mediaUrl ||
      proof.mediaId !== digest(proof.bucket, proof.objectPath, proof.generation)) throw new Error("stale_media_asset_proof");
  const message = (await tx.get(db.collection("messages").doc(trigger.referenceId))).data();
  if (message?.tenantId !== tenantId || message.chatId !== state?.primaryChatId || message.sender !== "client" ||
      !isPhotoRequest(String(message.text || ""), current)) throw new Error("stale_media_asset_proof");
}

/** Read the verified bytes before the final dispatch authority check. */
export async function loadOfferMedia(tenantId: string, proof: OfferMediaProof) {
  const file = adminStorage.bucket(proof.bucket).file(proof.objectPath);
  const token = new URL(proof.mediaUrl).searchParams.get("token") || "";
  const [metadata] = await file.getMetadata();
  const { generation, contentType, size } = matchingObject(metadata, tenantId, { ...proof, token });
  if (generation !== proof.generation) throw new Error("stale_media_asset_proof");
  const [buffer] = await file.bucket.file(file.name, { generation }).download();
  const signature = contentType === "image/png" ? Buffer.from("89504e470d0a1a0a", "hex") : Buffer.from("ffd8ff", "hex");
  if (buffer.length !== size || !buffer.subarray(0, signature.length).equals(signature)) {
    throw new Error("offer_media_object_unavailable");
  }
  return { buffer, contentType, filename: contentType === "image/png" ? "oferta.png" : "oferta.jpg" };
}
