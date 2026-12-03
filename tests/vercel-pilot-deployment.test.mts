import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectVercelPilotDeployment } from "../scripts/verify-vercel-pilot-deployment.mts";

const deploymentId = "dpl_Approved", projectId = "prj_Altum", teamId = "team_Pilot", hostname = "pilot.example.com";
const manifest = { deploymentId, commit: "a".repeat(40), startedAt: "2026-10-05T12:00:00Z" };
const config = { hostname, projectId, teamId, token: "test-only" };
const deploymentFixture = { id: deploymentId, project: { id: projectId }, target: "production", readyState: "READY",
  ready: Date.parse("2026-10-05T10:00:00Z"), gitSource: { type: "github", sha: manifest.commit } };
const aliasFixture = { alias: hostname, projectId, deploymentId, updatedAt: Date.parse("2026-10-05T11:00:00Z") };

const fixture = (options: { deployment?: Record<string, unknown>; alias?: Record<string, unknown>;
  providerError?: string; status?: number; isVercel?: boolean; offline?: boolean } = {}): typeof fetch =>
  async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.hostname === "api.vercel.com") {
      assert.equal(init?.redirect, "error");
      assert.equal(headers.get("authorization"), "Bearer test-only");
      assert.equal(url.searchParams.get("teamId"), teamId);
      if (url.pathname === "/v13/deployments/" + deploymentId) {
        assert.equal(url.searchParams.get("withGitRepoInfo"), "true");
        return Response.json({ ...deploymentFixture, ...options.deployment });
      }
      assert.equal(url.pathname, "/v4/aliases/" + hostname);
      assert.equal(url.searchParams.get("projectId"), projectId);
      return Response.json({ ...aliasFixture, ...options.alias });
    }
    assert.equal(url.href, "https://" + hostname + "/");
    assert.equal(init?.method, "HEAD");
    assert.equal(init?.redirect, "manual");
    assert.equal(headers.get("authorization"), null);
    if (options.offline) throw new Error("DNS lookup failure");
    return new Response(null, { status: options.status || 200, headers: {
      ...(options.isVercel !== false ? { "x-vercel-id": "edge-request-id" } : {}),
      ...(options.providerError ? { "x-vercel-error": options.providerError } : {}),
    } });
  };

test("the recorded commit and production alias identify a reachable deployment", async () => {
  const report = await inspectVercelPilotDeployment(manifest, config, fixture());
  assert.equal(report.passed, true);
  assert.deepEqual(report.errors, []);
  assert.equal(report.publicEndpoint?.status, 200);
  assert.equal(report.readyAt, "2026-10-05T10:00:00.000Z");
});

test("a READY dashboard cannot excuse a disabled or offline public portal", async () => {
  const disabled = await inspectVercelPilotDeployment(manifest, config, fixture({ status: 402, providerError: "DEPLOYMENT_DISABLED" }));
  assert.equal(disabled.passed, false);
  assert.deepEqual(disabled.errors, ["vercel_deployment_disabled"]);
  const offline = await inspectVercelPilotDeployment(manifest, config, fixture({ offline: true }));
  assert.equal(offline.publicEndpoint, null);
  assert.deepEqual(offline.errors, ["vercel_public_endpoint_unavailable"]);
  const foreign = await inspectVercelPilotDeployment(manifest, config, fixture({ isVercel: false }));
  assert.equal(foreign.passed, false);
});

test("metadata alone, a different project or a recently repointed alias cannot verify an old pilot", async () => {
  const report = await inspectVercelPilotDeployment(manifest, config, fixture({
    deployment: { project: { id: "prj_Other" }, gitSource: null, meta: { gitCommitSha: manifest.commit },
      ready: Date.parse("2026-10-05T12:30:00Z") },
    alias: { deploymentId: "dpl_Other", updatedAt: Date.parse("2026-10-05T13:00:00Z") },
  }));
  assert.equal(report.passed, false);
  assert.deepEqual(report.errors, ["vercel_deployment_scope_mismatch", "vercel_deployment_not_ready_at_pilot_start",
    "vercel_git_commit_not_verified", "vercel_alias_deployment_mismatch", "vercel_alias_updated_after_pilot_start"]);
});

test("an invalid domain never sends an authenticated request", async () => {
  const called: typeof fetch = async () => { throw new Error("Unexpected network request"); };
  await assert.rejects(inspectVercelPilotDeployment(manifest, { ...config, hostname: "pilot.example.com@localhost" }, called),
    /invalid_vercel_pilot_configuration/);
});
