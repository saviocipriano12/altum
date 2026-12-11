import "server-only";

import crypto from "node:crypto";
import { Resend } from "resend";
import { adminAuth } from "@/app/lib/server/firebase-admin";
import { getAuthEmailSender } from "@/lib/auth-email-sender.mjs";
import { clientLoginHref, clientVerificationHref } from "@/lib/client-access";

type AuthEmailKind = "verification" | "password-reset";

export class AuthEmailConfigurationError extends Error {}
export class AuthEmailDeliveryError extends Error {}

function clean(value: unknown, max = 500) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function escapeHtml(value: unknown) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function getPublicSiteUrl() {
  const configured =
    clean(process.env.NEXT_PUBLIC_SITE_URL, 500) ||
    clean(process.env.NEXT_PUBLIC_APP_URL, 500) ||
    clean(process.env.APP_URL, 500) ||
    "https://cyprian.company";

  try {
    const parsed = new URL(configured);
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed.origin;
  } catch {
    // Use the same configuration error for invalid and unsupported URLs.
  }
  throw new AuthEmailConfigurationError("A URL publica da Cyprian e invalida.");
}

export function hasTrustedAuthEmailOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin || origin === new URL(req.url).origin) return true;
  // A URL interna pode ser reescrita pelo servidor ou proxy. As URLs públicas
  // dos links e a origem permitida devem usar a mesma configuração.
  try {
    return origin === getPublicSiteUrl();
  } catch {
    return false;
  }
}

function buildContinueUrl(kind: AuthEmailKind, continuation?: { next?: string | null; tenantId?: string }) {
  const pathname = kind === "verification" ? clientVerificationHref(continuation?.next, continuation?.tenantId)
    : clientLoginHref(continuation?.next, continuation?.tenantId);
  return new URL(pathname, getPublicSiteUrl()).toString();
}

/**
 * O Firebase Admin assina o codigo de uso unico. Como o Console atualmente
 * falha ao salvar a URL acionavel, preservamos todos os parametros assinados
 * e trocamos somente a pagina que processa a acao.
 */
function buildCyprianActionUrl(firebaseActionLink: string) {
  const generated = new URL(firebaseActionLink);
  const custom = new URL("/cliente/acao-email", getPublicSiteUrl());
  const allowedParameters = ["mode", "oobCode", "apiKey", "continueUrl", "lang", "tenantId"];

  for (const parameter of allowedParameters) {
    const value = generated.searchParams.get(parameter);
    if (value) custom.searchParams.set(parameter, value);
  }
  if (!custom.searchParams.has("mode") || !custom.searchParams.has("oobCode")) {
    throw new AuthEmailConfigurationError("O Firebase gerou um link de acao incompleto.");
  }
  if (!custom.searchParams.has("lang")) custom.searchParams.set("lang", "pt-BR");
  return custom.toString();
}

function renderEmail(input: { kind: AuthEmailKind; name?: string; actionUrl: string }) {
  const name = clean(input.name, 120);
  const greeting = name ? `Olá, ${name}!` : "Olá!";
  const isVerification = input.kind === "verification";
  const title = isVerification ? "Confirme seu e-mail" : "Crie uma nova senha";
  const description = isVerification
    ? "Use o link abaixo para confirmar seu endereço e acessar sua empresa na Cyprian."
    : "Use o link abaixo para criar uma nova senha para sua conta na Cyprian.";
  const button = isVerification ? "Verificar meu e-mail" : "Redefinir minha senha";
  const expiry = isVerification
    ? "Se você não criou esta conta, ignore esta mensagem."
    : "Se você não solicitou a redefinição, ignore esta mensagem. Sua senha atual continua válida.";
  const safeActionUrl = escapeHtml(input.actionUrl);

  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head>
<body style="margin:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#211f1c">
  <div style="display:none;max-height:0;overflow:hidden">${description}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f6f3;padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background:#ffffff;border:1px solid #e5e2db;border-radius:20px">
        <tr><td style="padding:28px 24px 0">
          <div style="font-size:15px;font-weight:700">Cyprian</div>
          <h1 style="margin:16px 0 0;font-size:28px;line-height:1.2">${title}</h1>
        </td></tr>
        <tr><td style="padding:24px">
          <p style="margin:0 0 12px;font-size:16px;font-weight:600">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#514c45">${description}</p>
          <a href="${safeActionUrl}" style="display:inline-block;background:#ff823e;color:#211f1c;text-decoration:none;font-size:14px;font-weight:700;padding:14px 20px;border-radius:10px">${button}</a>
          <p style="margin:26px 0 8px;font-size:13px;line-height:1.6;color:#514c45">Se o botão não abrir, copie o endereço abaixo no navegador.</p>
          <p style="margin:0;word-break:break-all;font-size:12px;line-height:1.6;color:#514c45">${safeActionUrl}</p>
          <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e5e2db;font-size:13px;line-height:1.6;color:#514c45">${expiry}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = `${greeting}\n\n${description}\n\n${button}\n${input.actionUrl}\n\n${expiry}\n\nEquipe Cyprian`;
  return { html, text, subject: isVerification ? "Confirme seu e-mail na Cyprian" : "Redefina sua senha da Cyprian" };
}

