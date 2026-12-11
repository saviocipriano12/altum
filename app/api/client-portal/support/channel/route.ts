import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import { readSupportJson } from "@/lib/server/client-support-request";
import { checkSupportChannelConnection } from "@/lib/server/integrations/support-channel-health";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  try {
    const tenantId = new URL(request.url).searchParams.get("tenantId")?.trim();
    if (!tenantId) return NextResponse.json({ error: "Selecione a empresa para continuar." }, { status: 400, headers });
    const user = await requirePortalRequestUser(request, { tenantId });
    const input = await readSupportJson(request, 2_048) as { channelId?: unknown; action?: unknown; scope?: unknown; repairRevision?: unknown } | null;
    const channelId = typeof input?.channelId === "string" ? input.channelId : "";
    if (!/^[A-Za-z0-9_.-]{1,180}$/.test(channelId) || channelId === "." || channelId === ".." ||
      (input?.action !== "check" && input?.action !== "repair")) {
      return NextResponse.json({ error: "Escolha uma conexão para continuar." }, { status: 400, headers });
    }
    const canManage = user.capabilities.includes("manage_channels");
    const canManagePersonal = user.entitlements.modules.whatsapp && user.capabilities.includes("manage_personal_channel");
    if (!canManage && !canManagePersonal) {
      return NextResponse.json({ error: "Seu perfil não pode testar conexões." }, { status: 403, headers });
    }
    const snapshot = await adminDb.collection("tenant_channels").doc(channelId).get();
    const row = snapshot.data();
    const personal = row?.channelScope === "personal";
    const visible = personal
      ? row?.type === "whatsapp" && row.ownerUserId === user.uid && canManagePersonal
      : canManage;
    if (!row || row.tenantId !== user.tenantId || !visible || (input.scope === "company" && personal) ||
      !["whatsapp", "instagram", "messenger"].includes(row.type)) {
      return NextResponse.json({ error: "Esta conexão não está disponível para seu perfil." }, { status: 404, headers });
    }
    const repair = input.action === "repair";
    if (repair && (personal || !canManage || (row.type !== "instagram" && row.type !== "messenger"))) {
      return NextResponse.json({ error: "Este canal precisa ser revisto na tela de conexões." }, { status: 403, headers });
    }
    const timestamp = snapshot.updateTime;
    const secret = process.env.SECRET_ENCRYPTION_KEY?.trim() || process.env.PUBLIC_RATE_LIMIT_SECRET?.trim();
    const repairRevision = timestamp && secret && createHmac("sha256", secret)
      .update(JSON.stringify(["support-channel-repair", tenantId, user.uid, channelId, timestamp.seconds, timestamp.nanoseconds]))
      .digest();
    if (repair && (!repairRevision || typeof input.repairRevision !== "string" || !/^[a-f0-9]{64}$/.test(input.repairRevision) ||
      !timingSafeEqual(repairRevision, Buffer.from(input.repairRevision, "hex")))) {
      return NextResponse.json({ code: "channel_check_changed", error: "Teste a conexão novamente antes de confirmar o reparo." }, { status: 409, headers });
    }
    await assertPublicRateLimit(request, {
      scope: repair ? "client-support-channel-repair" : "client-support-channel-check",
      subject: repair ? `${user.tenantId}:${channelId}` : `${user.tenantId}:${user.uid}`,
      limit: repair ? 1 : 12, windowMs: repair ? 30_000 : 60_000,
    });
    const result = await checkSupportChannelConnection(snapshot, repair);
    const channelName = typeof row.displayName === "string" ? row.displayName.trim().slice(0, 120) : "";
    const canRepair = result.canRepair && Boolean(repairRevision);
    return NextResponse.json({ tenantId: user.tenantId, channelId, channelName, state: result.state, canRepair,
      ...(canRepair && repairRevision ? { repairRevision: repairRevision.toString("hex") } : {}),
    }, { headers });
  } catch (error) {
    if (error instanceof PortalAuthError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429, headers: { ...headers, "Retry-After": String(error.retryAfterSeconds) } });
    }
    console.error("Falha na verificação do canal pelo suporte:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json({ error: "Não foi possível confirmar a situação da conexão agora." }, { status: 500, headers });
  }
}
