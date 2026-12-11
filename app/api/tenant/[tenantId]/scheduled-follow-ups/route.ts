import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { listScheduledFollowUps } from "@/lib/server/crm/scheduled-follow-up-agenda";
import { ScheduledFollowUpError } from "@/lib/server/crm/scheduled-follow-up";
import { TenantAccessError } from "@/lib/server/tenant";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(req: Request, { params }: { params: Promise<{ tenantId: string }> }) {
  try {
    const [user, { tenantId }] = await Promise.all([requireRequestUser(req), params]);
    const search = new URL(req.url).searchParams;
    const view = search.get("view") ?? "open";
    if (!commercialRecordId(tenantId) || (view !== "open" && view !== "history")) {
      return json({ error: "Seleção de retornos inválida." }, 400);
    }
    return json(await listScheduledFollowUps({ tenantId, userId: user.uid, view, cursor: search.get("cursor") }));
  } catch (error) {
    if (error instanceof RouteAuthError || error instanceof ScheduledFollowUpError) return json({ error: error.message }, error.status);
    if (error instanceof TenantAccessError) return json({ error: "Esta conta precisa de acesso à área de Conversas e ao CRM." }, 403);
    console.error("Scheduled follow-up agenda request failed", error instanceof Error ? error.name : "unknown_error");
    return json({ error: "Não foi possível carregar as mensagens programadas. Tente novamente." }, 502);
  }
}
