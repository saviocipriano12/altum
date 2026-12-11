import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { isSupportReference, redactSupportText, SUPPORT_TEAM_REPLY_LIMIT } from "@/lib/client-support";
import { listTeamSupportRequests, publishTeamSupportReply, readSupportJson, readTeamSupportCase, SupportDeliveryError } from "@/lib/server/client-support-request";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

async function handle(req: Request) {
  try {
    const actor = await requireRequestUser(req, { roles: ["agency_admin"] });
    const params = new URL(req.url).searchParams;
    const reference = params.get("protocolo");
    const publish = req.method === "POST";
    await assertPublicRateLimit(req, {
      scope: publish ? "support-team-publish" : "support-team-read", subject: actor.uid,
      limit: publish ? 20 : 60, windowMs: 60_000,
    });
    if (!publish && reference === null) return NextResponse.json(await listTeamSupportRequests(params.get("cursor")), { headers });
    if (!isSupportReference(reference)) throw new SupportDeliveryError(404, "Pedido de suporte não encontrado.");
    if (!publish) return NextResponse.json(await readTeamSupportCase(reference, params.get("updateCursor")), { headers });

    const body = await readSupportJson(req, 16_384) as { replyId?: unknown; summary?: unknown } | null;
    const summary = typeof body?.summary === "string" ? body.summary.trim() : "";
    if (!summary || summary.length > SUPPORT_TEAM_REPLY_LIMIT) {
      throw new SupportDeliveryError(400, "Escreva uma resposta de até 2.400 caracteres.");
    }
    if (typeof body?.replyId !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(body.replyId)) {
      throw new SupportDeliveryError(400, "Atualize o pedido antes de enviar a resposta.");
    }
    const reply = await publishTeamSupportReply(reference, actor.uid, body.replyId, redactSupportText(summary));
    return NextResponse.json({ reply }, { headers });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.status === 401 ? "Entre na sua conta para abrir o pedido." : "Seu acesso ao pedido não foi autorizado." }, { status: error.status, headers });
    }
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json({ error: "Espere um momento antes de tentar de novo." }, { status: 429,
        headers: { ...headers, "Retry-After": String(error.retryAfterSeconds) } });
    }
    if (error instanceof SupportDeliveryError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error("Falha no painel da equipe de suporte da Cyprian.", error instanceof Error ? error.name : "");
    return NextResponse.json({ error: "Não foi possível confirmar a operação agora. Tente novamente." }, { status: 500, headers });
  }
}

export const GET = handle;
export const POST = handle;
