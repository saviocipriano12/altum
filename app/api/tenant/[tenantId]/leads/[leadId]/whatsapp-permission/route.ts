import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { appendCampaignPhoneOptOut, campaignPhoneOptOutRef, readCampaignPhonePreference } from "@/lib/server/whatsapp-campaign-opt-out";
import { hasWhatsAppCampaignPermission, hasWhatsAppOptOut } from "@/lib/server/whatsapp-compliance";
import { WHATSAPP_PERMISSION_SOURCES, type WhatsAppCampaignPermission } from "@/lib/whatsapp-campaign-permission";

type Context = { params: Promise<{ tenantId: string; leadId: string }> };

async function scopeFor(req: Request, context: Context) {
  const user = await requireRequestUser(req);
  const { tenantId, leadId } = await context.params;
  if (![tenantId, leadId].every(id => /^[^/]{1,240}$/.test(id) && id !== "." && id !== "..")) {
    throw new RouteAuthError(400, "invalid_contact", "Confira o contato selecionado.");
  }
  const membership = await assertTenantAccess(user.uid, tenantId);
  await assertTenantModule(tenantId, "crm");
  return { tenantId, leadId, user, membership, ref: adminDb.collection("leads").doc(leadId) };
}

type Scope = Awaited<ReturnType<typeof scopeFor>>;

function contactFor(scope: Scope, data: FirebaseFirestore.DocumentData | undefined) {
  if (!data || data.tenantId !== scope.tenantId || data.deletedAt) {
    throw new RouteAuthError(404, "contact_not_found", "Contato indisponível.");
  }
  assertAssignedCommercialRecordAccess(scope.membership, scope.user.uid, data);
  const raw = typeof data.telefone === "string" ? data.telefone : "";
  return { data, phone: normalizePhone(raw), blockRef: campaignPhoneOptOutRef(scope.tenantId, raw) };
}

function permissionFor(contact: ReturnType<typeof contactFor>, refusal: DocumentSnapshot | null): WhatsAppCampaignPermission {
  if (!contact.blockRef) return { status: "no_phone", phone: "" };
  const contactBlocked = hasWhatsAppOptOut(contact.data);
  const preference = readCampaignPhonePreference(refusal);
  if (contactBlocked || preference.blocked) {
    const manualRefusalId = refusal?.get("sourceId");
    const source = preference.blocked ? refusal?.get("source") : null;
    let blockOrigin: WhatsAppCampaignPermission["blockOrigin"] = "phone";
    if (source === "whatsapp_keyword") blockOrigin = "whatsapp";
    else if (source === "crm_import") blockOrigin = "import";
    else if (contactBlocked) blockOrigin = "contact";
    else if (source === "crm_manual") blockOrigin = "crm";
    return {
      status: "blocked",
      phone: contact.phone,
      blockOrigin,
      ...(blockOrigin === "crm" && typeof manualRefusalId === "string" && manualRefusalId
        ? { manualRefusalId } : {}),
    };
  }
  if (!hasWhatsAppCampaignPermission(contact.data)) return { status: "unrecorded", phone: contact.phone };
  const consent = contact.data.whatsappCampaignConsent;
  const acceptanceOrigin = consent.source === "crm_import" ? "import"
    : WHATSAPP_PERMISSION_SOURCES.find(source => source.id === consent.evidence)?.id;
  return { status: "allowed", phone: contact.phone, ...(acceptanceOrigin ? { acceptanceOrigin } : {}) };
}

function errorResponse(error: unknown) {
  if (error instanceof RouteAuthError) return NextResponse.json({ code: error.code, error: error.message }, { status: error.status });
  if (error instanceof TenantAccessError) return NextResponse.json({ code: error.code, error: error.message }, { status: 403 });
  console.error("WhatsApp campaign permission", error);
  return NextResponse.json({ error: "Não foi possível acessar a autorização. Tente novamente." }, { status: 500 });
}