export function hasAuthEmailDeliveryConfiguration() {
  if (!getAuthEmailTransport()) return false;
  try {
    getPublicSiteUrl();
    return true;
  } catch {
    return false;
  }
}

function getAuthEmailTransport() {
  const provider = process.env.AUTH_EMAIL_PROVIDER?.trim() || "resend";
  if (provider === "resend") {
    const apiKey = clean(process.env.RESEND_API_KEY, 500);
    const sender = getAuthEmailSender(process.env.AUTH_EMAIL_FROM);
    return apiKey && sender ? { provider, apiKey, from: sender.from } as const : null;
  }
  if (provider !== "firebase") return null;

  const apiKey = clean(process.env.NEXT_PUBLIC_FIREBASE_API_KEY, 500);
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!apiKey || !projectId || adminAuth.app.options.projectId !== projectId) return null;

  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (projectId.startsWith("demo-") !== Boolean(emulator)) return null;
  let endpoint = "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode";
  if (emulator) {
    const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(emulator);
    if (!loopback || Number(loopback[1]) < 1 || Number(loopback[1]) > 65535) return null;
    endpoint = `http://${emulator}/identitytoolkit.googleapis.com/v1/accounts:sendOobCode`;
  }

  const url = new URL(endpoint);
  url.searchParams.set("key", apiKey);
  return { provider, url } as const;
}

async function deliverResendAuthEmail({ apiKey, from }: { apiKey: string; from: string }, input: { kind: AuthEmailKind; to: string; name?: string; actionUrl: string }) {
  const replyTo = clean(process.env.AUTH_EMAIL_REPLY_TO, 300) || "suporte.altum@gmail.com";
  const content = renderEmail(input);
  const idempotencyKey = crypto.createHash("sha256").update(`${input.kind}|${input.to}|${input.actionUrl}`).digest("hex");
  const resend = new Resend(apiKey);
  const send = () => resend.emails.send({ from, to: input.to, replyTo, ...content }, { idempotencyKey: `cyprian-auth-${idempotencyKey}` });
  const first = await send();
  const failure = first.error;
  // Keep the same link and idempotency key if Resend received the first request but lost the response.
  const result = failure && (failure.statusCode === null || (failure.statusCode ?? 0) >= 500 || failure.name === "internal_server_error")
    ? await send() : first;

  if (result.error || !result.data?.id) {
    console.error("Falha ao enviar e-mail de autenticacao pela Resend:", {
      kind: input.kind,
      name: result.error?.name,
      status: result.error?.statusCode,
    });
    throw new AuthEmailDeliveryError("O e-mail de seguranca nao pode ser enviado agora.");
  }
}

type AuthEmailInput = { email: string; name?: string; next?: string | null; tenantId?: string };

async function deliverFirebaseAuthEmail(url: URL, action: { requestType: "VERIFY_EMAIL"; idToken: string }
  | { requestType: "PASSWORD_RESET"; email: string }, continueUrl: string) {
  let status: number | undefined;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Firebase-Locale": "pt-BR" },
      body: JSON.stringify({ ...action, continueUrl, canHandleCodeInApp: false }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    void response.body?.cancel().catch(() => undefined);
    if (response.ok) return;
    status = response.status;
  } catch {
    // Do not retry an ambiguous send or include the token or address in logs.
  }
  console.error("Falha ao enviar e-mail de autenticacao pelo Firebase:", { kind: action.requestType, status });
  throw new AuthEmailDeliveryError("O e-mail de seguranca nao pode ser enviado agora.");
}

async function sendAuthEmail(kind: AuthEmailKind, input: AuthEmailInput, idToken?: string) {
  const transport = getAuthEmailTransport();
  if (!transport) throw new AuthEmailConfigurationError("Provedor de e-mail de autenticacao indisponivel.");
  const settings = { url: buildContinueUrl(kind, input), handleCodeInApp: false };
  if (transport.provider === "firebase") {
    if (kind === "verification") {
      if (!idToken) throw new AuthEmailConfigurationError("Sessao ausente para enviar a verificacao.");
      return deliverFirebaseAuthEmail(transport.url, { requestType: "VERIFY_EMAIL", idToken }, settings.url);
    }
    return deliverFirebaseAuthEmail(transport.url, { requestType: "PASSWORD_RESET", email: input.email }, settings.url);
  }

  const firebaseLink = kind === "verification" ? await adminAuth.generateEmailVerificationLink(input.email, settings)
    : await adminAuth.generatePasswordResetLink(input.email, settings);
  await deliverResendAuthEmail(transport, { kind, to: input.email, name: input.name, actionUrl: buildCyprianActionUrl(firebaseLink) });
}

export function sendVerificationEmail(input: AuthEmailInput & { idToken: string }) {
  return sendAuthEmail("verification", input, input.idToken);
}

export function sendPasswordResetEmail(input: AuthEmailInput) {
  return sendAuthEmail("password-reset", input);
}
