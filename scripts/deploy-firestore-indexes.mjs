import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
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
    if (!page || typeof page !== "object" || Array.isArray(page) || (page.indexes !== undefined && !Array.isArray(page.indexes))) {
      throw new Error("O Firestore devolveu uma lista de índices inválida.");
    }
    indexes.push(...(page.indexes ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return indexes;
}

function assertRepairNotRequired(statuses) {
  const failed = statuses.find(index => index.state === "NEEDS_REPAIR");
  if (failed) throw new Error(`O índice ${failed.config.collectionGroup} (${failed.config.queryScope}) está em NEEDS_REPAIR.`);
}

function creationMayHaveSucceeded(error) {
  return [408, 429, 500, 502, 503, 504].includes(error.status) ||
    ["AbortError", "TimeoutError", "TypeError"].includes(error.name);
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
    const pending = statuses.filter(index => index.state !== "READY" && index.state !== "MISSING")
      .map(({ config, state }) => ({ ...config, state }));
    return { projectId, required: statuses.length, existing: current.length, ready, missing, otherStates: pending.length, pending };
  }

  assertRepairNotRequired(statuses);
  // Adding an index leaves existing indexes and single-field overrides intact.
  for (const { config, groupPath, state } of statuses) {
    const label = `collection=${config.collectionGroup} scope=${config.queryScope}`;
    if (state !== "MISSING") {
      log(`INDEX_FOUND ${label} state=${state}`);
      continue;
    }
    try {
      const operation = await request(groupPath, { method: "POST", body: JSON.stringify({ queryScope: config.queryScope, fields: config.fields }) });
      if (operation?.done && operation.error) throw new Error(`O Firestore não concluiu a criação de ${label}.`);
      log(`INDEX_CREATED ${label}${operation?.name ? ` operation=${operation.name}` : ""}`);
    } catch (error) {
      if (error.status === 409) {
        log(`INDEX_EXISTS ${label}`);
        continue;
      }
      if (!creationMayHaveSucceeded(error)) throw error;
      const observed = inspectIndexes([config], await listIndexes(request, base), base);
      assertRepairNotRequired(observed);
      if (observed[0].state === "MISSING") {
        throw new Error(`O Firestore ainda não confirmou ${label}. Consulte --check antes de repetir a instalação.`, { cause: error });
      }
      log(`INDEX_RECONFIRMED ${label} state=${observed[0].state}`);
    }
  }

  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    statuses = inspectIndexes(configuredIndexes, await listIndexes(request, base), base);
    assertRepairNotRequired(statuses);
    const pending = statuses.filter(index => index.state !== "READY");
    if (!pending.length) {
      log(`INDEXES_READY total=${statuses.length}`);
      return;
    }
    log(`INDEXES_WAIT pending=${pending.length}`);
    await delay(15_000);
  }
  throw new Error("A espera pelos índices terminou. Consulte --check para acompanhar a construção no Firestore.");
}

const scopes = ["https://www.googleapis.com/auth/datastore"];

async function indexCredentials({ project, firebaseCli }) {
  if (project && !/^[a-z0-9-]+$/.test(project)) throw new Error("Informe um ID de projeto Firebase válido.");
  if (firebaseCli) {
    if (!project) throw new Error("Informe --project ao usar a sessão do Firebase CLI.");
    const firebase = createRequire(resolve(firebaseCli));
    if (firebase("./package.json").name !== "firebase-tools") throw new Error("Informe o package.json da Firebase CLI.");
    const { getGlobalDefaultAccount, getAccessToken } = firebase("./lib/auth.js");
    const refreshToken = getGlobalDefaultAccount()?.tokens?.refresh_token;
    if (!refreshToken) throw new Error("Entre no Firebase CLI com uma conta autorizada.");
    return { projectId: project, accessToken: async () =>
      (await getAccessToken(refreshToken, ["https://www.googleapis.com/auth/cloud-platform"])).access_token };
  }

  nextEnv.loadEnvConfig(process.cwd());
  const rawCredential = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  let credentials;
  if (rawCredential) {
    try { credentials = JSON.parse(rawCredential); }
    catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY não contém uma configuração JSON válida."); }
  }
  const credentialProject = typeof credentials?.project_id === "string" ? credentials.project_id.trim() : "";
  if (project && credentialProject && project !== credentialProject) {
    throw new Error("O projeto informado difere do projeto da conta de serviço configurada.");
  }
  const projectId = project || credentialProject;
  if (!projectId) throw new Error("Informe --project para usar a autenticação padrão do Google Cloud.");
  const client = await new GoogleAuth({ credentials, projectId, scopes }).getClient();
  return { projectId, accessToken: async () => (await client.getAccessToken()).token };
}

async function main() {
  const { values } = parseArgs({ options: {
    project: { type: "string" }, "firebase-cli": { type: "string" }, "dry-run": { type: "boolean" }, check: { type: "boolean" },
  } });
  if (values.check && values["dry-run"]) throw new Error("Use --check ou --dry-run separadamente.");
  const { projectId, accessToken } = await indexCredentials({ project: values.project, firebaseCli: values["firebase-cli"] });
  const config = JSON.parse(await readFile(new URL("../firestore.indexes.json", import.meta.url), "utf8"));

  const plan = await deployFirestoreIndexes(config.indexes, {
    projectId,
    dryRun: values.check || values["dry-run"],
    async request(url, init) {
      const token = await accessToken().catch(() => null);
      if (!token) throw new Error("Não foi possível autenticar a sessão do Firestore.");
      const response = await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error(`Firestore API ${response.status}: ${payload?.error?.status ?? "erro inesperado"}`), { status: response.status });
      return payload;
    },
  });
  if (plan) console.log(JSON.stringify(plan, null, 2));
  if (values.check && plan.ready !== plan.required) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(error => {
    console.error(error.message.split("\n")[0]);
    process.exitCode = 1;
  });
}
