import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { captureRecoveryMediaEvidence, rebindRestoredMedia } from "../recovery-media-evidence.mjs";

const phase = process.argv[2];
assert.ok(phase === "seed" || phase === "verify");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8181");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9191");
assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST, "127.0.0.1:9291");
const projectId = "demo-cyprian-release-c3e8ddb";
assert.equal(process.env.GCLOUD_PROJECT, projectId);
const runId = process.env.CYPRIAN_RECOVERY_RUN_ID;
const password = process.env.CYPRIAN_RECOVERY_PASSWORD;
assert.match(runId || "", /^[a-f0-9]{32}$/);
assert.ok(typeof password === "string" && password.length >= 25);
const artifactRoot = process.env.CYPRIAN_RECOVERY_ARTIFACTS;
assert.ok(artifactRoot && isAbsolute(artifactRoot));
const reportDir = pathToFileURL(join(artifactRoot, runId) + sep);
const backupDir = new URL("backup/", reportDir);
const workspace = new URL("../../", import.meta.url);
const require = createRequire(new URL("package.json", workspace));
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const bucketName = projectId + ".appspot.com";
const admin = initializeApp({ projectId, storageBucket: bucketName });
const auth = getAuth(admin);
const db = getFirestore(admin);
const bucket = getStorage(admin).bucket();
const origin = "http://127.0.0.1:48243";
const authOrigin = "http://127.0.0.1:9191";
const prefix = `qa_recovery_${runId}`;
const tenantId = prefix + "_tenant", foreignTenant = prefix + "_foreign", uid = prefix + "_owner", outsider = prefix + "_outsider";
const leadId = prefix + "_lead", chatId = prefix + "_chat", attachmentId = prefix + "_attachment", outgoingId = prefix + "_sent";
const appointmentId = prefix + "_appointment";
const evidenceScope = { tenantId, chatId, messageId: attachmentId };
const mediaPath = `chat-media/${tenantId}/${chatId}/${uid}/pedido.txt`;
const originalBytes = Buffer.from("Pedido comercial fictício. Cinco acessos e uma demonstração.", "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
const originalSummary = "A equipe pediu ajuda para conferir a integração.";
const supportId = hash(JSON.stringify([tenantId, uid, originalSummary]));
const reference = "CY-" + supportId.slice(0, 12).toUpperCase();
const request = db.collection("client_support_requests").doc(supportId);
const lead = db.collection("leads").doc(leadId);
const message = db.collection("messages").doc(attachmentId);
const afterSnapshot = db.collection("qa_recovery_markers").doc(prefix);
const membershipPath = "/api/client-portal/me?tenantId=" + tenantId;
const tenantApi = "/api/tenant/" + tenantId;
const mediaPathApi = tenantApi + `/chats/${chatId}/messages/${attachmentId}/media?download=1`;
const followUpApi = tenantApi + `/chats/${chatId}/scheduled-follow-up`;
const supportApi = "/api/client-portal/support/handoff?" + new URLSearchParams({ tenantId, reference });
const name = "Compradora do ensaio de recuperação";
const recoveryTitle = "Demonstração do ensaio de recuperação";
const scheduledText = "Conseguiu avaliar a proposta do ensaio?";
const supplement = "A equipe enviou os detalhes da integração.";

function waitForExit(child) {
  return new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
}

async function sessionFor(account, expected = 200) {
  const response = await fetch(authOrigin + "/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: account + "@demo.invalid", password, returnSecureToken: true }),
  });
  assert.equal(response.status, expected, "Sessão da conta fictícia");
  if (expected === 200) {
    const { idToken } = await response.json();
    const session = await auth.verifyIdToken(idToken);
    assert.equal(session.uid, account);
    assert.equal(session.aud, projectId);
    return { Authorization: "Bearer " + idToken };
  }
}

async function check(path, token, expected = 200, body) {
  const response = await fetch(origin + path, {
    headers: body ? { ...token, "Content-Type": "application/json" } : token,
    method: body ? "POST" : "GET", body: body && JSON.stringify(body), signal: AbortSignal.timeout(25_000),
  });
  assert.equal(response.status, expected, `${path}: ${response.status === expected ? "" : await response.clone().text()}`);
  return response;
}

