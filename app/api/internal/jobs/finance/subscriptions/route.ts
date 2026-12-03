import { randomUUID, timingSafeEqual } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { reconcilePlatformSubscriptions } from "@/lib/server/subscription-reconciliation";
import { deliverSubscriptionReceipts } from "@/lib/server/subscription-notifications";
import { adminDb } from "@/app/lib/server/firebase-admin";

export const maxDuration = 300;
const LOCK_TTL_MS = 360_000;
export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET || process.env.CONTRACT_BILLING_JOBS_TOKEN;
  if (!expected) return NextResponse.json({ error: "Job nao configurado." }, { status: 503 });
  const incoming = (req.headers.get("authorization") || "").replace(/^Bearer /i, "");
  const a = Buffer.from(incoming), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ error: "Nao autorizado." }, { status: 401 });
  const lock = adminDb.collection("internal_job_locks").doc("subscription_reconciliation");
  const runId = randomUUID();
  const acquired = await adminDb.runTransaction(async (tx) => {
    const data = (await tx.get(lock)).data();
    const now = Date.now();
    if (Number(data?.until) > now) return false;
    tx.set(lock, { runId, until: now + LOCK_TTL_MS });
    return true;
  });
  if (!acquired) return NextResponse.json({ skipped: true });
  try { return NextResponse.json({ ok: true, ...await reconcilePlatformSubscriptions(), receipts: await deliverSubscriptionReceipts() }); }
  catch { return NextResponse.json({ error: "Falha na conciliacao." }, { status: 500 }); }
  finally {
    await adminDb.runTransaction(async tx => {
      const current = await tx.get(lock);
      if (current.get("runId") !== runId) return;
      tx.update(lock, { until: 0, runId: FieldValue.delete() });
    }).catch(() => { console.error("Falha ao liberar a reserva da conciliação de assinaturas."); });
  }
}
