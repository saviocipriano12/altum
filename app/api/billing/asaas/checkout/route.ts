import { NextResponse } from "next/server";
import { BILLING_TERMS_VERSION } from "@/lib/subscription-lifecycle";
import { getDefaultTenantMembershipForUser, getTenantMembershipForUser } from "@/lib/server/tenant";
import { getPlatformPlan } from "@/lib/server/platform-plans";
import { requireFirebaseUser, SelfServiceAuthError } from "@/lib/server/self-service-auth";
import { isValidBrazilianDocument, normalizeBrazilianDocument } from "@/lib/brazilian-document";
import { AsaasCheckoutOpeningError, finishAsaasCheckoutOpening, markAsaasCheckoutOpening, reserveAsaasCheckout } from "@/lib/server/asaas-checkout-opening";

function clean(value: unknown, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function reviewingCheckout() {
  return NextResponse.json({ error: "A abertura do checkout está em conferência. Atualize a assinatura para acompanhar.",
    code: "checkout_opening" }, { status: 409 });
}

export async function POST(req: Request) {
  let attemptId: string | undefined;
  try {
    const actor = await requireFirebaseUser(req);
    const body = await req.json().catch(() => null) as { planId?: unknown; cpfCnpj?: unknown; tenantId?: unknown; termsVersion?: unknown } | null;
    if (!body) return NextResponse.json({ error: "Selecione um plano para continuar." }, { status: 400 });
    const requestedTenantId = clean(body.tenantId, 180);
    const membership = requestedTenantId
      ? await getTenantMembershipForUser(actor.uid, requestedTenantId)
      : await getDefaultTenantMembershipForUser(actor.uid);
    if (!membership || membership.status !== "active") {
      return NextResponse.json({ error: "Conta da empresa não encontrada." }, { status: 403 });
    }
    if (membership.role !== "client_owner" && membership.role !== "client_admin") {
      return NextResponse.json({ error: "Apenas o responsável pela conta pode contratar um plano." }, { status: 403 });
    }
    if (body.termsVersion !== BILLING_TERMS_VERSION) {
      return NextResponse.json({ error: "Leia e aceite os termos da assinatura antes de continuar. Atualize a página se necessário." }, { status: 400 });
    }
    const cpfCnpj = normalizeBrazilianDocument(body.cpfCnpj);
    if (cpfCnpj && !isValidBrazilianDocument(cpfCnpj)) {
      return NextResponse.json({ error: "Informe um CPF ou CNPJ válido para o checkout seguro." }, { status: 400 });
    }
    const plan = await getPlatformPlan(body.planId);
    if (!plan || !plan.active || !plan.checkoutEnabled || typeof plan.monthlyPrice !== "number" || plan.monthlyPrice <= 0) {
      return NextResponse.json({ error: "Este plano não está disponível para checkout." }, { status: 400 });
    }

    const apiKey = clean(process.env.ASAAS_API_KEY, 500);
    const apiUrl = (clean(process.env.ASAAS_API_URL) || "https://api.asaas.com/v3").replace(/\/+$/, "");
    const siteUrl = (clean(process.env.NEXT_PUBLIC_SITE_URL) || "https://cyprian.company").replace(/\/+$/, "");
    const reservation = await reserveAsaasCheckout({
      tenantId: membership.tenantId, userId: actor.uid, plan: { ...plan, monthlyPrice: plan.monthlyPrice },
      apiUrl, siteUrl, configured: Boolean(apiKey), ...(cpfCnpj ? { billingDocumentLast4: cpfCnpj.slice(-4) } : {}),
    });
    if (reservation.reused) return NextResponse.json({ ok: true, checkoutUrl: reservation.checkoutUrl, reused: true });
    attemptId = reservation.attemptId;

    const response = await fetch(apiUrl + "/checkouts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Cyprian/1.0 (SaaS checkout)", access_token: apiKey },
      body: JSON.stringify(reservation.payload), cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const rejected = [400, 401, 403].includes(response.status);
      await markAsaasCheckoutOpening(attemptId, rejected);
      console.warn("Asaas checkout request was not accepted", { status: response.status, attemptId });
      if (!rejected) return reviewingCheckout();
      const errorMessage = response.status === 401 || response.status === 403
        ? "O Asaas recusou a integração de pagamento. Fale com o suporte da Cyprian."
        : "O Asaas recusou os dados do checkout. Tente novamente ou fale com a Cyprian.";
      return NextResponse.json({ error: errorMessage, code: "asaas_checkout_rejected" }, { status: 502 });
    }

    const payload = await response.json().catch(() => null) as { id?: unknown } | null;
    const checkoutId = typeof payload?.id === "string" ? payload.id : "";
    const checkoutUrl = await finishAsaasCheckoutOpening(attemptId, checkoutId);
    if (!checkoutUrl) {
      await markAsaasCheckoutOpening(attemptId, false);
      return reviewingCheckout();
    }
    return NextResponse.json({ ok: true, checkoutUrl });
  } catch (error) {
    if (error instanceof SelfServiceAuthError || error instanceof AsaasCheckoutOpeningError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.warn("Falha ao iniciar checkout Asaas", { attemptId });
    if (attemptId) {
      await markAsaasCheckoutOpening(attemptId, false).catch(() => undefined);
      return reviewingCheckout();
    }
    return NextResponse.json({ error: "Falha ao iniciar pagamento." }, { status: 500 });
  }
}
