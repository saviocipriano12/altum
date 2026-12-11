import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { CallbackReviewChanged, readCustomerCallbackReview, resolveCustomerCallbackReview } from "@/lib/server/crm/customer-callback-review";
import { TenantAccessError } from "@/lib/server/tenant";

type Context = { params: Promise<{ tenantId: string; chatId: string }> };
const headers = { "Cache-Control": "no-store" };
const valid = (value: unknown): value is string => typeof value === "string" && value === value.trim() &&
  value.length > 0 && value.length <= 240 && !value.includes("/");

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message }, { headers, status: error instanceof RouteAuthError ? error.status : 403 });
  }
  if (error instanceof CallbackReviewChanged) return NextResponse.json({ error: error.message }, { headers, status: 409 });
  console.error("Erro ao revisar retorno solicitado:", error);
  return NextResponse.json({ error: "Não foi possível consultar o retorno." }, { headers, status: 500 });
}

async function scope(request: Request, { params }: Context) {
  const user = await requireRequestUser(request);
  const { tenantId, chatId } = await params;
  if (!valid(tenantId) || !valid(chatId)) throw new RouteAuthError(404, "chat_not_found", "Conversa não encontrada.");
  return { tenantId, chatId, userId: user.uid, userName: user.name };
}

export async function GET(request: Request, context: Context) {
  try {
    const review = await readCustomerCallbackReview(await scope(request, context));
    return NextResponse.json({ review }, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    const actor = await scope(request, context);
    const body = await request.json().catch(() => null);
    const revision = body?.expectedTaskRevision;
    if (!valid(body?.id) || (body.choice !== "confirm" && body.choice !== "dismiss") ||
        !(revision === null || typeof revision === "string" && /^\d+:\d{1,9}$/.test(revision))) {
      return NextResponse.json({ error: "Confira o pedido antes de revisar." }, { headers, status: 400 });
    }
    const result = await resolveCustomerCallbackReview(actor, { id: body.id, choice: body.choice, expectedTaskRevision: revision });
    return NextResponse.json(result, { headers });
  } catch (error) { return failure(error); }
}