export async function GET(req: Request, context: Context) {
  try {
    const scope = await scopeFor(req, context);
    const contact = contactFor(scope, (await scope.ref.get()).data());
    const refusal = contact.blockRef ? await contact.blockRef.get() : null;
    return NextResponse.json(permissionFor(contact, refusal), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: Request, context: Context) {
  try {
    const scope = await scopeFor(req, context);
    assertTenantCapability(scope.membership, "edit_leads");
    const body = await req.json().catch(() => null);
    const decision = body?.decision;
    const evidence = WHATSAPP_PERMISSION_SOURCES.find(source => source.id === body?.source);
    const isReauthorization = decision === "reauthorized";
    if ((decision !== "allowed" && decision !== "blocked" && !isReauthorization) || typeof body?.phone !== "string" || !/^[1-9]\d{9,14}$/.test(body.phone)) {
      throw new RouteAuthError(400, "invalid_permission", "Confira o telefone e a autorização selecionada.");
    }
    if (decision !== "blocked" && !evidence) {
      throw new RouteAuthError(400, "missing_evidence", "Informe onde a pessoa autorizou as campanhas.");
    }
    if (isReauthorization && (body.confirmedAfterRefusal !== true || typeof body.refusalId !== "string" || !body.refusalId || body.refusalId.length > 180)) {
      throw new RouteAuthError(400, "confirmation_required", "Confirme que a pessoa voltou a autorizar campanhas depois da recusa.");
    }

    const event = adminDb.collection("lead_events").doc();
    const result = await adminDb.runTransaction(async (tx): Promise<WhatsAppCampaignPermission> => {
      const contact = contactFor(scope, (await tx.get(scope.ref)).data());
      if (!contact.blockRef || contact.phone !== body.phone) {
        throw new RouteAuthError(409, "phone_changed", "O telefone da ficha mudou. Confira o número antes de registrar.");
      }
      const refusal = await tx.get(contact.blockRef);
      const current = permissionFor(contact, refusal);
      if (current.status === decision) return current;
      if (isReauthorization) {
        if (current.status === "allowed" && !readCampaignPhonePreference(refusal).blocked
          && refusal.get("sourceId") === body.refusalId && refusal.get("reauthorizedLeadId") === scope.leadId) return current;
        if (current.manualRefusalId !== body.refusalId) {
          throw new RouteAuthError(409, "refusal_changed", "A situação do telefone mudou. Confira o registro antes de continuar.");
        }
      } else if (current.status === "blocked") {
        throw new RouteAuthError(409, "phone_blocked", "Já existe uma recusa registrada para este número.");
      }
      const recordedAt = FieldValue.serverTimestamp();
      if (decision === "blocked") {
        appendCampaignPhoneOptOut(tx, { tenantId: scope.tenantId, phone: contact.phone, source: "crm_manual", sourceId: event.id });
      }
      if (isReauthorization) {
        tx.update(contact.blockRef, { blocked: false, reauthorizationId: event.id, reauthorizedLeadId: scope.leadId, reauthorizedAt: recordedAt });
      }
      tx.update(scope.ref, {
        whatsappCampaignConsent: decision !== "blocked" ? {
          allowed: true, phone: contact.phone, source: "crm_manual", recordedBy: scope.user.uid,
          recordedAt, evidence: evidence?.id ?? null,
        } : FieldValue.delete(),
      });
      tx.create(event, {
        tenantId: scope.tenantId, leadId: scope.leadId, actorId: scope.user.uid,
        actorName: scope.user.name || "Equipe", createdAt: recordedAt, type: "whatsapp_campaign_permission",
        title: isReauthorization ? "Novo aceite para campanhas de WhatsApp"
          : decision === "allowed" ? "Aceite para campanhas de WhatsApp" : "Recusa de campanhas de WhatsApp",
        detail: decision !== "blocked" ? evidence?.label ?? "" : "O número foi bloqueado para campanhas desta empresa.",
        ...(isReauthorization ? { replacesRefusalId: body.refusalId } : {}),
      });
      return decision === "blocked" ? { status: "blocked", phone: contact.phone, blockOrigin: "crm", manualRefusalId: event.id }
        : { status: "allowed", phone: contact.phone, acceptanceOrigin: evidence?.id };
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
