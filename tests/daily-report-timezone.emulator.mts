import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { generateDailyReport } = await import("../lib/server/daily-report.ts");

after(() => adminDb.terminate());

const days = [
  { zone: "America/Manaus", day: "2030-03-06", start: "2030-03-06T04:00:00.000Z",
    tomorrow: "2030-03-07T04:00:00.000Z", lastTomorrow: "2030-03-08T03:59:59.999Z", afterTomorrow: "2030-03-08T04:00:00.000Z" },
  { zone: "America/New_York", day: "2026-03-07", start: "2026-03-07T05:00:00.000Z",
    tomorrow: "2026-03-08T05:00:00.000Z", lastTomorrow: "2026-03-09T03:59:59.999Z", afterTomorrow: "2026-03-09T04:00:00.000Z" },
  { zone: "America/New_York", day: "2026-10-31", start: "2026-10-31T04:00:00.000Z",
    tomorrow: "2026-11-01T04:00:00.000Z", lastTomorrow: "2026-11-02T04:59:59.999Z", afterTomorrow: "2026-11-02T05:00:00.000Z" },
];

for (const { zone, day, start, tomorrow, lastTomorrow, afterTomorrow } of days) {
  test(`the report uses the company date in ${zone} on ${day}`, async () => {
    const tenantId = `qa_report_tz_${randomUUID()}`;
    const previous = new Date(Date.parse(start) - 1);
    const refs: FirebaseFirestore.DocumentReference[] = [];
    const set = (collection: string, label: string, fields: Record<string, unknown>) => {
      const ref = adminDb.collection(collection).doc(`${tenantId}_${label}`);
      refs.push(ref);
      return ref.set({ tenantId, ...fields });
    };
    const settings = adminDb.collection("tenant_settings").doc(tenantId);
    try {
      await Promise.all([
        settings.set({ tenantId, timezone: zone }),
        set("leads", "previous", { createdAt: previous }),
        set("leads", "today", { createdAt: new Date(start) }),
        set("leads", "tomorrow", { createdAt: new Date(tomorrow) }),
        set("lead_tasks", "late_tomorrow", { dueAt: new Date(lastTomorrow), status: "pending" }),
        set("lead_tasks", "after_tomorrow", { dueAt: new Date(afterTomorrow), status: "pending" }),
        set("lead_tasks", "done", { dueAt: new Date(tomorrow), status: "done" }),
        set("appointments", "today", { startAt: start, status: "scheduled" }),
        set("appointments", "scheduled", { startAt: tomorrow, status: "scheduled" }),
        set("appointments", "confirmed", { startAt: lastTomorrow, status: "confirmed" }),
        set("appointments", "after_tomorrow", { startAt: afterTomorrow, status: "scheduled" }),
        set("appointments", "draft", { startAt: tomorrow, status: "draft" }),
        set("appointments", "canceled", { startAt: tomorrow, status: "canceled" }),
      ]);
      const report = await generateDailyReport({ tenantId, dateKey: day, persist: false });
      assert.equal(report.dateKey, day);
      assert.equal(report.timezone, zone);
      assert.equal(report.metrics.find(metric => metric.id === "new_leads")?.value, 1);
      assert.equal(report.tomorrowPlan.find(item => item.id === "tomorrow_tasks")?.description,
        "1 tarefa e 2 compromissos previstos para amanhã.");
      assert.equal((await adminDb.collection("tenant_daily_reports").doc(report.id).get()).exists, false);
    } finally {
      await Promise.allSettled([...refs.map(ref => ref.delete()), settings.delete()]);
    }
  });
}

test("commercial cash highlights use actual gross, exclude expenses and retain the original payment day after fee updates", async () => {
  const tenantId = "qa_report_money_" + randomUUID(), day = "2030-03-06";
  const setting = adminDb.collection("tenant_settings").doc(tenantId);
  const rows = [
    { status: "pago", tipo: "Receita", valor: 125, dataPagamento: new Date(day + "T15:00:00Z"), paymentAmounts: { principal: 125, received: 112.5, net: 110.01, paidDate: day } },
    { status: "pago", tipo: "Receita", valor: 125, dataPagamento: new Date("2030-03-05T15:00:00Z"), paymentAmounts: { principal: 125, received: 130, net: 128, paidDate: "2030-03-05" } },
    { status: "pago", tipo: "Despesa", valor: 500, dataPagamento: new Date(day + "T15:00:00Z") },
    { status: "pendente", tipo: "Receita", valor: 300 },
    { status: "pendente", tipo: "Despesa", valor: 200 },
    { status: "pago", valor: 999, contractAutoBilling: true, dataPagamento: new Date(day + "T15:00:00Z") },
    { status: "pendente", valor: 999, paymentPurpose: "platform_billing" },
  ];
  const refs = rows.map((_, i) => adminDb.collection("financeiro").doc(tenantId + "_" + i));
  try {
    await setting.set({ tenantId, timezone: "America/Manaus" });
    await Promise.all(rows.map((row, i) => refs[i].set({ ...row, tenantId, updatedAt: new Date(day + "T20:00:00Z") })));
    const report = await generateDailyReport({ tenantId, dateKey: day, persist: false });
    assert.match(JSON.stringify(report), /112,50 recebido no dia/);
    assert.match(JSON.stringify(report), /300,00 seguem pendentes/);
  } finally { await Promise.all([...refs.map(ref => ref.delete()), setting.delete()]); }
});
