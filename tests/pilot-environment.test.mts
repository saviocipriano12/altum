import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { checkPilotEnvironment, isPilotEnvironment } from "../scripts/pilot-environment.mjs";

const origin = "https://homologacao.cyprian.company";
const projectId = "cyprian-isolation-example";
const productionId = "cyprian-production-example";
const fixtureSecret = "never-print-this-fictitious-credential";

const staging = {
  VERCEL_ENV: "preview",
  VERCEL_TARGET_ENV: "homologacao",
  VERCEL_PROJECT_PRODUCTION_URL: "cyprian.company",
  CYPRIAN_PILOT_ORIGIN: origin,
  CYPRIAN_PRODUCTION_FIREBASE_PROJECT_ID: productionId,
  NEXT_PUBLIC_SITE_URL: origin,
  NEXT_PUBLIC_APP_URL: origin + "/",
  APP_URL: origin,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: projectId + ".firebaseapp.com",
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: projectId + ".firebasestorage.app",
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: "123456789",
  NEXT_PUBLIC_FIREBASE_APP_ID: "1:123456789:web:aabbcc",
  NEXT_PUBLIC_FIREBASE_API_KEY: "example-web-key",
  FIREBASE_PROJECT_ID: projectId,
  FIREBASE_CLIENT_EMAIL: "qa-bot@" + projectId + ".iam.gserviceaccount.com",
  FIREBASE_PRIVATE_KEY: fixtureSecret,
  ASAAS_API_URL: "https://api-sandbox.asaas.com/v3",
};

