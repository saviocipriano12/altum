import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runCommercialCaseWorkPass } from "@/lib/server/commercial-os/case-work-queue";
import { runCommercialObservationRepairPass } from "@/lib/server/commercial-os/observation-job";
import { runGlobalCommercialRepairPass } from "@/lib/server/commercial-os/repair-worker";
import { runOfferFulfillmentNoticePass } from "@/lib/server/commercial-os/offer-fulfillment-notice-job";
import { runProposalDeliveryPass } from "@/lib/server/commercial-os/proposal-delivery-job";
import { runProposalOutcomePass } from "@/lib/server/commercial-os/proposal-outcome-review";
import { runProposalQuestionPass } from "@/lib/server/commercial-os/proposal-question-job";
import { runCommercialHandoffNoticePass } from "@/lib/server/commercial-os/handoff-notice";
import { runAutomaticGoogleCalendarPass } from "@/lib/server/crm/google-calendar-appointment";
import { runShopifyPostSalePass } from "@/lib/server/commercial-os/shopify-post-sale";
import { runScheduledCommercialFollowUpPass } from "@/lib/server/crm/scheduled-follow-up";
import { runAutomaticFollowUpCandidatePass } from "@/lib/server/crm/automatic-follow-up-worker";
import { runAppointmentEffectsPass } from "@/lib/server/crm/appointment-effects";

export const maxDuration = 300;

function authorized(req: Request): "missing" | boolean {
  const expected = String(process.env.COMMERCIAL_OS_JOBS_TOKEN || process.env.CRON_SECRET || "").trim();
  if (!expected) return "missing";
  const incoming = String(req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const a = Buffer.from(incoming), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  const access = authorized(req);
  if (access === "missing") return NextResponse.json({ error: "Job token unavailable." }, { status: 503 });
  if (!access) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const raw = new URL(req.url).searchParams.get("limit");
    const limit = raw === null ? 3 : Number(raw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5) throw new Error("invalid_case_work_pass_limit");
    const [humanObservations, googleCalendar, scheduledFollowUps, automaticFollowUps, appointmentEffects] = await Promise.all([
      runCommercialObservationRepairPass({ limit: 10 }).catch((error) => {
        console.error("[commercial-os] observation repair pass failed", error);
        return { status: "failed" as const };
      }),
      runAutomaticGoogleCalendarPass(req, limit).catch((error) => {
        console.error("[commercial-os] Google Calendar sync pass failed", error instanceof Error ? error.name : "unknown_error");
        return { status: "failed" as const };
      }),
      runScheduledCommercialFollowUpPass(limit).catch((error) => {
        console.error("[commercial-os] scheduled follow-up pass failed", error instanceof Error ? error.name : "unknown_error");
        return {status: "failed" as const};
      }),
      runAutomaticFollowUpCandidatePass(limit).catch((error) => {
        console.error("[commercial-os] automatic follow-up preparation failed", error instanceof Error ? error.name : "unknown_error");
        return {status: "failed" as const};
      }),
      runAppointmentEffectsPass(limit).catch((error) => {
        console.error("[commercial-os] appointment effects pass failed", error instanceof Error ? error.name : "unknown_error");
        return {status: "failed" as const};
      }),
    ]);
    // Case work and post-confirmation notices both advance case versions, so they are intentionally serialized.
    const caseWork = await runCommercialCaseWorkPass({ limit });
    const fulfillmentNotices = await runOfferFulfillmentNoticePass({
      limit: Math.min(10, Math.max(1, limit)),
    });
    const proposalDeliveries = await runProposalDeliveryPass({
      limit: Math.min(10, Math.max(1, limit)),
    });
    const proposalOutcomes = await runProposalOutcomePass({
      limit: Math.min(10, Math.max(1, limit)),
    });
    const proposalQuestions = await runProposalQuestionPass(Math.min(10, Math.max(1, limit)));
    const [repairs, handoffNotices, shopifyPostSale] = await Promise.all([
      runGlobalCommercialRepairPass({ limit: 20 }),
      runCommercialHandoffNoticePass(),
      runShopifyPostSalePass({ limit }).catch((error) => {
        console.error("[commercial-os] Shopify post-sale pass failed", error);
        return { status: "failed" as const };
      }),
    ]);
    return NextResponse.json({ ok: true, ...caseWork, fulfillmentNotices, proposalDeliveries, proposalOutcomes,
      proposalQuestions, humanObservations, repairs, handoffNotices, shopifyPostSale, googleCalendar, scheduledFollowUps, automaticFollowUps, appointmentEffects });
  } catch (error) {
    console.error("[commercial-os] case work pass failed", error);
    return NextResponse.json({ error: "Case work pass failed." }, { status: 500 });
  }
}

export async function POST(req: Request) { return GET(req); }
