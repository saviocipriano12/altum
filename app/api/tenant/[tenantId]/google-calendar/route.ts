import {NextResponse} from "next/server";
import {requireRequestUser, RouteAuthError} from "@/app/lib/server/route-auth";
import {assertTenantAccess, assertTenantCapability, TenantAccessError} from "@/lib/server/tenant";
import {assertTenantModule} from "@/lib/server/tenant-entitlements";
import {appointmentDateIso} from "@/lib/server/crm/appointment-mutation";
import {calendarCallbackPath, calendarOAuthCookie, calendarOAuthLifetime, checkGoogleCalendar,
  disconnectGoogleCalendar, GoogleCalendarError, listGoogleCalendars, readGoogleCalendarConnection,
  selectGoogleCalendar, setGoogleCalendarAutomation, startGoogleCalendar} from "@/lib/server/crm/google-calendar";

type Context = {params: Promise<{tenantId: string}>};

async function authorize(req: Request, {params}: Context, operation: "read" | "check" | "manage") {
  const user = await requireRequestUser(req);
  const {tenantId} = await params;
  const membership = await assertTenantAccess(user.uid, tenantId);
  await assertTenantModule(tenantId, "crm");
  if (operation === "manage") assertTenantCapability(membership, "manage_channels");
  if (operation === "check") assertTenantCapability(membership, "edit_leads");
  if (operation === "read") {
    // Allow either the calendar settings or the appointment form to read the display state.
    try { assertTenantCapability(membership, "edit_leads"); }
    catch (error) {
      if (!(error instanceof TenantAccessError)) throw error;
      assertTenantCapability(membership, "manage_channels");
    }
  }
  return {tenantId, userId: user.uid};
}

function json(data: object, status = 200) {
  return NextResponse.json(data, {status, headers: {"Cache-Control": "private, no-store"}});
}

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof GoogleCalendarError) return json({code: error.code, error: error.message}, error.status);
  if (error instanceof TenantAccessError) return json({code: error.code, error: "Você não tem acesso a esta ação da agenda."}, 403);
  console.error("Google Calendar request failed", error instanceof Error ? error.name : "unknown_error");
  return json({error: "Não foi possível acessar o Google Calendar. Tente novamente."}, 500);
}

export async function GET(req: Request, context: Context) {
  try {
    const {tenantId} = await authorize(req, context, "read");
    return json(await readGoogleCalendarConnection(req, tenantId));
  } catch (error) { return failure(error); }
}

export async function POST(req: Request, context: Context) {
  try {
    const body = await req.json().catch(() => null);
    const action = body?.action;
    const {tenantId, userId} = await authorize(req, context, action === "check" ? "check" : "manage");
    if (action === "connect") {
      const {url, cookie} = await startGoogleCalendar(req, tenantId, userId, body.publishEvents === true);
      const response = json({url});
      const callback = new URL(new URL(url).searchParams.get("redirect_uri")!);
      response.cookies.set(calendarOAuthCookie, cookie, {httpOnly: true, sameSite: "lax",
        secure: callback.protocol === "https:", maxAge: calendarOAuthLifetime, path: calendarCallbackPath});
      return response;
    }
    if (action === "list") {
      const page = typeof body.page === "string" && body.page.length <= 2048 ? body.page : undefined;
      return json(await listGoogleCalendars(req, tenantId, page));
    }
    if (action === "select" && typeof body.calendarId === "string" && body.calendarId.trim() && body.calendarId.length <= 1024) {
      await selectGoogleCalendar(req, tenantId, userId, body.calendarId);
      return json(await readGoogleCalendarConnection(req, tenantId));
    }
    if ((action === "auto-sync" || action === "auto-publish" || action === "ai-booking") && typeof body.enabled === "boolean") {
      await setGoogleCalendarAutomation(tenantId, userId, body.enabled, action === "auto-publish" ? "publish" : action === "ai-booking" ? "ai_booking" : "update");
      return json(await readGoogleCalendarConnection(req, tenantId));
    }
    if (action === "check") {
      const startAt = appointmentDateIso(body.startAt), endAt = appointmentDateIso(body.endAt);
      const duration = startAt && endAt ? Date.parse(endAt) - Date.parse(startAt) : 0;
      if (startAt && endAt && duration > 0 && duration <= 86_400_000) {
        return json(await checkGoogleCalendar(req, tenantId, startAt, endAt));
      }
      return json({error: "Informe um horário válido para consultar a disponibilidade."}, 400);
    }
    return json({error: "Escolha uma ação válida para o Google Calendar."}, 400);
  } catch (error) { return failure(error); }
}

export async function DELETE(req: Request, context: Context) {
  try {
    const {tenantId, userId} = await authorize(req, context, "manage");
    await disconnectGoogleCalendar(tenantId, userId);
    return json(await readGoogleCalendarConnection(req, tenantId));
  } catch (error) { return failure(error); }
}
