import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { appendCampaignPhoneOptOut, campaignPhoneOptOutRef } from "@/lib/server/whatsapp-campaign-opt-out";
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
  if (!data || data.tenantId !== scope.tenantId) throw new RouteAuthError(404, "contact_not_found", "Contato indisponível.");
  assertAssignedCommercialRecordAccess(scope.membership, scope.user.uid, data);
  const raw = typeof data.telefone === "string" ? data.telefone : "";
  return { data, phone: normalizePhone(raw), blockRef: campaignPhoneOptOutRef(scope.tenantId, raw) };
}

function permissionFor(contact: ReturnType<typeof contactFor>, blocked: boolean): WhatsAppCampaignPermission {
  if (!contact.blockRef) return { status: "no_phone", phone: "" };
  const status = blocked || hasWhatsAppOptOut(contact.data) ? "blocked"
    : hasWhatsAppCampaignPermission(contact.data) ? "allowed" : "unrecorded";
  return { status, phone: contact.phone };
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
    const blocked = contact.blockRef ? (await contact.blockRef.get()).exists : false;
    return NextResponse.json(permissionFor(contact, blocked), { headers: { "Cache-Control": "no-store" } });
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
    if ((decision !== "allowed" && decision !== "blocked") || typeof body?.phone !== "string" || !/^[1-9]\d{9,14}$/.test(body.phone)) {
      throw new RouteAuthError(400, "invalid_permission", "Confira o telefone e a autorização selecionada.");
    }
    if (decision === "allowed" && !evidence) {
      throw new RouteAuthError(400, "missing_evidence", "Informe onde a pessoa autorizou as campanhas.");
    }

    const event = adminDb.collection("lead_events").doc();
    const result = await adminDb.runTransaction(async (tx): Promise<WhatsAppCampaignPermission> => {
      const contact = contactFor(scope, (await tx.get(scope.ref)).data());
      if (!contact.blockRef || contact.phone !== body.phone) {
        throw new RouteAuthError(409, "phone_changed", "O telefone da ficha mudou. Confira o número antes de registrar.");
      }
      const current = permissionFor(contact, (await tx.get(contact.blockRef)).exists);
      if (current.status === decision) return current;
      if (current.status === "blocked") throw new RouteAuthError(409, "phone_blocked", "Já existe uma recusa registrada para este número.");
      const recordedAt = FieldValue.serverTimestamp();
      if (decision === "blocked") {
        appendCampaignPhoneOptOut(tx, { tenantId: scope.tenantId, phone: contact.phone, source: "crm_manual", sourceId: event.id });
      }
      tx.update(scope.ref, {
        whatsappCampaignConsent: decision === "allowed" ? {
          allowed: true, phone: contact.phone, source: "crm_manual", recordedBy: scope.user.uid,
          recordedAt, evidence: evidence?.id ?? null,
        } : FieldValue.delete(),
      });
      tx.create(event, {
        tenantId: scope.tenantId, leadId: scope.leadId, actorId: scope.user.uid,
        actorName: scope.user.name || "Equipe", createdAt: recordedAt, type: "whatsapp_campaign_permission",
        title: decision === "allowed" ? "Aceite para campanhas de WhatsApp" : "Recusa de campanhas de WhatsApp",
        detail: decision === "allowed" ? evidence?.label ?? "" : "O número foi bloqueado para campanhas desta empresa.",
      });
      return { status: decision, phone: contact.phone };
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
