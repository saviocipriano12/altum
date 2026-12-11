import { NextResponse } from "next/server";
import { adminAuth } from "@/app/lib/server/firebase-admin";
import { hasTrustedAuthEmailOrigin, sendVerificationEmail } from "@/lib/server/auth-email";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";
import { getBearerToken, requireFirebaseUser, SelfServiceAuthError } from "@/lib/server/self-service-auth";
import { AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, clientAccessContext } from "@/lib/client-access";

export async function POST(req: Request) {
  try {
    if (!hasTrustedAuthEmailOrigin(req)) {
      return NextResponse.json({ error: "Origem nao autorizada." }, { status: 403 });
    }
    const actor = await requireFirebaseUser(req);
    await assertPublicRateLimit(req, {
      scope: "auth_email_verification",
      subject: actor.uid,
      limit: 5,
      windowMs: 15 * 60 * 1000,
    });

    const user = await adminAuth.getUser(actor.uid);
    if (user.emailVerified) return NextResponse.json({ ok: true, alreadyVerified: true });
    if (!user.email) {
      return NextResponse.json({ error: "A conta nao possui um e-mail valido." }, { status: 400 });
    }

    const body = await req.json().catch(() => null) as { next?: unknown; tenantId?: unknown } | null;
    const continuation = clientAccessContext(
      typeof body?.next === "string" ? body.next : undefined,
      typeof body?.tenantId === "string" ? body.tenantId : undefined,
    );
    await sendVerificationEmail({ email: user.email, name: user.displayName, idToken: getBearerToken(req), ...continuation });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json(
        { error: error.message, code: "rate_limited" },
        { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } }
      );
    }
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("Falha ao enviar verificacao de e-mail:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json(
      { error: AUTH_EMAIL_TEMPORARILY_UNAVAILABLE, code: "auth_email_unavailable" },
      { status: 503 }
    );
  }
}
