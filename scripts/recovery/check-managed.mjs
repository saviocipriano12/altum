import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const project = "cyprian-hml-cipriano";
const projectPath = `/projects/${project}`;
const databasePath = `${projectPath}/databases/(default)`;
const region = "southamerica-east1";
const firestore = "https://firestore.googleapis.com";
const billing = "https://cloudbilling.googleapis.com";
const storage = "https://firebasestorage.googleapis.com";

function result(name, status, detail) {
  return { name, status, detail };
}

function unavailable(name, response) {
  if (response.body?.error?.details?.some(detail => detail.reason === "SERVICE_DISABLED")) {
    return result(name, "INCONCLUSIVO", "A API necessária está desativada no projeto.");
  }
  const http = Number.isInteger(response.status) ? `HTTP ${response.status}` : "sem resposta da API";
  return result(name, "INCONCLUSIVO", `Consulta indisponível (${http}).`);
}

export async function checkManagedRecovery(get, now = Date.now()) {
  const [plan, database, bucket, schedules, backups] = await Promise.all([
    get(billing, "v1", `${projectPath}/billingInfo`, { "x-goog-user-project": project }),
    get(firestore, "v1", databasePath),
    get(storage, "v1alpha", `${projectPath}/defaultBucket`),
    get(firestore, "v1", `${databasePath}/backupSchedules`),
    get(firestore, "v1", `${projectPath}/locations/${region}/backups`),
  ]);

  const billingName = "Faturamento de homologação";
  const billingCheck = plan.status !== 200 || typeof plan.body?.billingEnabled !== "boolean"
    ? unavailable(billingName, plan)
    : plan.body.billingEnabled
      ? result(billingName, "OK", "A API confirmou o faturamento ativo.")
      : result(billingName, "PENDENTE", "Sem faturamento ativo para as cópias gerenciadas e o Storage.");

  const databaseName = "Banco de origem";
  const sourceConfirmed = database.status === 200 && database.body?.name === databasePath.slice(1) &&
    database.body.locationId === region && typeof database.body.uid === "string" && Boolean(database.body.uid);
  const databaseCheck = database.status !== 200 ? unavailable(databaseName, database)
    : sourceConfirmed ? result(databaseName, "OK", "Banco padrão da homologação em São Paulo confirmado.")
      : result(databaseName, "PENDENTE", "A API retornou uma origem diferente da esperada ou sem identificador.");

  const bucketName = "Armazenamento de anexos";
  const expectedBucket = new Set([`${project}.firebasestorage.app`, `${project}.appspot.com`]);
  const bucketId = bucket.body?.bucket?.name?.split("/").at(-1);
  const bucketCheck = bucket.status === 404
    ? result(bucketName, "PENDENTE", "O projeto ainda está sem bucket padrão vinculado ao Firebase.")
    : bucket.status !== 200 ? unavailable(bucketName, bucket)
      : expectedBucket.has(bucketId) ? result(bucketName, "OK", "O bucket padrão do projeto está vinculado.")
        : result(bucketName, "PENDENTE", "O bucket padrão retornado não corresponde à homologação.");

  const scheduleName = "Agendamento de cópias";
  const activeSchedules = schedules.status === 200 && (schedules.body?.backupSchedules || []).some(schedule =>
    schedule.name?.startsWith(`${databasePath.slice(1)}/backupSchedules/`) &&
    (Boolean(schedule.dailyRecurrence) || Boolean(schedule.weeklyRecurrence)));
  const scheduleCheck = schedules.status !== 200 ? unavailable(scheduleName, schedules)
    : activeSchedules ? result(scheduleName, "OK", "Há um agendamento diário ou semanal nesse banco.")
      : result(scheduleName, "PENDENTE", "A API não encontrou agendamentos de cópia nesse banco.");

  const backupName = "Cópia disponível para restaurar";
  const ready = backups.status === 200 && sourceConfirmed
    ? (backups.body?.backups || []).filter(backup => backup.state === "READY" &&
      backup.database === database.body.name && backup.databaseUid === database.body.uid &&
      Date.parse(backup.snapshotTime) <= now && Date.parse(backup.expireTime) > now)
      .sort((first, second) => Date.parse(second.snapshotTime) - Date.parse(first.snapshotTime))[0]
    : null;
  const backupCheck = backups.status !== 200 ? unavailable(backupName, backups)
    : ready ? result(backupName, "OK", `Cópia de ${new Date(ready.snapshotTime).toISOString()} disponível.`)
      : !sourceConfirmed || backups.body?.unreachable?.length ? result(backupName, "INCONCLUSIVO", "Não foi possível confirmar a origem ou a região das cópias.")
        : result(backupName, "PENDENTE", "Nenhuma cópia concluída e vigente da instância atual.");

  return [billingCheck, databaseCheck, bucketCheck, scheduleCheck, backupCheck];
}

async function main() {
  if (process.argv.length !== 3) throw new Error("Informe o caminho absoluto do package.json do Firebase CLI.");
  const firebase = createRequire(resolve(process.argv[2]));
  if (firebase("./package.json").name !== "firebase-tools") throw new Error("O caminho informado precisa apontar para firebase-tools.");
  const { requireAuth } = firebase("./lib/requireAuth.js");
  const { getGlobalDefaultAccount } = firebase("./lib/auth.js");
  const { Client } = firebase("./lib/apiv2.js");
  const account = getGlobalDefaultAccount();
  if (!account) throw new Error("Entre no Firebase CLI com uma conta autorizada na homologação.");
  await requireAuth({ project, user: account.user, tokens: account.tokens, nonInteractive: true });

  const checks = await checkManagedRecovery(async (origin, version, path, headers = {}) => {
    const client = new Client({ urlPrefix: origin, apiVersion: version });
    return client.get(path, { headers, resolveOnHTTPError: true, skipLog: { resBody: true } })
      .catch(error => ({ status: error.status }));
  });
  console.log(`Recuperação gerenciada do Firebase | ${project}`);
  for (const check of checks) console.log(`${check.status} | ${check.name} | ${check.detail}`);
  if (checks.some(check => check.status !== "OK")) process.exitCode = 1;
  console.log("A liberação do piloto exige um ensaio de restauração com login, anexo e isolamento entre empresas.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message.split("\n")[0]);
    process.exitCode = 1;
  });
}
