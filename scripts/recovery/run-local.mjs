import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { access, mkdir, realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [cliPath, artifactPath] = process.argv.slice(2);
assert.ok(cliPath && artifactPath, "Informe o caminho do CLI do Firebase e o diretório dos resultados.");
const cli = await realpath(cliPath);
assert.match(cli.replaceAll("\\", "/"), /\/firebase-tools\/lib\/bin\/firebase\.js$/);
const root = fileURLToPath(new URL("../../", import.meta.url));
const config = join(root, "firebase.recovery.json");
await access(join(root, ".next", "BUILD_ID"));
const artifactRoot = resolve(artifactPath);
await mkdir(artifactRoot, { recursive: true });

const probe = createServer();
await new Promise((done, fail) => {
  probe.once("error", fail);
  probe.listen(48243, "127.0.0.1", () => probe.close(error => error ? fail(error) : done()));
});

const runId = randomUUID().replaceAll("-", "");
const project = "demo-cyprian-release-c3e8ddb";
const env = { ...process.env, CI: "true", FIREBASE_CLI_DISABLE_MOTD: "true", NEXT_TELEMETRY_DISABLED: "1",
  CYPRIAN_RECOVERY_FIREBASE_CLI: cli, CYPRIAN_RECOVERY_RUN_ID: runId,
  CYPRIAN_RECOVERY_PASSWORD: randomBytes(24).toString("hex") + "Aa!", CYPRIAN_RECOVERY_ARTIFACTS: artifactRoot };
delete env.JAVA_TOOL_OPTIONS;
const shared = [cli, "emulators:exec", "--only", "auth,firestore,storage", "--project", project, "--config", config];
const backup = join(artifactRoot, runId, "backup");
const start = Date.now();

function run(args) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: "inherit", windowsHide: true });
  return new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", code => code === 0 ? done() : fail(new Error(`Ensaio retornou ${code}`)));
  });
}

console.log(`Ensaio de recuperação ${runId}`);
await run([...shared, "node scripts/recovery/verify-local.mjs seed"]);
await access(join(backup, "firebase-export-metadata.json"));
await run([...shared, "--import", backup, "node scripts/recovery/verify-local.mjs verify"]);
console.log(`Ensaio concluído em ${Math.round((Date.now() - start) / 1_000)} segundos.`);
