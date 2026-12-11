import assert from "node:assert/strict";
import test from "node:test";
import { checkManagedRecovery } from "./check-managed.mjs";

const pilot = "projects/cyprian-hml-cipriano";
const database = `${pilot}/databases/(default)`;
const now = Date.parse("2026-06-05T15:00:00Z");

function readyBackup(overrides = {}) {
  return { database, databaseUid: "current-database", state: "READY", snapshotTime: "2026-06-04T15:00:00Z",
    expireTime: "2026-06-08T15:00:00Z", ...overrides };
}

function responses(overrides = {}) {
  const defaults = {
    billingInfo: { status: 200, body: { billingEnabled: true } },
    "(default)": { status: 200, body: { name: database, locationId: "southamerica-east1", uid: "current-database" } },
    defaultBucket: { status: 200, body: { bucket: { name: `${pilot}/buckets/cyprian-hml-cipriano.firebasestorage.app` } } },
    backupSchedules: { status: 200, body: { backupSchedules: [{ name: `${database}/backupSchedules/schedule-1`, dailyRecurrence: {} }] } },
    backups: { status: 200, body: { backups: [readyBackup()] } },
  };
  return async (origin, version, path) => {
    assert.match(origin, /^https:\/\/(cloudbilling|firestore|firebasestorage)\.googleapis\.com$/);
    assert.match(version, /^v1(alpha)?$/);
    assert.ok(path.startsWith(`/${pilot}/`));
    const check = path.split("/").at(-1);
    assert.ok(check in defaults);
    return overrides[check] ?? defaults[check];
  };
}

test("reports a ready managed copy only when it matches the current source", async () => {
  const checks = await checkManagedRecovery(responses(), now);
  assert.ok(checks.every(check => check.status === "OK"));
  assert.match(checks.at(-1).detail, /2026-06-04/);
});

test("distinguishes an absent bucket from an unverified billing state", async () => {
  const checks = await checkManagedRecovery(responses({ billingInfo: { status: 403 }, defaultBucket: { status: 404 },
    backupSchedules: { status: 200, body: {} }, backups: { status: 200, body: {} } }), now);
  assert.deepEqual(checks.map(check => check.status), ["INCONCLUSIVO", "OK", "PENDENTE", "PENDENTE", "PENDENTE"]);
});

test("rejects expired, future, unfinished and recreated-database backups", async () => {
  const checks = await checkManagedRecovery(responses({ backups: { status: 200, body: { backups: [
    readyBackup({ databaseUid: "replaced-database" }), readyBackup({ expireTime: "2026-06-05T15:00:00Z" }),
    readyBackup({ snapshotTime: "2026-06-05T16:00:00Z" }), readyBackup({ state: "CREATING" }),
  ] } } }), now);
  assert.equal(checks.at(-1).status, "PENDENTE");
});

test("does not treat an unavailable region as having no backups", async () => {
  const checks = await checkManagedRecovery(responses({ backups: { status: 200, body: { unreachable: ["southamerica-east1"] } } }), now);
  assert.equal(checks.at(-1).status, "INCONCLUSIVO");
});

test("identifies a disabled API instead of assuming billing is inactive", async () => {
  const checks = await checkManagedRecovery(responses({ billingInfo: { status: 403,
    body: { error: { details: [{ reason: "SERVICE_DISABLED" }] } } } }), now);
  assert.equal(checks[0].status, "INCONCLUSIVO");
  assert.match(checks[0].detail, /API necessária está desativada/);
});
