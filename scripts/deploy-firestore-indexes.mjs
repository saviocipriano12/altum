import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import nextEnv from "@next/env";
import { GoogleAuth } from "google-auth-library";

function indexFields(fields) {
  const fieldsWithName = fields.slice();
  if (!fields.some(field => field.fieldPath === "__name__")) {
    const last = fields.at(-1);
    const nameField = { fieldPath: "__name__", order: last?.order ?? "ASCENDING" };
    fieldsWithName.splice(last?.vectorConfig ? fields.length - 1 : fields.length, 0, nameField);
  }
  return fieldsWithName.map(({ fieldPath, order, arrayConfig, vectorConfig }) => ({ fieldPath, order, arrayConfig, vectorConfig }));
}

function inspectIndexes(indexes, live, base) {
  return indexes.map(config => {
    const groupPath = `${base}/${encodeURIComponent(config.collectionGroup)}/indexes`;
    const fields = indexFields(config.fields);
    const matches = live.filter(index => {
      const name = index.name?.split("/");
      return name?.at(-3) === config.collectionGroup && index.queryScope === config.queryScope &&
        Array.isArray(index.fields) && isDeepStrictEqual(indexFields(index.fields), fields);
    });
    const state = matches.find(index => index.state === "READY")?.state ?? matches[0]?.state ?? "MISSING";
    return { config, groupPath, state };
  });
}

async function listIndexes(request, base) {
  const indexes = [];
  let pageToken;
  do {
    const url = new URL(`${base}/-/indexes`);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const page = await request(url.toString());
    indexes.push(...(page.indexes ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return indexes;
}

export async function deployFirestoreIndexes(configuredIndexes, { projectId, request, dryRun = false, log = console.log }) {
  if (!/^[a-z0-9-]+$/.test(projectId)) throw new Error("project_id Firebase invalido.");
  if (!Array.isArray(configuredIndexes) || !configuredIndexes.length || configuredIndexes.some(index =>
    !index.collectionGroup || !["COLLECTION", "COLLECTION_GROUP", "COLLECTION_RECURSIVE"].includes(index.queryScope) ||
    !Array.isArray(index.fields) || index.fields.length < 2)) {
    throw new Error("Nenhum conjunto valido de indices compostos foi declarado em firestore.indexes.json.");
  }

  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/collectionGroups`;
  const current = await listIndexes(request, base);
  let statuses = inspectIndexes(configuredIndexes, current, base);
  if (dryRun) {
    const missing = statuses.filter(index => index.state === "MISSING").map(index => index.config);
    const ready = statuses.filter(index => index.state === "READY").length;
    return { projectId, required: statuses.length, existing: current.length, ready, missing, otherStates: statuses.length - ready - missing.length };
  }

  // Adding an index leaves existing indexes and single-field overrides intact.
  for (const { config, groupPath, state } of statuses) {
    const label = `collection=${config.collectionGroup} scope=${config.queryScope}`;
    if (state !== "MISSING") {
      log(`INDEX_FOUND ${label} state=${state}`);
      continue;
    }
    try {
      await request(groupPath, { method: "POST", body: JSON.stringify({ queryScope: config.queryScope, fields: config.fields }) });
      log(`INDEX_CREATED ${label} state=BUILDING`);
    } catch (error) {
      if (error.status !== 409) throw error;
      log(`INDEX_EXISTS ${label} state=BUILDING`);
    }
  }

  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    statuses = inspectIndexes(configuredIndexes, await listIndexes(request, base), base);
    const failed = statuses.find(index => index.state === "NEEDS_REPAIR");
    if (failed) throw new Error(`O indice ${failed.config.collectionGroup} (${failed.config.queryScope}) entrou em NEEDS_REPAIR.`);
    const pending = statuses.filter(index => index.state !== "READY");
    if (!pending.length) {
      log(`INDEXES_READY total=${statuses.length}`);
      return;
    }
    log(`INDEXES_WAIT pending=${pending.length}`);
    await delay(15_000);
  }
  throw new Error("Tempo limite aguardando os indices do Firestore.");
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.some(flag => flag !== "--dry-run")) throw new Error("Opcao desconhecida. Use --dry-run para conferir os indices.");
  const dryRun = flags.includes("--dry-run");
  nextEnv.loadEnvConfig(process.cwd());
  const rawCredential = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!rawCredential) throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY nao encontrada em .env.local.");
  const serviceAccount = JSON.parse(rawCredential);
  const projectId = String(serviceAccount.project_id || "").trim();
  const config = JSON.parse(await readFile(new URL("../firestore.indexes.json", import.meta.url), "utf8"));
  const auth = new GoogleAuth({ credentials: serviceAccount, scopes: ["https://www.googleapis.com/auth/datastore"] });
  const client = await auth.getClient();

  const plan = await deployFirestoreIndexes(config.indexes, {
    projectId,
    dryRun,
    async request(url, init) {
      const { token } = await client.getAccessToken();
      if (!token) throw new Error("Nao foi possivel obter token OAuth do Firestore.");
      const response = await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      const payload = await response.json();
      if (!response.ok) throw Object.assign(new Error(`Firestore API ${response.status}: ${payload.error?.status ?? "erro inesperado"}`), { status: response.status });
      return payload;
    },
  });
  if (dryRun) console.log(JSON.stringify(plan, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
