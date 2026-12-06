import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import {
  assertTenantAccess,
  assertTenantCapability,
  assertTenantRole,
  getTenantCapabilities,
  TenantAccessError,
} from "@/lib/server/tenant";
import { dailyReportPublicError, dailyReportView, generateDailyReport, getDailyReport, sendDailyReportWhatsApp } from "@/lib/server/daily-report";
import { dailyReportDate } from "@/lib/client-daily-report";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

type Body = {
  dateKey?: string;
  send?: boolean;
  dryRun?: boolean;
  expectedReview?: string;
};

function readDateKey(req: Request) {
  const { searchParams } = new URL(req.url);
  return dailyReportDate(searchParams.get("dateKey") || searchParams.get("date"));
}

const noStore = { "Cache-Control": "private, no-store" };

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "reports");
    assertTenantRole(membership, "client_viewer");
    assertTenantCapability(membership, "view_metrics");

    const dateKey = readDateKey(req);
    if (!dateKey) {
      return NextResponse.json({ error: "Informe dateKey no formato YYYY-MM-DD." }, { status: 400 });
    }

    const existing = await getDailyReport(tenantId, dateKey);
    const report = existing || await generateDailyReport({ tenantId, dateKey, onlyIfMissing: true });
    return NextResponse.json({ ok: true, tenantId, report: dailyReportView(report, getTenantCapabilities(membership).includes("manage_settings")) }, { headers: noStore });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao carregar fechamento do dia:", error);
    return NextResponse.json({ error: "Falha ao carregar fechamento do dia." }, { status: 500 });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ tenantId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "reports");
    assertTenantCapability(membership, "view_metrics");

    const body = (await req.json().catch(() => ({}))) as Body;
    const dateKey = dailyReportDate(typeof body.dateKey === "string" ? body.dateKey : null);
    if ((body.dateKey !== undefined || body.send) && !dateKey) {
      return NextResponse.json({ error: "Escolha uma data válida para o fechamento." }, { status: 400 });
    }

    if (body.send) {
      assertTenantCapability(membership, "manage_settings");
      if (typeof body.expectedReview !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedReview)) {
        return NextResponse.json({ code: "daily_report_review_required", error: "Confira a prévia antes de enviar." }, { status: 400 });
      }
      const result = await sendDailyReportWhatsApp({
        tenantId,
        dateKey: dateKey ?? undefined,
        forceSend: true,
        expectedReview: body.expectedReview,
        dryRun: body.dryRun === true,
      });
      const reason = "reason" in result ? result.reason : undefined;
      const requiresReview = reason === "daily_report_review_required" || reason === "daily_report_destination_changed" || reason === "daily_report_in_progress";
      const status = requiresReview ? 409 : result.ok ? 200 : 422;
      const { report, ...delivery } = result;
      const error = "error" in delivery && typeof delivery.error === "string" ? delivery.error : undefined;
      return NextResponse.json({ ok: result.ok, tenantId, result: {
        ...delivery, error: dailyReportPublicError(error), report: dailyReportView(report, true),
      } }, { status, headers: noStore });
    }

    const report = await generateDailyReport({ tenantId, dateKey: dateKey ?? undefined });
    return NextResponse.json({ ok: true, tenantId, report: dailyReportView(report, getTenantCapabilities(membership).includes("manage_settings")) }, { headers: noStore });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao gerar fechamento do dia:", error);
    return NextResponse.json({ error: "Falha ao gerar fechamento do dia." }, { status: 500 });
  }
}
