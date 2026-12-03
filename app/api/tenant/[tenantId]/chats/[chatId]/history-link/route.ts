import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { TenantAccessError } from "@/lib/server/tenant";
import { changeHistoryChatLink, HistoryLinkError } from "@/lib/server/commercial-os/history-contact-authority";

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() &&
    !value.includes("/") && value !== "." && value !== "..";
}

export async function POST(req: Request, { params }: { params: Promise<{ tenantId: string; chatId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await params;
    const body = await req.json().catch(() => null);
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!validId(tenantId) || !validId(chatId) || !validId(body?.otherChatId) ||
        (body.operation !== "verify" && body.operation !== "revoke") ||
        typeof body.requestId !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(body.requestId) ||
        reason.length > 300 || body.operation === "verify" && (!reason || body.confirmed !== true)) {
      throw new HistoryLinkError(400, "Informe a outra conversa e registre como a identidade foi confirmada.");
    }
    return NextResponse.json(await changeHistoryChatLink({ tenantId, chatId, userId: user.uid,
      otherChatId: body.otherChatId, operation: body.operation, requestId: body.requestId, reason }));
  } catch (error) {
    if (error instanceof RouteAuthError || error instanceof HistoryLinkError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("Falha ao atualizar vínculo do histórico", error);
    return NextResponse.json({ error: "Não foi possível atualizar o vínculo entre conversas." }, { status: 500 });
  }
}
