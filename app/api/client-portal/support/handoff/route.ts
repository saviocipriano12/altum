import { NextResponse } from "next/server";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import { readSupportChargeReference, redactSupportText, SUPPORT_HANDOFF_LIMIT } from "@/lib/client-support";
import { verifiedSupportCharge } from "@/lib/server/client-support-commercial-billing";
import { listSupportRequests, listSupportUpdates, prepareSupportRequest, readSupportJson, retrySupportRequest, sendSupportUpdate,
  SupportDeliveryError } from "@/lib/server/client-support-request";
import { PublicRateLimitError } from "@/lib/server/public-abuse";

export const runtime = "nodejs";
const HEADERS = { "Cache-Control": "private, no-store" };

function failure(error: unknown, message: string) {
  if (error instanceof PortalAuthError || error instanceof SupportDeliveryError || error instanceof PublicRateLimitError) {
    const status = error instanceof PublicRateLimitError ? 429 : error.status;
    const headers = error instanceof PublicRateLimitError ? { ...HEADERS, "Retry-After": String(error.retryAfterSeconds) } : HEADERS;
    return NextResponse.json({ error: error.message }, { status, headers });
  }
  console.error("Falha no atendimento da Cyprian:", error instanceof Error ? error.name : "erro inesperado");
  return NextResponse.json({ error: message }, { status: 500, headers: HEADERS });
}

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const tenantId = params.get("tenantId")?.trim();
    if (!tenantId) return NextResponse.json({ error: "Selecione a empresa para continuar." }, { status: 400, headers: HEADERS });
    const user = await requirePortalRequestUser(req, { tenantId });
    const reference = params.get("reference");
    if (reference !== null) {
      return NextResponse.json(await listSupportUpdates(user, reference, params.get("updateCursor"), params.get("reply")), { headers: HEADERS });
    }
    return NextResponse.json(await listSupportRequests(user, params.get("cursor")), { headers: HEADERS });
  } catch (error) {
    return failure(error, "Não foi possível consultar seus pedidos agora.");
  }
}

export async function POST(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const tenantId = params.get("tenantId")?.trim();
    if (!tenantId) return NextResponse.json({ error: "Selecione a empresa para continuar." }, { status: 400, headers: HEADERS });
    const user = await requirePortalRequestUser(req, { tenantId });
    const input = await readSupportJson(req, 8_192) as { summary?: unknown; action?: unknown; charge?: unknown } | null;
    const reference = params.get("reference");
    if (input?.action === "retry") {
      if (!reference || input.summary !== undefined || input.charge !== undefined) {
        return NextResponse.json({ error: "Selecione o pedido original para conferir o envio." }, { status: 400, headers: HEADERS });
      }
      return NextResponse.json(await retrySupportRequest(req, user, reference), { headers: HEADERS });
    }
    if (input?.action !== undefined && input.action !== "submit") {
      return NextResponse.json({ error: "Ação indisponível para este pedido." }, { status: 400, headers: HEADERS });
    }
    const summary = typeof input?.summary === "string" ? redactSupportText(input.summary.trim()) : "";
    if (!summary || summary.length > SUPPORT_HANDOFF_LIMIT) {
      return NextResponse.json({ error: "Escreva um resumo de até 1.200 caracteres." }, { status: 400, headers: HEADERS });
    }
    if (reference !== null) {
      if (input?.action !== "submit") {
        return NextResponse.json({ error: "Confirme o envio do complemento." }, { status: 400, headers: HEADERS });
      }
      const update = await sendSupportUpdate(req, user, reference, summary);
      return NextResponse.json({ update }, { headers: HEADERS });
    }
    const requestedCharge = readSupportChargeReference(input?.charge);
    const charge = await verifiedSupportCharge(user, requestedCharge);
    const result = await prepareSupportRequest(req, user, summary, input?.action === "submit", charge);
    return NextResponse.json(result, { headers: HEADERS });
  } catch (error) {
    return failure(error, "Não foi possível registrar o atendimento agora.");
  }
}
