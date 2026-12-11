import {NextResponse} from "next/server";
import {commercialRecordId} from "@/lib/client-commercial-navigation";
import {requireRequestUser, RouteAuthError} from "@/app/lib/server/route-auth";
import {TenantAccessError} from "@/lib/server/tenant";
import {cancelScheduledFollowUp, readScheduledFollowUp, ScheduledFollowUpError, scheduleCommercialFollowUp} from "@/lib/server/crm/scheduled-follow-up";

type Scope = {params: Promise<{tenantId: string; chatId: string}>};

async function authorize(req: Request, {params}: Scope) {
  const [user, {tenantId, chatId}] = await Promise.all([requireRequestUser(req), params]);
  if (!commercialRecordId(tenantId) || !commercialRecordId(chatId)) throw new ScheduledFollowUpError("Conversa inválida.", 400);
  return {tenantId, chatId, userId: user.uid, userName: user.name};
}

function json(result: unknown, status = 200) {
  return NextResponse.json(result, {status, headers: {"Cache-Control": "private, no-store"}});
}

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof ScheduledFollowUpError) return json({error: error.message}, error.status);
  if (error instanceof TenantAccessError) return json({error: "Você precisa ter acesso à conversa e ao CRM."}, 403);
  console.error("Scheduled follow-up request failed", error instanceof Error ? error.name : "unknown_error");
  return json({error: "Não foi possível carregar o retorno. Tente novamente."}, 502);
}

export async function GET(req: Request, scope: Scope) {
  try {
    return json(await readScheduledFollowUp(await authorize(req, scope)));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request, scope: Scope) {
  try {
    const auth = await authorize(req, scope);
    const body = await req.json().catch(() => null);
    const schedule = await scheduleCommercialFollowUp({...auth, hours: body?.hours, text: body?.text, templateId: body?.templateId});
    return json({schedule});
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(req: Request, scope: Scope) {
  try {
    const auth = await authorize(req, scope);
    const search = new URL(req.url).searchParams;
    return json({schedule: await cancelScheduledFollowUp({...auth, id: search.get("id") || "", revision: search.get("revision")})});
  } catch (error) {
    return failure(error);
  }
}
