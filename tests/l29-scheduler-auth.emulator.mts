import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const ai = await import("../app/api/internal/jobs/ai/process/route");
const automations = await import("../app/api/internal/jobs/automations/process/route");

const cases = [
  { name: "ai-scoped", route: ai, cron: "shared", ai: "ai-specific", sent: "ai-specific", status: 200 },
  { name: "ai-cron-fallback", route: ai, cron: "shared", sent: "shared", status: 200 },
  { name: "ai-cron-not-a-second-token", route: ai, cron: "shared", ai: "ai-specific", sent: "shared", status: 401 },
  { name: "ai-missing", route: ai, status: 503 },
  { name: "automation-scoped", route: automations, ai: "ai-specific", automation: "automation-specific", sent: "automation-specific", status: 200 },
  { name: "automation-ai-fallback", route: automations, ai: "ai-specific", sent: "ai-specific", status: 200 },
  { name: "automation-cron-rejected", route: automations, cron: "shared", sent: "shared", status: 503 },
  { name: "automation-old-token-rejected", route: automations, ai: "old", automation: "rotated", sent: "old", status: 401 },
  { name: "automation-rotated-token-accepted", route: automations, ai: "old", automation: "rotated", sent: "rotated", status: 200 },
  { name: "automation-header-absent", route: automations, automation: "scoped", status: 401 },
];

for (const c of cases) {
  test(c.name, async () => {
    for (const [key, value] of Object.entries({
      CRON_SECRET: c.cron,
      AI_JOBS_PROCESS_TOKEN: c.ai,
      AUTOMATION_JOBS_PROCESS_TOKEN: c.automation,
    })) {
      if (value) process.env[key] = value;
      else delete process.env[key];
    }
    const path = c.route === ai ? "/api/internal/jobs/ai/process?drain=1&limit=40"
      : "/api/internal/jobs/automations/process?limit=60";
    const response = await c.route.GET(new Request("http://127.0.0.1" + path, {
      headers: c.sent ? { authorization: "Bearer " + c.sent } : {},
    }));
    const body = await response.json();
    await appendFile(process.env.L01_EVIDENCE + "/lab/l29-auth.jsonl",
      JSON.stringify({ name: c.name, status: response.status, expected: c.status, body }) + "\n");
    assert.equal(response.status, c.status);
    if (c.status === 200) {
      assert.equal(body.ok, true);
      if (c.route === ai) assert.ok(body.crmObservations && body.result);
      else assert.ok(body.result?.scheduled && body.result?.waitingReply && body.result?.inboxWatchdog);
    }
  });
}

test("Rejected automation call leaves overdue Inbox untouched and authorized call persists the breach", async () => {
  process.env.AUTOMATION_JOBS_PROCESS_TOKEN = "fixture-scoped";
  process.env.CRON_SECRET = "fixture-shared";
  const chat = adminDb.collection("chats").doc("l29_" + randomUUID());
  await chat.set({ tenantId: "l29_fictitious", status: "open", slaState: "waiting",
    lastClientMessageAt: new Date(Date.now() - 120_000), slaDueAt: new Date(Date.now() - 60_000) });
  const run = (token: string) => automations.GET(new Request(
    "http://127.0.0.1/api/internal/jobs/automations/process?limit=60",
    { headers: { authorization: "Bearer " + token } },
  ));
  const before = (await chat.get()).data();
  const denied = await run("fixture-shared");
  const afterDenied = (await chat.get()).data();
  const allowed = await run("fixture-scoped");
  const allowedBody = await allowed.json();
  const afterAllowed = (await chat.get()).data();
  await appendFile(process.env.L01_EVIDENCE + "/lab/l29-auth.jsonl",
    JSON.stringify({ name: "automation-watchdog", before, afterDenied, afterAllowed,
      denied: denied.status, allowed: allowed.status, watchdog: allowedBody.result?.inboxWatchdog }) + "\n");
  assert.equal(denied.status, 401);
  assert.deepEqual(afterDenied, before);
  assert.equal(allowed.status, 200);
  assert.equal(afterAllowed?.slaState, "breached");
  assert.ok(afterAllowed?.slaBreachedAt);
  assert.equal(allowedBody.result?.inboxWatchdog.breached, 1);
});

after(async () => { await adminDb.terminate(); });
