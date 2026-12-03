import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { canManagePersonalChannel } from "@/lib/server/commercial-access";
import { isOfficialWhatsAppProvider, persistWhatsAppChannelHealth, whatsappChannelFromSnapshot } from "@/app/lib/server/whatsapp-channel";
import { getAppBaseUrl } from "@/app/lib/server/integration-oauth";
import { getWhatsAppMessagingProvider, isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import { EvolutionPairingError, pairEvolutionSession } from "@/lib/server/messaging/evolution-pairing";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

export const maxDuration = 180;

function clean(value: unknown, max = 300) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function sessionChanged() {
  return NextResponse.json({ error: "O estado da conexão mudou durante a consulta. Atualize o status para tentar novamente.",
    code: "WHATSAPP_SESSION_CHANGED" }, { status: 409 });
}

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantId: string; channelId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, channelId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "whatsapp");
    const canManageAllChannels = membership.capabilities.includes("manage_channels");
    const canManageOwnChannel = membership.capabilities.includes("manage_personal_channel");
    if (!canManageAllChannels && !canManageOwnChannel) {
      assertTenantCapability(membership, "manage_channels");
    }

    const channelSnapshot = channelId.trim() ? await adminDb.collection("tenant_channels").doc(channelId.trim()).get() : null;
    const channel = channelSnapshot && whatsappChannelFromSnapshot(channelSnapshot);
    if (!channelSnapshot || !channel || channel.tenantId !== tenantId) {
      return NextResponse.json({ error: "Canal WhatsApp nao encontrado." }, { status: 404 });
    }
    if (!canManageAllChannels && !canManagePersonalChannel(membership, user.uid, channel as unknown as Record<string, unknown>)) {
      return NextResponse.json({ error: "Voce so pode consultar o proprio WhatsApp pessoal." }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const action = clean(searchParams.get("action"), 40) || "status";
    if (isOfficialWhatsAppProvider(channel.provider)) {
      return NextResponse.json({
        ok: true,
        provider: channel.provider,
        status: "connected",
        message: "Canal oficial Meta usa webhook e token oficial; QR nao se aplica.",
      });
    }

    const provider = getWhatsAppMessagingProvider(channel);
    if (action === "qr") {
      if (!provider.supportsQr || !provider.getQrCode) {
        return NextResponse.json({
          ok: true,
          provider: channel.provider,
          status: "not_configured",
          message: "Este provedor nao oferece pareamento por QR.",
        });
      }
      const getQrCode = provider.getQrCode.bind(provider);
      const prepareQr = async () => {
        if (provider.provision) {
          const webhookUrl = new URL("/api/webhooks/whatsapp", getAppBaseUrl(req)).toString();
          await provider.provision({ webhookUrl });
        }
        const result = await getQrCode();
        return { result, channelUpdate: {
          connectionStatus: result.status === "connected" ? "ready" : result.status === "error" ? "error" : "auth_pending",
          lastSyncAt: FieldValue.serverTimestamp(),
          lastError: result.status === "error" ? clean(result.payload.error || result.payload.message, 500) : "",
          updatedAt: FieldValue.serverTimestamp(),
        } };
      };

      if (isEvolutionWhatsAppProvider(channel.provider)) {
        const { status, qr, payload } = await pairEvolutionSession(channel, prepareQr);
        return NextResponse.json({ ok: true, provider: channel.provider, status, qr, payload });
      }

      const { result: { status, qr, payload }, channelUpdate } = await prepareQr();
      await adminDb.collection("tenant_channels").doc(channel.id).set(channelUpdate, { merge: true });
      return NextResponse.json({ ok: true, provider: channel.provider, status, qr, payload });
    }

    if (!provider.getSession) {
      return NextResponse.json({
        ok: true,
        provider: channel.provider,
        status: "not_configured",
        message: "Este provedor nao oferece consulta de sessao.",
      });
    }

    let session;
    try {
      session = await provider.getSession();
    } catch (error) {
      if (!isEvolutionWhatsAppProvider(channel.provider)) throw error;
      const message = "Não foi possível consultar a conexão do WhatsApp agora. Atualize o status para tentar novamente.";
      const applied = await persistWhatsAppChannelHealth(channelSnapshot, { connectionStatus: "degraded", lastError: message,
        lastHealthCheckAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      if (!applied) return sessionChanged();
      return NextResponse.json({ ok: false, provider: channel.provider, status: "unavailable", message }, { status: 503 });
    }

    const { status, payload } = session;
    const applied = await persistWhatsAppChannelHealth(channelSnapshot, {
      connectionStatus: status === "connected" ? "ready" : status === "error" ? "error" : "degraded",
      lastSyncAt: FieldValue.serverTimestamp(), lastHealthCheckAt: FieldValue.serverTimestamp(),
      lastError: status === "error" ? clean(payload.error || payload.message, 500) : "",
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (!applied) return sessionChanged();

    return NextResponse.json({ ok: true, provider: channel.provider, status, payload });
  } catch (error) {
    if (error instanceof EvolutionPairingError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }

    console.error("Erro ao consultar sessao WhatsApp:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Falha ao consultar sessao WhatsApp." },
      { status: 500 }
    );
  }
}
