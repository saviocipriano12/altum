import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { CommercialCrmFieldReviewError, correctCommercialCrmField,
  listCommercialCrmFieldRevisions } from "@/lib/server/commercial-os/crm-field-review";
import { TenantAccessError } from "@/lib/server/tenant";

type Context = { params: Promise<{ tenantId: string; leadId: string }> };

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() &&
    !value.includes("/") && value !== "." && value !== "..";
}

async function scopeFor(req: Request, { params }: Context) {
  const user = await requireRequestUser(req);
  const { tenantId, leadId } = await params;
  const query = new URL(req.url).searchParams;
  const caseId = query.get("caseId"), key = query.get("key");
  if (!validId(tenantId) || !validId(leadId) || !validId(caseId) || !key || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(key)) {
    throw new CommercialCrmFieldReviewError(400, "Confira o campo selecionado na ficha.");
  }
  return { tenantId, leadId, caseId, key, userId: user.uid, userName: user.name };
}

function errorResponse(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof CommercialCrmFieldReviewError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
  }
  console.error("Falha ao acessar dado da conversa", error);
  return NextResponse.json({ error: "Não foi possível acessar este dado da conversa." }, { status: 500 });
}

export async function GET(req: Request, context: Context) {
  try {
    return NextResponse.json(await listCommercialCrmFieldRevisions(await scopeFor(req, context)),
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: Request, context: Context) {
  try {
    const scope = await scopeFor(req, context);
    const body = await req.json().catch(() => null);
    const value = typeof body?.value === "string" ? body.value.trim() : null;
    if (value === null || value.length > 400 || typeof body.requestId !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.requestId) ||
        !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1) {
      throw new CommercialCrmFieldReviewError(400, "Informe um valor de até 400 caracteres e tente novamente.");
    }
    return NextResponse.json(await correctCommercialCrmField({ ...scope, value, requestId: body.requestId,
      expectedRevision: body.expectedRevision }));
  } catch (error) {
    return errorResponse(error);
  }
}
