import nextEnv from "@next/env";
import { access } from "node:fs/promises";
import { isIP } from "node:net";
import process from "node:process";
import { getAuthEmailSender } from "../lib/auth-email-sender.mjs";
import { checkPilotEnvironment, isPilotEnvironment } from "./pilot-environment.mjs";

const { loadEnvConfig } = nextEnv;

loadEnvConfig(process.cwd());

const requiredGroups = [
  {
    name: "URL publica",
    keys: ["NEXT_PUBLIC_SITE_URL"],
  },
  {
    name: "Firebase Web",
    keys: [
      "NEXT_PUBLIC_FIREBASE_API_KEY",
      "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
      "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
      "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
      "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
      "NEXT_PUBLIC_FIREBASE_APP_ID",
    ],
  },
  {
    name: "Firebase Admin",
    alternatives: [
      ["FIREBASE_SERVICE_ACCOUNT_KEY"],
      ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"],
    ],
  },
  {
    name: "E-mail transacional Resend",
    keys: ["RESEND_API_KEY", "AUTH_EMAIL_FROM"],
  },
  {
    name: "Asaas",
    keys: ["ASAAS_API_URL", "ASAAS_API_KEY", "ASAAS_WEBHOOK_TOKEN"],
  },
  {
    name: "Criptografia",
    keys: ["SECRET_ENCRYPTION_KEY"],
  },
];

const recommendedGroups = [
  {
    name: "Jobs internos",
    keys: ["CRON_SECRET"],
  },
  {
    name: "Google Search Console",
    keys: ["NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION"],
  },
  {
    name: "Firebase App Check",
    keys: ["NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY"],
  },
];

const requiredFiles = [
  "firestore.rules",
  "storage.rules",
  "public/llms.txt",
  "app/robots.ts",
  "app/sitemap.ts",
];

function missingKeys(group) {
  if (group.alternatives) {
    const configured = group.alternatives.some((alternative) =>
      alternative.every((key) => String(process.env[key] || "").trim())
    );
    return configured ? [] : [group.alternatives.map((alternative) => alternative.join(" + ")).join(" OU ")];
  }
  return group.keys.filter((key) => key === "AUTH_EMAIL_FROM"
    ? !getAuthEmailSender(process.env[key])
    : !String(process.env[key] || "").trim());
}

function printGroup(group, required) {
  const missing = missingKeys(group);
  const ok = missing.length === 0;
  const prefix = ok ? "OK" : required ? "FALTA" : "RECOMENDADO";
  console.log(`${prefix} - ${group.name}${ok ? "" : `: ${missing.join(", ")}`}`);
  return ok;
}

async function fileExists(path) {
  try {
    await access(path);
    console.log(`OK - arquivo ${path}`);
    return true;
  } catch {
    console.log(`FALTA - arquivo ${path}`);
    return false;
  }
}

function urlHostname(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.hostname.replace(/^\[|\]$/g, "");
  } catch {
    return null;
  }
}

async function checkReleaseDns() {
  const addresses = new Map();
  const urlKeys = ["NEXT_PUBLIC_SITE_URL", ...["APP_URL", "NEXT_PUBLIC_APP_URL", "EVOLUTION_API_URL"]
    .filter(key => process.env[key]?.trim())];

  async function queryDns(hostname, type) {
    const url = new URL("https://dns.google/resolve");
    url.search = new URLSearchParams({ name: hostname, type: String(type) });
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Consulta DNS indisponível.");
    const result = await response.json();
    if (result.Status !== 0 && result.Status !== 3) throw new Error("Resposta DNS inconclusiva.");
    return { exists: result.Status === 0, hasRecord: result.Answer?.some(answer => answer.type === type) === true };
  }

  async function checkAddress(key) {
    const hostname = urlHostname(process.env[key]);
    if (!hostname) return { key, failure: "informe uma URL HTTP ou HTTPS válida" };
    if (isIP(hostname)) return { key, literal: true };
    if (!addresses.has(hostname)) {
      addresses.set(hostname, Promise.allSettled([queryDns(hostname, 1), queryDns(hostname, 28)]));
    }
    const responses = await addresses.get(hostname);
    if (responses.some(response => response.status === "fulfilled" && response.value.hasRecord)) return { key };
    const missing = responses.every(response => response.status === "fulfilled");
    return { key, failure: missing ? "o endereço não resolve no DNS" : "não foi possível confirmar o endereço no DNS" };
  }

  async function checkSender() {
    const key = "AUTH_EMAIL_FROM";
    const sender = getAuthEmailSender(process.env[key]);
    if (!sender) return { key, failure: "informe o remetente configurado no provedor de e-mail" };
    try {
      // An email subdomain can exist without its own SOA record.
      if (!(await queryDns(sender.domain, 6)).exists) return { key, failure: "o domínio do remetente não resolve no DNS" };
    } catch {
      return { key, failure: "não foi possível confirmar o domínio do remetente no DNS" };
    }
    return { key };
  }

  const results = await Promise.all([...urlKeys.map(checkAddress), checkSender()]);
  for (const { key, failure, literal } of results) {
    console.log(failure ? `FALTA - ${key}: ${failure}.` : literal ? `OK - ${key}: endereço IP, sem consulta DNS.` : `OK - ${key}: DNS conferido.`);
  }
  if (results.some(result => result.failure)) {
    process.exitCode = 1;
    return;
  }
  console.log("Confirme também uma sessão do WhatsApp e a entrega do e-mail no piloto.");
}

async function run() {
  const authEmailProvider = process.env.AUTH_EMAIL_PROVIDER?.trim() || "resend";
  if (!["firebase", "resend"].includes(authEmailProvider)) {
    console.error("FALTA - AUTH_EMAIL_PROVIDER deve ser firebase ou resend.");
    process.exit(1);
  }
  if (process.argv.includes("--pilot") || isPilotEnvironment(process.env)) {
    const failures = checkPilotEnvironment(process.env);
    for (const failure of failures) console.error(`FALTA - ${failure}`);
    if (failures.length) process.exit(1);
    if (process.argv.includes("--pilot")) {
      console.log("Configuração de homologação aprovada. Valide os provedores e os fluxos no ambiente publicado.");
      if (!process.argv.includes("--dns")) return;
    }
  }
  if (process.argv.includes("--dns")) {
    await checkReleaseDns();
    return;
  }
  console.log("Prontidao SaaS (valores secretos nao sao exibidos)\n");
  const requiredEnvOk = requiredGroups.map((group) => printGroup(group, true)).every(Boolean);
  recommendedGroups.forEach((group) => printGroup(group, false));
  const filesOk = (await Promise.all(requiredFiles.map(fileExists))).every(Boolean);

  if (!requiredEnvOk || !filesOk) {
    console.error("\nGate local reprovado: complete os itens marcados como FALTA.");
    process.exit(1);
  }

  console.log("\nGate local aprovado. Ainda execute os testes externos documentados em docs/GO_LIVE_GATES_EXTERNOS.md.");
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
