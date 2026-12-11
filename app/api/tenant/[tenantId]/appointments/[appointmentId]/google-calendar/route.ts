import {NextResponse} from "next/server";
import {requireRequestUser, RouteAuthError} from "@/app/lib/server/route-auth";
import {assertTenantAccess, assertTenantCapability, TenantAccessError} from "@/lib/server/tenant";
import {assertTenantModule} from "@/lib/server/tenant-entitlements";
import {readAppointmentGoogleCalendar, syncAppointmentGoogleCalendar} from "@/lib/server/crm/google-calendar-appointment";
import {GoogleCalendarError} from "@/lib/server/crm/google-calendar";

type Context = {params: Promise<{tenantId: string; appointmentId: string}>};

async function access(req: Request, context: Context) {
  const user = await requireRequestUser(req);
  const ids = await context.params;
  if (!/^[^/\s]{1,240}$/.test(ids.appointmentId)) throw new GoogleCalendarError("invalid_appointment", 400, "Reunião inválida.");
  const membership = await assertTenantAccess(user.uid, ids.tenantId);
  assertTenantCapability(membership, "edit_leads");
  await assertTenantModule(ids.tenantId, "crm");
  return {input: {...ids, userId: user.uid}, membership};
}

function json(data: object, status = 200) {
  return NextResponse.json(data, {status, headers: {"Cache-Control": "private, no-store"}});
}

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof GoogleCalendarError) return json({code: error.code, error: error.message}, error.status);
  if (error instanceof TenantAccessError) return json({code: error.code, error: "Você não tem acesso a esta reunião."}, 403);
  console.error("Google Calendar appointment request failed", error instanceof Error ? error.name : "unknown_error");
  return json({error: "Não foi possível sincronizar a reunião. Tente novamente."}, 500);
}

export async function GET(req: Request, context: Context) {
  try {
    const {input, membership} = await access(req, context);
    return json(await readAppointmentGoogleCalendar(input, membership));
  } catch (error) { return failure(error); }
}

export async function POST(req: Request, context: Context) {
  try {
    const {input, membership} = await access(req, context);
    const body = await req.json().catch(() => null);
    if (typeof body?.proof !== "string" || !/^[a-f0-9]{64}$/.test(body.proof)) {
      return json({error: "Confira os dados da reunião antes de sincronizar."}, 400);
    }
    return json(await syncAppointmentGoogleCalendar(req, input, membership, body.proof));
  } catch (error) { return failure(error); }
}
