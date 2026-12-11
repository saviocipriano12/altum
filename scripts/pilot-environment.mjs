import { getAuthEmailSender } from "../lib/auth-email-sender.mjs";

const productionHosts = new Set(["cyprian.company", "www.cyprian.company", "altumia.com.br", "www.altumia.com.br"]);
const projectIdPattern = /^(?!demo-)[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const emulatorKeys = [
  "ALTUM_QA_EMULATORS", "FIREBASE_AUTH_EMULATOR_HOST", "FIRESTORE_EMULATOR_HOST",
  "FIREBASE_STORAGE_EMULATOR_HOST", "STORAGE_EMULATOR_HOST",
];

/** @param {NodeJS.ProcessEnv} env */
export function isPilotEnvironment(env) {
  return env.VERCEL_TARGET_ENV === "homologacao" || Boolean(env.CYPRIAN_PILOT_ORIGIN?.trim()) ||
    (env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "codex/cyprian-rebrand");
}

/** @param {string} value */
function httpsOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.pathname === "/" && !url.username && !url.password &&
        !url.search && !url.hash && !url.port &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(url.hostname)) return url;
  } catch { /* An empty or malformed value cannot be used in callbacks. */ }
  return null;
}

/** Checks configuration only. The result contains variable names, never values.
 * @param {NodeJS.ProcessEnv} env */
export function checkPilotEnvironment(env) {
  /** @param {string} key */
  const read = key => env[key]?.trim() || "";
  /** @type {Set<string>} */
  const errors = new Set();

  if (env.VERCEL_ENV === "production" || env.VERCEL_TARGET_ENV === "production") {
    errors.add("O ambiente de homologação está configurado em um destino de produção da Vercel.");
  }
  for (const key of emulatorKeys) {
    if (read(key) && (key !== "ALTUM_QA_EMULATORS" || read(key) === "1")) errors.add(`${key} ativa um emulador local.`);
  }

  const origin = httpsOrigin(read("CYPRIAN_PILOT_ORIGIN"));
  if (!origin || productionHosts.has(origin.hostname) || origin.hostname.endsWith(".localhost") ||
      origin.hostname === read("VERCEL_PROJECT_PRODUCTION_URL").toLowerCase()) {
    errors.add("CYPRIAN_PILOT_ORIGIN deve indicar um domínio HTTPS próprio da homologação.");
  }
  for (const key of ["NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_APP_URL", "APP_URL", "ALTUM_PUBLIC_URL", "ALTUM_MCP_BASE_URL"]) {
    const value = read(key);
    if ((key === "NEXT_PUBLIC_SITE_URL" || value) && (!origin || httpsOrigin(value)?.origin !== origin.origin)) {
      errors.add(`${key} deve usar a mesma origem de CYPRIAN_PILOT_ORIGIN.`);
    }
  }

  const projectId = read("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
  const productionId = read("CYPRIAN_PRODUCTION_FIREBASE_PROJECT_ID");
  if (!projectIdPattern.test(productionId)) errors.add("Informe CYPRIAN_PRODUCTION_FIREBASE_PROJECT_ID para comparar os ambientes.");
  if (!projectIdPattern.test(projectId) || projectId === productionId) {
    errors.add("NEXT_PUBLIC_FIREBASE_PROJECT_ID deve indicar um projeto Firebase separado da produção.");
  }
  if (read("FIREBASE_PROJECT_ID") && read("FIREBASE_PROJECT_ID") !== projectId) {
    errors.add("FIREBASE_PROJECT_ID não corresponde ao Firebase Web da homologação.");
  }
  if (![projectId + ".firebaseapp.com", origin?.hostname].includes(read("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN"))) {
    errors.add("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN deve usar o projeto Firebase ou o domínio da homologação.");
  }
  if (!read("NEXT_PUBLIC_FIREBASE_API_KEY")) errors.add("Informe NEXT_PUBLIC_FIREBASE_API_KEY da homologação.");
  const senderId = read("NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID");
  const appId = /^1:(\d+):web:[a-f0-9]+$/i.exec(read("NEXT_PUBLIC_FIREBASE_APP_ID"));
  if (!appId || appId[1] !== senderId) {
    errors.add("NEXT_PUBLIC_FIREBASE_APP_ID e NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID devem corresponder ao mesmo app Web.");
  }
  const buckets = new Set([projectId + ".appspot.com", projectId + ".firebasestorage.app"]);
  for (const key of ["NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET", "FIREBASE_STORAGE_BUCKET"]) {
    const bucket = read(key);
    if ((key === "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET" || bucket) && !buckets.has(bucket)) {
      errors.add(`${key} deve usar o bucket padrão do projeto de homologação.`);
    }
  }

  const rawAccount = read("FIREBASE_SERVICE_ACCOUNT_KEY");
  let account;
  if (rawAccount) {
    try { account = JSON.parse(rawAccount); } catch { /* Reject malformed credentials without printing them. */ }
  } else {
    account = {
      project_id: read("FIREBASE_PROJECT_ID") || projectId,
      client_email: read("FIREBASE_CLIENT_EMAIL"),
      private_key: read("FIREBASE_PRIVATE_KEY"),
    };
  }
  if (account?.project_id !== projectId || typeof account?.client_email !== "string" ||
      !account.client_email.endsWith("@" + projectId + ".iam.gserviceaccount.com") ||
      typeof account?.private_key !== "string" || !account.private_key.trim()) {
    errors.add("A credencial do Firebase Admin deve pertencer ao mesmo projeto da homologação.");
  }

  if (!/^https:\/\/(?:api-sandbox|sandbox)\.asaas\.com\/v3\/?$/.test(read("ASAAS_API_URL"))) {
    errors.add("ASAAS_API_URL deve usar a API de testes do Asaas.");
  }
  if (Boolean(read("ASAAS_API_KEY")) !== Boolean(read("ASAAS_WEBHOOK_TOKEN"))) {
    errors.add("Configure ASAAS_API_KEY e ASAAS_WEBHOOK_TOKEN juntos para testar o Asaas.");
  }
  const stripeKey = read("STRIPE_SECRET_KEY");
  const stripePublishable = read("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY");
  if ((stripeKey && !/^(?:sk|rk)_test_/.test(stripeKey)) ||
      (stripePublishable && !stripePublishable.startsWith("pk_test_"))) {
    errors.add("STRIPE_SECRET_KEY e NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY devem ser chaves de teste.");
  }
  const evolutionUrl = read("EVOLUTION_API_URL");
  if (evolutionUrl || read("EVOLUTION_API_KEY")) {
    const evolution = httpsOrigin(evolutionUrl);
    if (!evolution || evolution.hostname === "evolution.altumia.com.br" || !read("EVOLUTION_API_KEY")) {
      errors.add("Use EVOLUTION_API_URL e EVOLUTION_API_KEY de uma instância de testes do WhatsApp.");
    }
  }
  if (read("RESEND_API_KEY") && !getAuthEmailSender(env.AUTH_EMAIL_FROM)) {
    errors.add("AUTH_EMAIL_FROM deve indicar o remetente usado para os testes de e-mail.");
  }
  return [...errors];
}
