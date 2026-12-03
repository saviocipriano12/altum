import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { findPostSaleConversation, PostSaleConversationError } from "@/lib/server/commerce/shopify-post-sale-conversation";
import { TenantAccessError } from "@/lib/server/tenant";

export async function GET(req: Request, { params }: { params: Promise<{ tenantId: string; taskId: string }> }) {
  try {
    const [user, { tenantId, taskId }] = await Promise.all([requireRequestUser(req), params]);
    const chatId = new URL(req.url).searchParams.get("chatId") ?? undefined;
    const result = await findPostSaleConversation({ tenantId, taskId, userId: user.uid, chatId });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof RouteAuthError || error instanceof PostSaleConversationError || error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message }, { status: error instanceof TenantAccessError ? 403 : error.status });
    }
    console.error("Erro ao consultar conversa do retorno pós-entrega:", error);
    return NextResponse.json({ error: "Não foi possível consultar a conversa agora." }, { status: 500 });
  }
}
