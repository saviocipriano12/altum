export type VercelPilotConfig = { token: string; teamId: string; projectId: string; hostname: string };
type PilotDeployment = { deploymentId: string; commit: string; startedAt: string };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function timestamp(value: unknown): number | null {
  const ms = typeof value === "string" ? Date.parse(value) : value;
  if (typeof ms !== "number" || ms > 8_640_000_000_000_000) return null;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}

/** Metadata proves the artifact identity and current domain assignment. Device evidence remains separate. */
export async function inspectVercelPilotDeployment(manifest: PilotDeployment, config: VercelPilotConfig,
  request: typeof fetch = fetch) {
  const { hostname, teamId, projectId, token } = config;
  const startedAt = timestamp(manifest.startedAt);
  if (!/^dpl_[a-zA-Z0-9]+$/.test(manifest.deploymentId) || !/^[a-f0-9]{40}$/.test(manifest.commit) || !startedAt ||
      !/^team_[a-zA-Z0-9]+$/.test(teamId) || !/^prj_[a-zA-Z0-9]+$/.test(projectId) || !token.trim() ||
      hostname.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)) {
    throw new Error("invalid_vercel_pilot_configuration");
  }
  const deploymentUrl = new URL("/v13/deployments/" + manifest.deploymentId, "https://api.vercel.com");
  deploymentUrl.search = new URLSearchParams({ teamId, withGitRepoInfo: "true" }).toString();
  const aliasUrl = new URL("/v4/aliases/" + hostname, "https://api.vercel.com");
  aliasUrl.search = new URLSearchParams({ teamId, projectId }).toString();
  const readApi = async (url: URL) => {
    const response = await request(url, { headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("vercel_pilot_api_unavailable");
    }
    return asRecord(await response.json());
  };
  const checkPublicEndpoint = async () => {
    const response = await request(new URL("https://" + hostname + "/"), { method: "HEAD", redirect: "manual",
      signal: AbortSignal.timeout(10_000) });
    return { status: response.status, servedByVercel: Boolean(response.headers.get("x-vercel-id")),
      deploymentDisabled: response.headers.get("x-vercel-error") === "DEPLOYMENT_DISABLED" };
  };
  const [deploymentResult, aliasResult, publicResult] = await Promise.allSettled([
    readApi(deploymentUrl), readApi(aliasUrl), checkPublicEndpoint(),
  ]);
  const errors: string[] = [];
  let readyAt: number | null = null, aliasUpdatedAt: number | null = null;
  if (deploymentResult.status === "rejected") errors.push("vercel_deployment_read_failed");
  else {
    const row = deploymentResult.value;
    readyAt = timestamp(row.ready);
    if (row.id !== manifest.deploymentId || (row.projectId || asRecord(row.project).id) !== projectId ||
        row.target !== "production") errors.push("vercel_deployment_scope_mismatch");
    if (row.readyState !== "READY" || !readyAt || readyAt > startedAt) errors.push("vercel_deployment_not_ready_at_pilot_start");
    if (asRecord(row.gitSource).sha !== manifest.commit) errors.push("vercel_git_commit_not_verified");
  }
  if (aliasResult.status === "rejected") errors.push("vercel_alias_read_failed");
  else {
    const alias = aliasResult.value;
    aliasUpdatedAt = timestamp(alias.updatedAt) ?? timestamp(alias.createdAt) ?? timestamp(alias.created);
    if (alias.alias !== hostname || alias.projectId !== projectId || alias.deploymentId !== manifest.deploymentId ||
        alias.redirect || alias.deletedAt) errors.push("vercel_alias_deployment_mismatch");
    if (aliasUpdatedAt && aliasUpdatedAt > startedAt) errors.push("vercel_alias_updated_after_pilot_start");
  }
  const publicEndpoint = publicResult.status === "fulfilled" ? publicResult.value : null;
  if (publicEndpoint?.deploymentDisabled) errors.push("vercel_deployment_disabled");
  else if (!publicEndpoint || !publicEndpoint.servedByVercel || publicEndpoint.status < 200 || publicEndpoint.status >= 300) {
    errors.push("vercel_public_endpoint_unavailable");
  }
  return { passed: errors.length === 0, hostname, projectId, deploymentId: manifest.deploymentId,
    commit: manifest.commit, checkedAt: new Date().toISOString(), readyAt: readyAt ? new Date(readyAt).toISOString() : null,
    aliasUpdatedAt: aliasUpdatedAt ? new Date(aliasUpdatedAt).toISOString() : null, publicEndpoint, errors };
}
