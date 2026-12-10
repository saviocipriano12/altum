import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import {
  assertTenantAccess,
  assertTenantCapability,
  assertTenantRole,
  getTenantCapabilities,
  TenantAccessError,
} from "@/lib/server/tenant";
import { dailyReportPublicError, dailyReportView, generateDailyReport, getDailyReport, getDailyReportHistory, sendDailyReportWhatsApp } from "@/lib/server/daily-report";
import { dailyReportDate } from "@/lib/client-daily-report";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { commercialReportRange } from "@/lib/client-report-summary";

type Body = {
  dateKey?: string;
  send?: boolean;
  dryRun?: boolean;
  expectedReview?: string;
};

const noStore = { "Cache-Control": "private, no-store" };

async function requireDailyReportAccess(req: Request, tenantId: string) {
  const user = await requireRequestUser(req);
  const membership = await assertTenantAccess(user.uid, tenantId);
  await assertTenantModule(tenantId, "reports");
  assertTenantRole(membership, "client_viewer");
  assertTenantCapability(membership, "view_metrics");
  const capabilities = getTenantCapabilities(membership);
  if (!hasTeamWideCommercialAccess({ role: membership.role, capabilities })) {
    throw new RouteAuthError(403, "daily_report_team_access", "O fechamento diário está disponível para quem acompanha os resultados da equipe.");
  }
  return { membership, canSend: capabilities.includes("manage_settings") };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantId: string }> }
) {
  try {
    const { tenantId } = await context.params;
    const { canSend } = await requireDailyReportAccess(req, tenantId);
    const { searchParams } = new URL(req.url);
    if (searchParams.get("view") === "history") {
      const history = await getDailyReportHistory(tenantId, commercialReportRange(searchParams.get("rangeDays")));
      return NextResponse.json({ ok: true, tenantId, ...history }, { headers: noStore });
    }
    const dateKey = dailyReportDate(searchParams.get("dateKey") || searchParams.get("date"));
    if (!dateKey) {
      return NextResponse.json({ error: "Informe dateKey no formato YYYY-MM-DD." }, { status: 400 });
    }

    const existing = await getDailyReport(tenantId, dateKey);
    const report = existing || (searchParams.get("stored") === "1" ? null : await generateDailyReport({ tenantId, dateKey, onlyIfMissing: true }));
    return NextResponse.json({ ok: true, tenantId, report: report ? dailyReportView(report, canSend) : null }, { headers: noStore });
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
    const { tenantId } = await context.params;
    const { membership, canSend } = await requireDailyReportAccess(req, tenantId);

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
    return NextResponse.json({ ok: true, tenantId, report: dailyReportView(report, canSend) }, { headers: noStore });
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
