import { fileURLToPath } from "node:url";
import { dirname, join, resolve, sep } from "node:path";
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { EvaluationSpendLedger, initializeSpendLedger } from "./spend-ledger.mts";
import { EVALUATION_CANDIDATE } from "./budget.mts";

const localDirectory = fileURLToPath(new URL("../../.altum-evaluation/shopify-rebuild/", import.meta.url));
// An isolated checkout may link to the existing mission's physical directory.
// Bind the marker to that owner; never copy/reset its ledger or create a balance.
const directory = existsSync(localDirectory) ? realpathSync(localDirectory) : localDirectory;
export const MISSION_SPEND_PATH = join(directory, "usd3.sqlite");
const markerPath = join(directory, "authorization-consumed.json");
const marker = { scope: "altum-shopify-rebuild-2026-10-19-usd3", capMicrousd: 3_000_000,
  model: EVALUATION_CANDIDATE.model, workspace: resolve(directory, "../..") + sep };

/** One-time explicit initialization. A missing DB never creates a fresh balance. */
export function initializeMissionSpendOnce() {
  mkdirSync(dirname(MISSION_SPEND_PATH), { recursive: true });
  // Marker survives accidental DB deletion. Never delete either to fix an error.
  const fd = openSync(markerPath, "wx");
  try { writeFileSync(fd, JSON.stringify(marker)); fsyncSync(fd); } finally { closeSync(fd); }
  initializeSpendLedger(MISSION_SPEND_PATH);
  return openMissionSpend();
}
export function openMissionSpend() {
  if (readFileSync(markerPath, "utf8") !== JSON.stringify(marker)) throw new Error("Marcador de autorizacao divergente. Nao iniciar outro saldo.");
  return new EvaluationSpendLedger(MISSION_SPEND_PATH);
}
