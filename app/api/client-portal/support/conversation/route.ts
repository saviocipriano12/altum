import { NextResponse } from "next/server";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { reopenSupportConversation } from "@/lib/server/client-support-conversation";
import { readSupportJson } from "@/lib/server/client-support-request";
import { TenantAccessError } from "@/lib/server/tenant";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  try {
    const tenantId = new URL(request.url).searchParams.get("tenantId")?.trim();
    if (!tenantId) return NextResponse.json({ error: "Selecione a empresa para continuar." }, { status: 400, headers });
    const user = await requirePortalRequestUser(request, { tenantId });
    const input = await readSupportJson(request, 2_048) as { conversationId?: unknown; revision?: unknown } | null;
    const conversationId = commercialRecordId(input?.conversationId);
    if (!conversationId || typeof input?.revision !== "string" || !/^\d{1,12}:\d{1,9}$/.test(input.revision)) {
      return NextResponse.json({ error: "Confira a situação da conversa antes de reabrir." }, { status: 400, headers });
    }
    const result = await reopenSupportConversation(user, conversationId, input.revision);
    if (result === "changed") {
      return NextResponse.json({ error: "A conversa mudou desde a consulta. Confira novamente antes de reabrir." }, { status: 409, headers });
    }
    return NextResponse.json({ tenantId: user.tenantId, conversationId, result }, { headers });
  } catch (error) {
    if (error instanceof PortalAuthError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: "Esta conversa deixou de estar disponível para seu atendimento." }, { status: 403, headers });
    }
    console.error("Falha ao reabrir conversa pelo suporte:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json({ error: "Não consegui confirmar se o atendimento foi reaberto. Confira novamente." }, { status: 500, headers });
  }
}
