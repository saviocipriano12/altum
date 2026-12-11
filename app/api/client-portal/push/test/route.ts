import { NextResponse } from "next/server";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import {
  consumePortalPushTestQuota,
  hasPortalPushSubscriptionForTenantUser,
  sendCriticalPushToTenantUser,
} from "@/app/lib/server/client-portal-push";
import { isWebPushEnabled } from "@/app/lib/server/web-push";

export async function POST(req: Request) {
  try {
    if (!isWebPushEnabled()) {
      return NextResponse.json(
        { error: "Push nao configurado no servidor." },
        { status: 503 }
      );
    }

    const params = new URL(req.url).searchParams;
    const portalUser = await requirePortalRequestUser(req, { tenantId: params.get("tenantId") || undefined });
    const browserIds = params.getAll("browserSubscriptionId");
    const browserSubscriptionId = browserIds[0];
    const headers = { "Cache-Control": "private, no-store" };
    const browserUnavailable = { error: "A inscrição deste navegador mudou ou não está disponível." };
    if (browserIds.length > 1 || (browserSubscriptionId !== undefined && !/^[a-f0-9]{64}$/.test(browserSubscriptionId))) {
      return NextResponse.json({ error: "Inscrição do navegador inválida." }, { status: 400, headers });
    }
    if (browserSubscriptionId && !await hasPortalPushSubscriptionForTenantUser(portalUser.tenantId, portalUser.uid, browserSubscriptionId)) {
      return NextResponse.json(browserUnavailable, { status: 404, headers });
    }
    const quota = await consumePortalPushTestQuota({
      tenantId: portalUser.tenantId,
      uid: portalUser.uid,
      cooldownMs: 60_000,
    });

    if (!quota.allowed) {
      return NextResponse.json(
        {
          error: `Aguarde ${quota.retryAfterSeconds}s para testar push novamente.`,
          retryAfterSeconds: quota.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            ...headers,
            "Retry-After": String(quota.retryAfterSeconds),
          },
        }
      );
    }

    const result = await sendCriticalPushToTenantUser({
      tenantId: portalUser.tenantId,
      uid: portalUser.uid,
      subscriptionId: browserSubscriptionId,
      title: "Teste de alerta da Cyprian",
      body: "Este dispositivo recebeu o alerta de teste.",
      tag: "push_test",
      url: "/cliente/painel",
      ttl: 60,
    });
    if (browserSubscriptionId && result.sent + result.failed === 0) {
      return NextResponse.json(browserUnavailable, { status: 404, headers });
    }

    return NextResponse.json({
      ok: true,
      tenantId: portalUser.tenantId,
      result,
    }, { headers });
  } catch (error) {
    if (error instanceof PortalAuthError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("Erro ao enviar push de teste do portal:", error);
    return NextResponse.json(
      { error: "Falha ao enviar push de teste." },
      { status: 500 }
    );
  }
}