async function seed() {
  const now = new Date();
  const inboundAt = new Date(now.getTime() - 120_000);
  const sentAt = new Date(now.getTime() - 60_000);
  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString();
  for (const account of [uid, outsider]) {
    await auth.createUser({ uid: account, email: account + "@demo.invalid", password, emailVerified: true });
  }
  const batch = db.batch();
  for (const [company, account] of [[tenantId, uid], [foreignTenant, outsider]]) {
    batch.set(db.collection("tenants").doc(company), { name: company, status: "active", billingStatus: "active" });
    batch.set(db.collection("users").doc(account), { uid: account, name: "Responsável fictício", role: "client_owner", status: "active" });
    batch.set(db.collection("tenant_users").doc(`${company}_${account}`), { tenantId: company, userId: account, role: "client_owner", status: "active" });
  }
  batch.set(lead, { tenantId, nome: name, ownerId: uid, assignedTo: uid, pipelineStage: "captado", createdAt: now,
    updatedAt: now, customFields: { orcamento: "5 mil" }, aiFieldEvidence: { "custom.orcamento": { messageId: attachmentId, value: "5 mil" } } });
  batch.set(db.collection("chats").doc(chatId), { tenantId, leadId, channel: "site_chat", status: "open",
    contactName: name, ownerId: uid, assignedTo: uid, lastClientMessageAt: inboundAt, lastAgentMessageAt: sentAt,
    lastAgentMessageId: outgoingId, lastMessageAt: sentAt, lastMessageTime: sentAt });
  batch.set(message, { tenantId, leadId, chatId, sender: "client", channel: "site_chat", createdAt: inboundAt,
    type: "document", text: "Segue o pedido. Meu orçamento é R$ 5 mil.", mediaUrl: mediaPath,
    mediaName: "pedido.txt", mediaMimeType: "text/plain", mediaSize: originalBytes.length });
  batch.set(db.collection("messages").doc(outgoingId), { tenantId, leadId, chatId, sender: "agent", senderId: uid,
    channel: "site_chat", createdAt: sentAt, type: "text", text: "Posso confirmar os detalhes da demonstração.", deliveryStatus: "sent" });
  batch.set(db.collection("appointments").doc(appointmentId), { tenantId, leadId, ownerUserId: uid, status: "confirmed",
    title: recoveryTitle, type: "reuniao", startAt: tomorrow, endAt: new Date(Date.parse(tomorrow) + 3_600_000).toISOString() });
  batch.set(request, { tenantId, userId: uid, reference, summary: originalSummary, delivery: "sent",
    receipt: { reference, message: originalSummary }, requestedAt: now });
  batch.set(request.collection("updates").doc("first"), { summary: supplement, delivery: "sent", requestedAt: now });
  await batch.commit();
  await bucket.file(mediaPath).save(originalBytes, { resumable: false, contentType: "text/plain" });
  await message.update({ mediaSourceMessageGeneration: (await message.get()).createTime });
}

async function verify(owner, foreign, expected) {
  const access = (await (await check(membershipPath, owner)).json()).portalUser;
  assert.equal(access.tenantId, tenantId);
  const leads = (await (await check(tenantApi + "/leads?limit=10&view=compact", owner)).json()).items;
  assert.ok(leads.some(item => item.id === leadId && item.nome === name));
  const snapshot = await lead.get();
  assert.equal(snapshot.get("customFields.orcamento"), "5 mil");
  assert.equal(snapshot.get("aiFieldEvidence")["custom.orcamento"].messageId, attachmentId);
  const media = await check(mediaPathApi, owner);
  assert.equal(hash(Buffer.from(await media.arrayBuffer())), hash(originalBytes));
  assert.match(media.headers.get("content-disposition") || "", /attachment.*pedido\.txt/);
  const appointment = (await (await check(`${tenantApi}/appointments?appointmentId=${appointmentId}`, owner)).json()).items[0];
  assert.equal(appointment.title, recoveryTitle);
  const updates = (await (await check(supportApi, owner)).json()).updates;
  assert.deepEqual(updates.map(item => [item.summary, item.delivery]), [[supplement, "sent"]]);
  const scheduled = (await (await check(followUpApi, owner)).json()).schedule;
  const agendaItems = (await (await check(tenantApi + "/scheduled-follow-ups?view=open", owner)).json()).items;
  const agendaContainsSchedule = agendaItems.some(item => item.id === expected.id);
  if (phase === "seed") {
    assert.equal(scheduled.id, expected.id);
    assert.equal(scheduled.dueAt, expected.dueAt);
    assert.equal(scheduled.status, "scheduled");
    assert.equal(agendaContainsSchedule, true);
  } else {
    assert.equal(scheduled, null, "Retorno ligado à geração antiga deve ficar fora da fila operacional restaurada.");
    assert.equal(agendaContainsSchedule, false);
    const restoredJob = await db.collection("jobs").doc(expected.id).get();
    assert.equal(restoredJob.get("sourceMessageId"), outgoingId);
    assert.equal(restoredJob.get("requestedFor")?.toDate().toISOString(), expected.dueAt);
    assert.equal(restoredJob.get("status"), "scheduled");
  }
  await check(tenantApi + "/leads?limit=10&view=compact", foreign, 403);
  await check(mediaPathApi, foreign, 403);
  await check(supportApi, foreign, 403);
  await check("/api/internal/jobs/commercial-os/process", owner, 503);
}

