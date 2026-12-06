import { BILLING_TERMS_VERSION } from "@/lib/subscription-lifecycle";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getDefaultTenantMembershipForUser, getTenantMembershipForUser } from "@/lib/server/tenant";
import { getPlatformPlan } from "@/lib/server/platform-plans";
import { requireFirebaseUser, SelfServiceAuthError, timestampToMillis } from "@/lib/server/self-service-auth";
import { buildAsaasCheckoutUrl, buildAsaasRecurringCheckoutPayload } from "@/lib/asaas-checkout";
import { isValidBrazilianDocument, normalizeBrazilianDocument } from "@/lib/brazilian-document";
import { PLATFORM_CATALOG_VERSION } from "@/lib/platform-plans";
import { canReuseAsaasCheckout, hasManagedAsaasSubscription } from "@/lib/asaas-checkout-state";
import { hasManagedStripeSubscription } from "@/lib/client-subscription-provider";

function clean(value: unknown, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    const body = (await req.json()) as { planId?: unknown; cpfCnpj?: unknown; tenantId?: unknown; termsVersion?: unknown };
    const requestedTenantId = clean(body.tenantId, 180);
    const membership = requestedTenantId
      ? await getTenantMembershipForUser(actor.uid, requestedTenantId)
      : await getDefaultTenantMembershipForUser(actor.uid);
    if (!membership || membership.status !== "active") {
      return NextResponse.json({ error: "Conta da empresa nao encontrada." }, { status: 403 });
    }
    if (membership.role !== "client_owner" && membership.role !== "client_admin") {
      return NextResponse.json({ error: "Apenas o responsavel pela conta pode contratar um plano." }, { status: 403 });
    }

    if (body.termsVersion !== BILLING_TERMS_VERSION) {
      return NextResponse.json({ error: "Leia e aceite os termos da assinatura antes de continuar. Atualize a pagina se necessario." }, { status: 400 });
    }
    const cpfCnpj = normalizeBrazilianDocument(body.cpfCnpj);
    if (cpfCnpj && !isValidBrazilianDocument(cpfCnpj)) {
      return NextResponse.json({ error: "Informe um CPF ou CNPJ valido para o checkout seguro." }, { status: 400 });
    }
    const plan = await getPlatformPlan(body.planId);
    if (
      !plan ||
      !plan.active ||
      !plan.checkoutEnabled ||
      typeof plan.monthlyPrice !== "number" ||
      plan.monthlyPrice <= 0
    ) {
      return NextResponse.json({ error: "Este plano nao esta disponivel para checkout." }, { status: 400 });
    }
    const monthlyPrice = plan.monthlyPrice;

    const apiKey = clean(process.env.ASAAS_API_KEY, 500);
    const apiUrl = clean(process.env.ASAAS_API_URL, 300) || "https://api.asaas.com/v3";
    const siteUrl = (clean(process.env.NEXT_PUBLIC_SITE_URL, 300) || "https://cyprian.company").replace(/\/$/, "");
    const tenantRef = adminDb.collection("tenants").doc(membership.tenantId);
    const tenantSnap = await tenantRef.get();
    const tenant = (tenantSnap.data() || {}) as Record<string, unknown>;
    if (hasManagedStripeSubscription(tenant)) {
      return NextResponse.json({ error: "Esta empresa possui uma assinatura Stripe. Abra o faturamento para gerenciá-la.",
        code: "subscription_already_exists" }, { status: 409 });
    }
    if (!apiKey) return NextResponse.json({ error: "Checkout temporariamente indisponivel." }, { status: 503 });
    if (tenant.billingOperationPending) {
      return NextResponse.json({ error: "Existe uma solicitação financeira em conferência. Fale com a Cyprian." }, { status: 409 });
    }
    const endedCancellation = tenant.billingStatus === "cancel_scheduled" && Boolean(timestampToMillis(tenant.accessEndsAt) && timestampToMillis(tenant.accessEndsAt)! <= Date.now());
    if (hasManagedAsaasSubscription({
      subscriptionId: tenant.asaasSubscriptionId,
      billingStatus: endedCancellation ? "cancelled" : tenant.billingStatus,
      billingProvider: tenant.billingProvider,
    })) {
      return NextResponse.json(
        { error: "Esta empresa ja possui uma assinatura gerenciada. Use a central de faturamento para alterar o plano.", code: "subscription_already_exists" },
        { status: 409 }
      );
    }
    const reusableCheckoutAt = timestampToMillis(tenant.asaasCheckoutCreatedAt) || 0;
    const previousId = clean(tenant.asaasCheckoutId, 180);
    const reusableCheckoutUrl = buildAsaasCheckoutUrl(previousId, apiUrl);
    const previous = /^[A-Za-z0-9_-]+$/.test(previousId)
      ? (await adminDb.collection("asaas_checkouts").doc(previousId).get()).data() : undefined;
    const previousClosed = previous?.tenantId === membership.tenantId && previous.status === "closed";
    if (previous?.tenantId === membership.tenantId && ["pending", "active"].includes(previous.status) && canReuseAsaasCheckout({
      checkoutUrl: reusableCheckoutUrl,
      checkoutCreatedAt: reusableCheckoutAt,
      pendingPlan: tenant.pendingPlan,
      pendingMonthlyPrice: tenant.pendingMonthlyPrice,
      catalogVersion: tenant.platformCatalogVersion,
      planId: plan.id,
      monthlyPrice,
      expectedCatalogVersion: PLATFORM_CATALOG_VERSION,
    })) {
      return NextResponse.json({ ok: true, checkoutUrl: reusableCheckoutUrl, reused: true });
    }
    if (tenant.billingStatus === "pending" && !previousClosed) {
      return NextResponse.json({ error: "Há um checkout em conferência. Consulte o pagamento antes de iniciar outro.", code: "checkout_pending" }, { status: 409 });
    }
    const checkoutRef = randomUUID();
    const externalReference = `altum:${membership.tenantId}:${plan.id}:${checkoutRef}`;
    const checkoutPayload = buildAsaasRecurringCheckoutPayload({
      plan: {
        id: plan.id,
        name: plan.name,
        description: plan.description,
        monthlyPrice: plan.monthlyPrice,
      },
      siteUrl,
      externalReference,
      tenantId: membership.tenantId,
    });

    const response = await fetch(`${apiUrl}/checkouts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "ALTUM/1.0 (Next.js; SaaS checkout)",
        access_token: apiKey,
      },
      body: JSON.stringify(checkoutPayload),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      console.error("Asaas recusou checkout:", {
        status: response.status,
        errors: payload.errors,
        tenantId: membership.tenantId,
        planId: plan.id,
        externalReference,
      });
      const errorMessage = response.status === 401 || response.status === 403
        ? "O Asaas recusou a integração de pagamento. Fale com o suporte da Cyprian."
        : "O Asaas recusou os dados do checkout. Tente novamente ou fale com a Cyprian.";
      return NextResponse.json({ error: errorMessage, code: "asaas_checkout_rejected" }, { status: 502 });
    }
    const checkoutId = clean(payload.id, 180);
    const checkoutUrl = buildAsaasCheckoutUrl(checkoutId, apiUrl);
    if (!checkoutUrl) {
      console.error("Checkout Asaas sem URL:", { checkoutId, keys: Object.keys(payload) });
      return NextResponse.json({ error: "O provedor nao retornou o link de pagamento." }, { status: 502 });
    }

    const saved = await adminDb.runTransaction(async tx => {
      const current = await tx.get(tenantRef);
      if (!current.exists || !current.updateTime?.isEqual(tenantSnap.updateTime!)) return false;
      const checkoutDoc = adminDb.collection("asaas_checkouts").doc(checkoutId);
      if ((await tx.get(checkoutDoc)).exists) return false;
      tx.create(checkoutDoc, {
        checkoutId, externalReference, checkoutUrl, tenantId: membership.tenantId,
        userId: actor.uid, planId: plan.id, monthlyPrice: plan.monthlyPrice,
        setupFee: plan.setupFee, setupMode: plan.setupMode,
        catalogVersion: PLATFORM_CATALOG_VERSION,
        ...(cpfCnpj ? { billingDocumentLast4: cpfCnpj.slice(-4) } : {}),
        termsVersion: BILLING_TERMS_VERSION, termsAcceptedBy: actor.uid, termsAcceptedAt: FieldValue.serverTimestamp(),
        status: "pending", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(tenantRef, {
        billingProvider: "asaas", billingStatus: "pending", pendingPlan: plan.id,
        pendingMonthlyPrice: plan.monthlyPrice,
        pendingSetupFee: plan.setupFee,
        platformCatalogVersion: PLATFORM_CATALOG_VERSION,
        asaasCheckoutId: checkoutId, asaasCheckoutUrl: checkoutUrl,
        asaasCheckoutCreatedAt: FieldValue.serverTimestamp(),
        ...(cpfCnpj ? { billingDocumentLast4: cpfCnpj.slice(-4) } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return true;
    });
    if (!saved) return NextResponse.json({ error: "O faturamento mudou durante a abertura do checkout. Atualize a pagina e tente novamente." }, { status: 409 });

    return NextResponse.json({ ok: true, checkoutUrl });
  } catch (error) {
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("Falha ao criar checkout Asaas:", error);
    return NextResponse.json({ error: "Falha ao iniciar pagamento." }, { status: 500 });
  }
}