test("pilot mode is explicit and permits Firebase credentials from either supported configuration", () => {
  assert.equal(isPilotEnvironment(staging), true);
  assert.equal(isPilotEnvironment({ VERCEL_TARGET_ENV: "homologacao" }), true);
  assert.equal(isPilotEnvironment({ CYPRIAN_PILOT_ORIGIN: origin }), true);
  assert.equal(isPilotEnvironment({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/cyprian-rebrand" }), true);
  assert.equal(isPilotEnvironment({ VERCEL_TARGET_ENV: "preview" }), false);
  assert.equal(isPilotEnvironment({ VERCEL_ENV: "production" }), false);
  assert.deepEqual(checkPilotEnvironment(staging), []);
  const jsonAccount = {
    project_id: projectId,
    client_email: staging.FIREBASE_CLIENT_EMAIL,
    private_key: fixtureSecret,
  };
  assert.deepEqual(checkPilotEnvironment({
    ...staging, FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(jsonAccount), FIREBASE_PRIVATE_KEY: undefined,
    FIREBASE_CLIENT_EMAIL: undefined, ASAAS_API_KEY: fixtureSecret, ASAAS_WEBHOOK_TOKEN: fixtureSecret,
    STRIPE_SECRET_KEY: "sk_test_fixture", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_fixture",
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: projectId + ".appspot.com",
    RESEND_API_KEY: fixtureSecret, AUTH_EMAIL_FROM: "Cyprian <qa@example.invalid>",
  }), []);
});

test("a pilot cannot point callbacks at a production domain or run as a production deployment", () => {
  for (const env of [
    { ...staging, CYPRIAN_PILOT_ORIGIN: "https://altumia.com.br" },
    { ...staging, CYPRIAN_PILOT_ORIGIN: "https://preview.example.net", VERCEL_PROJECT_PRODUCTION_URL: "preview.example.net" },
    { ...staging, CYPRIAN_PILOT_ORIGIN: "https://localhost" },
    { ...staging, CYPRIAN_PILOT_ORIGIN: origin + "/callback" },
    { ...staging, CYPRIAN_PILOT_ORIGIN: origin + "?token=" + fixtureSecret },
  ]) {
    assert.match(checkPilotEnvironment(env).join("\n"), /CYPRIAN_PILOT_ORIGIN/);
  }
  for (const change of [{ VERCEL_TARGET_ENV: "production" }, { VERCEL_ENV: "production" }]) {
    assert.match(checkPilotEnvironment({ ...staging, ...change }).join("\n"), /destino de produção/);
  }
  const errors = checkPilotEnvironment({ ...staging, ALTUM_PUBLIC_URL: "https://cyprian.company",
    APP_URL: "https://www.altumia.com.br", NEXT_PUBLIC_SITE_URL: undefined }).join("\n");
  for (const key of ["ALTUM_PUBLIC_URL", "APP_URL", "NEXT_PUBLIC_SITE_URL"]) assert.match(errors, new RegExp(key));
});

test("the check rejects Firebase production credentials, storage and emulators before serving customers", () => {
  const errors = checkPilotEnvironment({
    ...staging, NEXT_PUBLIC_FIREBASE_PROJECT_ID: productionId, NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: "other.appspot.com",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: productionId + ".firebaseapp.com",
    FIREBASE_STORAGE_BUCKET: "unverified-bucket.firebasestorage.app", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: "234567890", FIREBASE_SERVICE_ACCOUNT_KEY: fixtureSecret,
  }).join("\n");
  for (const config of ["NEXT_PUBLIC_FIREBASE_PROJECT_ID", "FIREBASE_PROJECT_ID", "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
    "FIREBASE_STORAGE_BUCKET", "FIREBASE_AUTH_EMULATOR_HOST", "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID", "Firebase Admin"]) {
    assert.match(errors, new RegExp(config));
  }
  assert.doesNotMatch(errors, new RegExp(fixtureSecret));
  assert.match(checkPilotEnvironment({ ...staging, FIREBASE_CLIENT_EMAIL: "bot@" + productionId + ".iam.gserviceaccount.com" }).join("\n"), /Firebase Admin/);
});

test("pilot readiness rejects live payment and WhatsApp configuration without printing credentials", () => {
  const env = {
    ...staging, ASAAS_API_URL: "https://api.asaas.com/v3", ASAAS_API_KEY: fixtureSecret,
    STRIPE_SECRET_KEY: "sk_live_" + fixtureSecret, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_fixture",
    RESEND_API_KEY: fixtureSecret, EVOLUTION_API_URL: "https://evolution.altumia.com.br", EVOLUTION_API_KEY: fixtureSecret,
  };
  const run = spawnSync(process.execPath, ["scripts/check-saas-readiness.mjs", "--pilot"], { env, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stdout, "");
  for (const key of ["ASAAS_API_URL", "ASAAS_WEBHOOK_TOKEN", "STRIPE_SECRET_KEY", "AUTH_EMAIL_FROM", "EVOLUTION_API_URL"]) {
    assert.match(run.stderr, new RegExp(key));
  }
  assert.doesNotMatch(run.stderr, new RegExp(fixtureSecret));
  const valid = spawnSync(process.execPath, ["scripts/check-saas-readiness.mjs", "--pilot"], { env: staging, encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /Configuração de homologação aprovada/);
});

test("DNS readiness identifies unavailable callback, Evolution and mail domains without echoing configuration", () => {
  const override = `globalThis.fetch = async input => {
      const url = new URL(input);
      if (url.origin !== "https://dns.google") throw new Error("Unexpected host");
      const host = url.searchParams.get("name");
      const type = Number(url.searchParams.get("type"));
      if (host.endsWith(".legacy.invalid")) return Response.json({ Status: 3 });
      const hasRecord = type === 28 || (type === 1 && host !== "gateway.v6.invalid");
      return Response.json({ Status: 0, Answer: hasRecord ? [{ type }] : [] });
    };`;
  const run = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(override)}`, "scripts/check-saas-readiness.mjs", "--dns",
  ], { env: { VERCEL_ENV: "production", ...env }, encoding: "utf8" });

  const missing = run({
    NEXT_PUBLIC_SITE_URL: "https://site.current.invalid",
    APP_URL: "https://callback.legacy.invalid",
    NEXT_PUBLIC_APP_URL: `https://user:${fixtureSecret}@not-a-public-callback.invalid`,
    EVOLUTION_API_URL: `https://gateway.legacy.invalid/${fixtureSecret}`,
    AUTH_EMAIL_FROM: `${fixtureSecret} <sender@conta.legacy.invalid>`,
  });
  assert.equal(missing.status, 1, missing.stderr);
  for (const key of ["APP_URL", "NEXT_PUBLIC_APP_URL", "EVOLUTION_API_URL", "AUTH_EMAIL_FROM"]) {
    assert.match(missing.stdout, new RegExp(`FALTA - ${key}:`));
  }
  assert.doesNotMatch(missing.stdout + missing.stderr, new RegExp(fixtureSecret));

  const healthy = run({ NEXT_PUBLIC_SITE_URL: "https://site.current.invalid", APP_URL: "https://site.current.invalid",
    EVOLUTION_API_URL: "https://gateway.v6.invalid", AUTH_EMAIL_FROM: "Cyprian <sender@conta.current.invalid>" });
  assert.equal(healthy.status, 0, healthy.stderr);
  assert.match(healthy.stdout, /OK - EVOLUTION_API_URL: DNS conferido/);
  assert.match(healthy.stdout, /OK - AUTH_EMAIL_FROM: DNS conferido/);
  assert.match(healthy.stdout, /entrega do e-mail no piloto/);
});

test("Next applies noindex across a pilot and refuses misconfigured pilot builds", () => {
  const program = `const { default: config } = require("./next.config.ts");
    config.headers().then(headers => console.log(JSON.stringify(headers)));`;
  const readConfig = (env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, ["--import", "tsx", "-e", program], { env, encoding: "utf8" });
  const production = readConfig({ VERCEL_ENV: "production" });
  assert.equal(production.status, 0, production.stderr);
  const mainHeaders = (output: string) => JSON.parse(output).find((rule: { source: string }) => rule.source === "/(.*)").headers;
  assert.equal(mainHeaders(production.stdout).some((header: { key: string }) => header.key === "X-Robots-Tag"), false);
  const pilot = readConfig(staging);
  assert.equal(pilot.status, 0, pilot.stderr);
  assert.ok(mainHeaders(pilot.stdout).some((header: { key: string; value: string }) =>
    header.key === "X-Robots-Tag" && header.value.includes("noindex")));
  const badPilot = readConfig({ ...staging, ASAAS_API_URL: "https://api.asaas.com/v3" });
  assert.equal(badPilot.status, 1);
  assert.match(badPilot.stderr, /Configuração de homologação inválida.*ASAAS_API_URL/s);
  assert.doesNotMatch(badPilot.stderr, new RegExp(fixtureSecret));
  const unconfiguredBranch = readConfig({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "codex/cyprian-rebrand" });
  assert.equal(unconfiguredBranch.status, 1);
  assert.match(unconfiguredBranch.stderr, /CYPRIAN_PILOT_ORIGIN/);
});

test("pilot metadata does not publish a site URL list or advertise a sitemap", () => {
  const program = `const { default: robots } = require("./app/robots.ts");
    const { default: sitemap } = require("./app/sitemap.ts");
    sitemap().then(entries => console.log(JSON.stringify({ robots: robots(), entries })));`;
  const readMetadata = (env: NodeJS.ProcessEnv) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "-e", program], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };

  const preview = readMetadata(staging);
  assert.equal(preview.robots.sitemap, undefined);
  assert.equal(preview.robots.host, undefined);
  assert.deepEqual(preview.entries, []);

  const live = readMetadata({ VERCEL_ENV: "production", NEXT_PUBLIC_SITE_URL: "https://cyprian.company" });
  assert.equal(live.robots.sitemap, "https://cyprian.company/sitemap.xml");
  assert.ok(live.entries.some(({ url }: { url: string }) => url === "https://cyprian.company/plataforma"));
});
