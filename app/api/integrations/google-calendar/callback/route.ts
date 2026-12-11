import {type NextRequest, NextResponse} from "next/server";
import {getAppBaseUrl} from "@/app/lib/server/integration-oauth";
import {calendarCallbackPath, calendarOAuthCookie, calendarSettingsPath, finishGoogleCalendar,
  GoogleCalendarError, readCalendarOAuthBrowser} from "@/lib/server/crm/google-calendar";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const browser = readCalendarOAuthBrowser(req.cookies.get(calendarOAuthCookie)?.value, params.get("state"));
  const destination = new URL(calendarSettingsPath, getAppBaseUrl(req));
  let result = "expired";
  if (browser) {
    const code = params.get("code");
    destination.searchParams.set("tenantId", browser.tenantId);
    if (params.get("error") === "access_denied") result = "canceled";
    else if (code && code.length <= 4096 && !params.has("error")) {
      try { await finishGoogleCalendar(req, browser, code); result = "authorized"; }
      catch (error) {
        result = error instanceof GoogleCalendarError && error.code === "permissions_required" ? "permissions" : "failed";
      }
    }
  }
  destination.searchParams.set("calendarResult", result);
  const response = NextResponse.redirect(destination, {headers: {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}});
  if (browser) response.cookies.set(calendarOAuthCookie, "", {httpOnly: true, sameSite: "lax",
    secure: destination.protocol === "https:", maxAge: 0, path: calendarCallbackPath});
  return response;
}
