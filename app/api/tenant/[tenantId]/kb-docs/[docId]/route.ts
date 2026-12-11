import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { normalizeCommercialOffer, normalizeCommercialOfferRelationIds } from "@/lib/commercial-offer";
import { normalizeCommercialKnowledgeFields } from "@/lib/commercial-knowledge-fields";
import { publishKnowledgeText } from "@/lib/server/knowledge-publication";

type Body = {
  file?: unknown;
  expectedRevision?: string;
  type?: "faq" | "catalog" | "policy";
  content?: string;
  tags?: string[] | string;
  mediaItems?: MediaItemBody[];
  mediaUrl?: string | null;
  mediaType?: string | null;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  serviceKey?: string | null;
  productName?: string | null;
  productCategory?: string | null;
  targetProfile?: string | null;
  priceFrom?: number | null;
  priceTo?: number | null;
  currency?: string | null;
  sku?: string | null;
  inventoryQuantity?: number | null;
  checkoutUrl?: string | null;
  kind?: "produto" | "servico" | "plano" | "pacote" | string | null;
  upsellKeys?: string[] | string;
  crossSellKeys?: string[] | string;
  upsellOfferIds?: string[] | string;
  crossSellOfferIds?: string[] | string;
  downsellOfferIds?: string[] | string;
  incompatibleOfferIds?: string[] | string;
  nextOfferId?: string | null;
  priority?: number | null;
  availability?: "active" | "seasonal" | "paused" | string | null;
  useInAi?: boolean;
  description?: string | null;
  benefits?: string | null;
  commonQuestions?: string | null;
  objections?: string | null;
  whenRecommend?: string | null;
  whenNotRecommend?: string | null;
  whenHuman?: string | null;
  productSpecs?: string | null;
  stockDelivery?: string | null;
  warranty?: string | null;
  serviceScope?: string | null;
  duration?: string | null;
  schedulingRules?: string | null;
  deliverables?: string | null;
  proofAndCases?: string | null;
  demonstration?: string | null;
  paymentConditions?: string | null;
  supportAndSla?: string | null;
};

type MediaItemBody = {
  mediaUrl?: string | null;
  mediaType?: string | null;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  usage?: "auto" | "suggest" | "blocked" | string | null;
};

function clean(value: unknown, max = 800) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function parseTags(value: unknown) {
  if (Array.isArray(value)) {
    return value
      .map((item) => clean(item, 60))
      .filter(Boolean)
      .slice(0, 20);
  }

  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => clean(item, 60))
      .filter(Boolean)
      .slice(0, 20);
  }

  return [] as string[];
}

function parseList(value: unknown, max = 20) {
  if (Array.isArray(value)) {
    return value
      .map((item) => clean(item, 80))
      .filter(Boolean)
      .slice(0, max);
  }
  if (typeof value === "string") {
    return value
      .split(/,|\n|;|\|/)
      .map((item) => clean(item, 80))
      .filter(Boolean)
      .slice(0, max);
  }
  return [] as string[];
}

function normalizeType(value: unknown): "faq" | "catalog" | "policy" {
  const type = String(value || "faq").toLowerCase();
  if (type === "catalog") return "catalog";
  if (type === "policy") return "policy";
  return "faq";
}

function normalizeMediaType(value: unknown) {
  const normalized = clean(value, 40).toLowerCase();
  if (normalized === "image" || normalized === "video" || normalized === "document") return normalized;
  return "";
}

function normalizeMediaUsage(value: unknown) {
  const normalized = clean(value, 40).toLowerCase();
  if (normalized === "auto" || normalized === "suggest" || normalized === "blocked") return normalized;
  return "suggest";
}

function numericValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
}

function priceValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Number(value)) : null;
}

function normalizeAvailability(value: unknown) {
  const normalized = clean(value, 30).toLowerCase();
  if (normalized === "active" || normalized === "seasonal" || normalized === "paused") return normalized;
  return "active";
}

