import "server-only";
import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { CAMPAIGN_RANGES, campaignOperatorRange, sameCampaignAccount, type CampaignRange } from "@/lib/client-campaign-coverage";

export const OPERATOR_REPORT_WINDOWS = "growth_operator_report_windows";
type OperatorCollection = "google_ads_operator_reports" | "meta_ads_operator_reports";
type StoredReport = {
  tenantId: string;
  channelId: string;
  accountId: string;
  report: { accountId: string; from: string; to: string };
  generatedAt: unknown;
};
type Account = { id: string; accountId: string };

export function operatorReportWindowId(collection: OperatorCollection, tenantId: string, channelId: string, range: CampaignRange) {
  return createHash("sha256").update(JSON.stringify([collection, tenantId, channelId, range])).digest("hex");
}

function windowRef(collection: OperatorCollection, tenantId: string, channelId: string, range: CampaignRange) {
  return adminDb.collection(OPERATOR_REPORT_WINDOWS).doc(operatorReportWindowId(collection, tenantId, channelId, range));
}

function reportRange(report: StoredReport["report"] | undefined) {
  if (!report || !/^\d{4}-\d{2}-\d{2}$/.test(report.from) || !/^\d{4}-\d{2}-\d{2}$/.test(report.to)) return undefined;
  const start = Date.parse(report.from);
  const end = Date.parse(report.to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (new Date(start).toISOString().slice(0, 10) !== report.from || new Date(end).toISOString().slice(0, 10) !== report.to) return undefined;
  const days = (end - start) / 86_400_000 + 1;
  return CAMPAIGN_RANGES.find(range => range === days);
}

function generatedAt(data: StoredReport) {
  return data.generatedAt instanceof Timestamp ? data.generatedAt.toDate().toISOString() : null;
}

function matchesAccount(collection: OperatorCollection, data: StoredReport | undefined, tenantId: string, account: Account): data is StoredReport {
  const provider = collection === "meta_ads_operator_reports" ? "meta-ads" : "google-ads";
  return data?.tenantId === tenantId && data.channelId === account.id
    && sameCampaignAccount(provider, account.accountId, data.report?.accountId);
}

export async function readOperatorReports(collection: OperatorCollection, tenantId: string, accounts: Account[], params: URLSearchParams) {
  const rangeDays = params.has("rangeDays") ? campaignOperatorRange(params.get("rangeDays")) : undefined;
  const coverage = params.get("view") === "coverage";
  const fields = ["tenantId", "channelId", "generatedAt", "report.accountId", "report.from", "report.to", "report.currency", "report.totals.spend"];
  const query = adminDb.collection(collection).where("tenantId", "==", tenantId).limit(30);
  const refs = rangeDays ? accounts.map(account => windowRef(collection, tenantId, account.id, rangeDays)) : [];
  const [latest, archived] = await Promise.all([
    (coverage ? query.select(...fields) : query).get(),
    refs.length ? adminDb.getAll(...refs, ...(coverage ? [{ fieldMask: fields }] : [])) : [],
  ]);
  const rows = latest.docs.map(doc => ({ id: doc.id, data: doc.data() as StoredReport }))
    .sort((a, b) => (generatedAt(b.data) || "").localeCompare(generatedAt(a.data) || ""));
  if (!rangeDays) {
    return { reports: rows.map(({ id, data }) => ({ id, channelId: data.channelId, generatedAt: generatedAt(data), report: data.report || null })) };
  }

  const reports = accounts.flatMap((account, index) => {
    const current = rows.find(({ data }) => matchesAccount(collection, data, tenantId, account));
    const saved = archived[index]?.data() as StoredReport | undefined;
    const validSaved = matchesAccount(collection, saved, tenantId, account) && reportRange(saved.report) === rangeDays;
    const currentMatches = current && reportRange(current.data.report) === rangeDays;
    const useSaved = validSaved && (!currentMatches || saved.report.to > current.data.report.to ||
      (saved.report.to === current.data.report.to && (generatedAt(saved) || "") > (generatedAt(current.data) || "")));
    if (useSaved) {
      return [{ id: archived[index].id, channelId: account.id, generatedAt: generatedAt(saved), report: saved.report, isLatest: false }];
    }
    return current ? [{ id: current.id, channelId: account.id, generatedAt: generatedAt(current.data), report: current.data.report, isLatest: true }] : [];
  });
  return { rangeDays, reports };
}

/** Keep the last snapshot for each supported period and publish the action reference atomically. */
export async function persistOperatorReport(channel: DocumentSnapshot, collection: OperatorCollection, reportId: string,
  data: StoredReport & Record<string, unknown>, markConnected = true) {
  const latest = adminDb.collection(collection).doc(reportId);
  await adminDb.runTransaction(async transaction => {
    const [current, previous] = await transaction.getAll(channel.ref, latest);
    if (!current.exists || !channel.updateTime || !current.updateTime?.isEqual(channel.updateTime)) {
      throw new RouteAuthError(409, "connection_changed", "A conexão mudou durante a consulta. Atualize a conta novamente.");
    }

    const prior = previous.data() as StoredReport | undefined;
    const account = { id: data.channelId, accountId: data.accountId };
    const priorMatches = matchesAccount(collection, prior, data.tenantId, account);
    const candidates = new Map<CampaignRange, StoredReport>();
    const priorRange = priorMatches ? reportRange(prior.report) : undefined;
    if (priorRange && priorMatches) candidates.set(priorRange, prior);
    const selectedRange = reportRange(data.report);
    const publishLatest = !priorMatches || typeof prior.report.to !== "string" || prior.report.to <= data.report.to;
    if (selectedRange && (selectedRange !== priorRange || publishLatest)) candidates.set(selectedRange, data);

    const windows = [...candidates].map(([range, candidate]) => ({
      range, candidate, ref: windowRef(collection, data.tenantId, data.channelId, range),
    }));
    const existing = windows.length ? await transaction.getAll(...windows.map(({ ref }) => ref)) : [];
    for (const [index, { range, ref, candidate }] of windows.entries()) {
      const saved = existing[index]?.data() as StoredReport | undefined;
      if (matchesAccount(collection, saved, data.tenantId, account) && reportRange(saved.report) === range &&
          (saved.report.to > candidate.report.to ||
            (saved.report.to === candidate.report.to && candidate !== data && (generatedAt(saved) || "") >= (generatedAt(candidate) || "")))) continue;
      transaction.set(ref, candidate);
    }
    if (publishLatest) transaction.set(latest, data, { merge: true });
    if (markConnected) {
      transaction.set(channel.ref, { lastSyncAt: FieldValue.serverTimestamp(), connectionStatus: "ready", lastError: "", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
  });
}
