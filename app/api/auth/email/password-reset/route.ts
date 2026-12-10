import { NextResponse } from "next/server";
import { hasAuthEmailDeliveryConfiguration, hasTrustedAuthEmailOrigin, sendPasswordResetEmail } from "@/lib/server/auth-email";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";
import { adminAuth } from "@/app/lib/server/firebase-admin";
import { AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, clientAccessContext } from "@/lib/client-access";

function normalizeEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase().slice(0, 180) : "";
}

export async function POST(req: Request) {
  try {
    if (!hasTrustedAuthEmailOrigin(req)) {
      return NextResponse.json({ error: "Origem nao autorizada." }, { status: 403 });
    }
    const body = await req.json().catch(() => null) as { email?: unknown; next?: unknown; tenantId?: unknown } | null;
    const email = normalizeEmail(body?.email);
    if (!email || !email.includes("@")) {
      return NextResponse.json({ error: "Informe um e-mail valido." }, { status: 400 });
    }

    // The transport is unavailable for every address. Check before looking up the account.
    if (!hasAuthEmailDeliveryConfiguration()) {
      return NextResponse.json({ error: AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, code: "auth_email_unavailable" }, { status: 503 });
    }

    await assertPublicRateLimit(req, {
      scope: "auth_password_reset",
      subject: email,
      limit: 4,
      windowMs: 15 * 60 * 1000,
    });

    try {
      const user = await adminAuth.getUserByEmail(email);
      if (!user.disabled) {
        const continuation = clientAccessContext(
          typeof body?.next === "string" ? body.next : undefined,
          typeof body?.tenantId === "string" ? body.tenantId : undefined,
        );
        await sendPasswordResetEmail({ email, name: user.displayName, ...continuation });
      }
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
      if (code !== "auth/user-not-found") {
        // A resposta publica permanece neutra para impedir enumeracao de contas.
        console.error("Falha interna na recuperacao de senha:", code || (error instanceof Error ? error.name : "erro inesperado"));
      }
    }

    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (error) {
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json(
        { error: error.message, code: "rate_limited" },
        { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } }
      );
    }
    console.error("Falha ao processar recuperacao de senha:", error instanceof Error ? error.name : "erro inesperado");
    // Resposta neutra inclusive em falhas internas para nao revelar contas existentes.
    return NextResponse.json({ ok: true }, { status: 202 });
  }
}