function normalizeMediaItems(value: unknown) {
  if (!Array.isArray(value)) return [];

  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const data = item as Record<string, unknown>;
      const mediaUrl = clean(data.mediaUrl, 1200);
      const mediaType = normalizeMediaType(data.mediaType);
      if (!mediaUrl || !mediaType) return null;

      return {
        mediaUrl,
        mediaType,
        mediaTitle: clean(data.mediaTitle, 160) || null,
        mediaStoragePath: clean(data.mediaStoragePath, 600) || null,
        mediaMimeType: clean(data.mediaMimeType, 140) || null,
        mediaSize: numericValue(data.mediaSize),
        usage: normalizeMediaUsage(data.usage),
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

async function getDocRef(tenantId: string, docId: string) {
  const ref = adminDb.collection("kb_docs").doc(docId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new RouteAuthError(404, "kb_doc_not_found", "Documento nao encontrado.");
  }

  const data = snap.data() as Record<string, unknown>;
  if (String(data.tenantId || "") !== tenantId) {
    throw new RouteAuthError(403, "forbidden_tenant", "Documento fora do tenant informado.");
  }

  return ref;
}

async function normalizeOfferRelations(tenantId: string, body: Body, currentOfferId: string) {
  const requested = [body.upsellOfferIds, body.crossSellOfferIds, body.downsellOfferIds, body.incompatibleOfferIds, body.nextOfferId]
    .some((value) => value !== undefined);
  if (!requested) return null;

  const offers = await adminDb.collection("kb_docs").where("tenantId", "==", tenantId).limit(200).get();
  const validOfferIds = offers.docs
    .filter((doc) => String(doc.data().type || "").toLowerCase() === "catalog")
    .map((doc) => doc.id);
  const normalize = (value: unknown) => normalizeCommercialOfferRelationIds({ value, validOfferIds, currentOfferId, max: 12 });
  return {
    upsellOfferIds: normalize(body.upsellOfferIds),
    crossSellOfferIds: normalize(body.crossSellOfferIds),
    downsellOfferIds: normalize(body.downsellOfferIds),
    incompatibleOfferIds: normalize(body.incompatibleOfferIds),
    nextOfferId: normalize(body.nextOfferId)[0] || null,
  };
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ tenantId: string; docId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, docId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "ai");
    assertTenantCapability(membership, "manage_ai");
    const knowledgeView = new URL(req.url).searchParams.get("view") === "knowledge";
    const body = (await req.json()) as Body;
    const content = clean(body.content, knowledgeView ? Infinity : 1600);
    if (!content) {
      return NextResponse.json({ error: "Campo obrigatorio: content." }, { status: 400 });
    }
    if (knowledgeView) {
      const publication = await publishKnowledgeText({ tenantId, userId: user.uid, userName: user.name,
        docId, expectedRevision: body.expectedRevision, requestId: req.headers.get("Idempotency-Key"),
        type: body.type, content, tags: parseTags(body.tags), file: body.file });
      return NextResponse.json({ ok: true, tenantId, kbDocId: publication.docId, replayed: publication.replayed,
        item: publication.item });
    }
    const ref = await getDocRef(tenantId, docId);
    const mediaItems = normalizeMediaItems(body.mediaItems);
    const commercial = normalizeCommercialOffer({ ...body, mediaItems });
    const relations = await normalizeOfferRelations(tenantId, body, docId);

    await ref.set(
      {
        type: normalizeType(body.type),
        content,
        tags: parseTags(body.tags),
        mediaUrl: clean(body.mediaUrl, 1200) || null,
        mediaType: normalizeMediaType(body.mediaType) || null,
        mediaTitle: clean(body.mediaTitle, 160) || null,
        mediaStoragePath: clean(body.mediaStoragePath, 600) || null,
        mediaMimeType: clean(body.mediaMimeType, 140) || null,
        mediaSize: numericValue(body.mediaSize),
        mediaItems,
        serviceKey: clean(body.serviceKey, 120) || null,
        ...(body.productName !== undefined ? { productName: clean(body.productName, 160) || null } : {}),
        ...(body.productCategory !== undefined ? { productCategory: clean(body.productCategory, 120) || null } : {}),
        ...(body.targetProfile !== undefined ? { targetProfile: clean(body.targetProfile, 180) || null } : {}),
        ...(body.priceFrom !== undefined ? { priceFrom: priceValue(body.priceFrom) } : {}),
        ...(body.priceTo !== undefined ? { priceTo: priceValue(body.priceTo) } : {}),
        ...(body.currency !== undefined ? { currency: commercial.currency } : {}),
        ...(body.sku !== undefined ? { sku: commercial.sku } : {}),
        ...(body.inventoryQuantity !== undefined ? { inventoryQuantity: commercial.inventoryQuantity } : {}),
        ...(body.checkoutUrl !== undefined ? { checkoutUrl: commercial.checkoutUrl } : {}),
        ...(body.kind !== undefined ? { kind: commercial.kind } : {}),
        ...(body.upsellKeys !== undefined ? { upsellKeys: parseList(body.upsellKeys, 12) } : {}),
        ...(body.crossSellKeys !== undefined ? { crossSellKeys: parseList(body.crossSellKeys, 12) } : {}),
        ...(relations || {}),
        ...(body.priority !== undefined ? { priority: numericValue(body.priority) } : {}),
        ...(body.availability !== undefined ? { availability: normalizeAvailability(body.availability) } : {}),
        ...normalizeCommercialKnowledgeFields(body, { onlyPresent: true }),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
        updatedByName: user.name,
      },
      { merge: true }
    );

    return NextResponse.json({ ok: true, tenantId, docId });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao atualizar KB doc:", error);
    return NextResponse.json({ error: "Falha ao atualizar documento." }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ tenantId: string; docId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, docId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "ai");
    assertTenantCapability(membership, "manage_ai");
    const ref = await getDocRef(tenantId, docId);

    await ref.delete();
    return NextResponse.json({ ok: true, tenantId, docId });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao remover KB doc:", error);
    return NextResponse.json({ error: "Falha ao remover documento." }, { status: 500 });
  }
}