const preload = fileURLToPath(new URL("./local-transport.cjs", import.meta.url)).replaceAll("\\", "/");
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "48243"], {
  cwd: fileURLToPath(workspace), stdio: "inherit", windowsHide: true,
  env: { ...process.env, NODE_OPTIONS: `--require "${preload}"`, NODE_ENV: "production", ALTUM_QA_EMULATORS: "0",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId, FIREBASE_PROJECT_ID: projectId, FIREBASE_STORAGE_BUCKET: bucketName,
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
    NEXT_PUBLIC_FIREBASE_API_KEY: "qa-local-only", NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "localhost", NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: bucketName,
    NEXT_PUBLIC_FIREBASE_APP_ID: "qa-local-only", NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: "123456789000",
    RESEND_API_KEY: "", OPENAI_API_KEY: "", ASAAS_API_KEY: "", CRON_SECRET: "", COMMERCIAL_OS_JOBS_TOKEN: "" },
});

try {
  const readyBefore = Date.now() + 40_000;
  while (!(await fetch(origin + "/cliente/login", { signal: AbortSignal.timeout(2_000) }).catch(() => null))?.ok) {
    assert.equal(server.exitCode, null, "Servidor da compilação encerrou durante a inicialização");
    assert.ok(Date.now() < readyBefore, "Servidor da compilação não respondeu");
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (phase === "seed") {
    await seed();
    await mkdir(reportDir, { recursive: false });
  }
  const [owner, foreign] = await Promise.all([sessionFor(uid), sessionFor(outsider)]);
  const baseline = new URL("baseline.json", reportDir);
  if (phase === "seed") {
    const schedule = (await (await check(followUpApi, owner, 200, { hours: 24, text: scheduledText })).json()).schedule;
    await verify(owner, foreign, schedule);
    const mediaEvidence = await captureRecoveryMediaEvidence({ db, bucket, projectId, scope: evidenceScope });
    await writeFile(baseline, JSON.stringify({ id: schedule.id, dueAt: schedule.dueAt, mediaEvidence }), { flag: "wx" });
    const cli = process.env.CYPRIAN_RECOVERY_FIREBASE_CLI;
    assert.ok(cli && /[\\/]firebase-tools[\\/]lib[\\/]bin[\\/]firebase\.js$/.test(cli));
    const exporter = spawn(process.execPath, [cli, "emulators:export", fileURLToPath(backupDir),
      "--project", projectId, "--config", fileURLToPath(new URL("firebase.recovery.json", workspace))],
    { cwd: fileURLToPath(workspace), stdio: "inherit", windowsHide: true });
    assert.equal(await waitForExit(exporter), 0);
    await Promise.all([
      auth.updateUser(uid, { disabled: true }),
      lead.update({ nome: "Alteração posterior ao backup" }),
      bucket.file(mediaPath).save(Buffer.from("Arquivo alterado depois da cópia."), { resumable: false, contentType: "text/plain" }),
      afterSnapshot.set({ tenantId, createdAfterExport: true }),
    ]);
    await sessionFor(uid, 400);
    console.log("Cópia criada antes de mudanças comprovadas na origem, com a conta de teste desativada após a exportação.");
  } else {
    const expected = JSON.parse(await readFile(baseline, "utf8"));
    assert.equal(expected.mediaEvidence.digest, hash(originalBytes));
    assert.equal((await afterSnapshot.get()).exists, false);
    await check(mediaPathApi, owner, 404);
    const [bytes] = await bucket.file(mediaPath).download();
    assert.equal(hash(bytes), expected.mediaEvidence.digest, "Os bytes do anexo precisam existir na cópia recuperada.");
    await assert.rejects(rebindRestoredMedia({ db, bucket, projectId, evidence: { ...expected.mediaEvidence, digest: "0".repeat(64) } }),
      /Conteúdo do arquivo diferente/);
    const result = await rebindRestoredMedia({ db, bucket, projectId, evidence: expected.mediaEvidence });
    assert.equal(result.repaired, true);
    assert.notEqual(result.previous, result.restored);
    assert.equal((await rebindRestoredMedia({ db, bucket, projectId, evidence: expected.mediaEvidence })).repaired, false);
    console.log("Arquivo copiado com conteúdo idêntico. A restauração mudou a geração da mensagem e o vínculo foi reparado com evidência.");
    await verify(owner, foreign, expected);
    console.log("Restauração verificada por login novo e APIs da Cyprian. CRM, arquivo, reunião e protocolo com complemento recuperados.");
    console.log("O agendamento antigo permaneceu preservado para revisão, sem retomar o envio automaticamente.");
    console.log("A conta de outra empresa recebeu acesso negado. A rotina de envio ficou fechada no ambiente restaurado.");
  }
} finally {
  server.kill();
  await db.terminate();
  await deleteApp(admin);
}
