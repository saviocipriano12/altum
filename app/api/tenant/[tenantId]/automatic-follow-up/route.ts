import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { isOfficialWhatsAppProvider } from "@/app/lib/server/whatsapp-channel";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { scheduledWhatsAppChannelUnavailable } from "@/lib/scheduled-follow-up-agenda";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { automaticFollowUpPolicyRef } from "@/lib/server/crm/automatic-follow-up-policy";
import { listAutomaticFollowUpTemplates, ScheduledFollowUpError } from "@/lib/server/crm/scheduled-follow-up";
import { loadTenantPipelineInTransaction, loadTenantPipelineStages, TenantPipelineConfigurationError } from "@/lib/server/crm/pipeline";

type Scope = { params: Promise<{ tenantId: string }> };

async function authorize(req: Request, scope: Scope) {
  const [{ tenantId }, user] = await Promise.all([scope.params, requireRequestUser(req)]);
  if (!commercialRecordId(tenantId)) throw new ScheduledFollowUpError("Empresa inválida.", 400);
  const membership = await assertTenantAccess(user.uid, tenantId);
  assertTenantCapability(membership, "manage_ai");
  assertTenantCapability(membership, "respond_inbox");
  await Promise.all([assertTenantModule(tenantId, "ai"), assertTenantModule(tenantId, "crm")]);
  return { tenantId, actorId: user.uid };
}

function respond(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof ScheduledFollowUpError) return respond({ error: error.message }, error.status);
  if (error instanceof TenantAccessError) return respond({ error: error.message }, 403);
  if (error instanceof TenantPipelineConfigurationError) return respond({ error: "Revise o funil antes de ativar a retomada." }, 409);
  console.error("Automatic follow-up settings failed", error instanceof Error ? error.name : "unknown_error");
  return respond({ error: "Não foi possível atualizar a retomada automática. Tente novamente." }, 502);
}

function publicPolicy(row?: FirebaseFirestore.DocumentData) {
  return {
    revision: commercialRecordId(row?.revision), enabled: row?.enabled === true,
    stageId: typeof row?.stageId === "string" ? row.stageId : "",
    hours: row?.hours === 48 ? 48 : 24, siteText: typeof row?.siteText === "string" ? row.siteText : "",
    channelId: commercialRecordId(row?.whatsapp?.channelId) || "",
    templateId: commercialRecordId(row?.whatsapp?.templateId) || "",
  };
}

export async function GET(req: Request, scope: Scope) {
  try {
    const { tenantId } = await authorize(req, scope);
    const channelId = new URL(req.url).searchParams.get("channelId");
    if (channelId !== null) {
      if (!commercialRecordId(channelId)) throw new ScheduledFollowUpError("Canal inválido.", 400);
      return respond({ templates: await listAutomaticFollowUpTemplates(tenantId, channelId) });
    }
    const [settings, pipeline, channels] = await Promise.all([
      automaticFollowUpPolicyRef(tenantId).get(), loadTenantPipelineStages(tenantId),
      adminDb.collection("tenant_channels").where("tenantId", "==", tenantId).where("type", "==", "whatsapp").get(),
    ]);
    return respond({ policy: publicPolicy(settings.data()), stages: pipeline.filter(stage => !stage.isTerminal).map(({ id, label }) => ({ id, label })),
      channels: channels.docs.flatMap(doc => {
        const row = doc.data();
        return row.channelScope !== "personal" && isOfficialWhatsAppProvider(row.provider) && !scheduledWhatsAppChannelUnavailable(row)
          ? [{ id: doc.id, label: row.displayName || row.phoneNumber || "WhatsApp" }] : [];
      }) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request, scope: Scope) {
  try {
    const { tenantId, actorId } = await authorize(req, scope);
    const body = await req.json().catch(() => null);
    if (typeof body?.enabled !== "boolean" || (body.expectedRevision !== null && !commercialRecordId(body.expectedRevision))) {
      throw new ScheduledFollowUpError("Confira os dados da retomada.", 400);
    }
    const siteText = typeof body.siteText === "string" ? body.siteText.trim() : "";
    const stageId = commercialRecordId(body.stageId);
    const channelId = commercialRecordId(body.channelId);
    const templateId = commercialRecordId(body.templateId);
    let config: Record<string, unknown> = {};
    if (body.enabled) {
      if ((body.hours !== 24 && body.hours !== 48) || !stageId || siteText.length > 1024 ||
          (!siteText && !channelId) || Boolean(channelId) !== Boolean(templateId)) {
        throw new ScheduledFollowUpError("Escolha a etapa, o prazo e pelo menos uma mensagem para enviar.", 400);
      }
      if (channelId && !(await listAutomaticFollowUpTemplates(tenantId, channelId)).some(item => item.id === templateId)) {
        throw new ScheduledFollowUpError("Escolha um modelo aprovado para esse WhatsApp.", 400);
      }
      config = { stageId, hours: body.hours, siteText, whatsapp: channelId ? { channelId, templateId } : null };
    }
    const ref = automaticFollowUpPolicyRef(tenantId);
    const revision = randomUUID();
    const updated = await adminDb.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (body.expectedRevision !== (current?.revision ?? null)) {
        throw new ScheduledFollowUpError("A regra mudou. Atualize antes de salvar.");
      }
      if (body.enabled) {
        const { stages } = await loadTenantPipelineInTransaction(tx, tenantId);
        if (!stages.some(stage => stage.id === stageId && !stage.isTerminal)) {
          throw new ScheduledFollowUpError("Escolha uma etapa ativa do funil.", 400);
        }
      }
      if (current?.actorId === actorId && current.enabled === body.enabled &&
          (!body.enabled || (current.stageId === stageId && current.hours === body.hours && current.siteText === siteText &&
            (current.whatsapp?.channelId || null) === channelId && (current.whatsapp?.templateId || null) === templateId))) {
        return current;
      }
      const row = { ...current, ...config, tenantId, actorId, revision, enabled: body.enabled,
        activatedAt: FieldValue.serverTimestamp() };
      tx.set(ref, row);
      return row;
    });
    return respond({ policy: publicPolicy(updated) });
  } catch (error) {
    return failure(error);
  }
}
