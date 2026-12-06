import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError, getTenantSettings } from "@/lib/server/tenant";
import {
  canonicalProposalRevenueId,
  normalizeChargeAmount,
  normalizeChargeBillingType,
  resolveChargeDescription,
  resolveChargeDueDate,
  resolveChargeMethodForAsaas,
} from "@/lib/server/commercial-charge";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertLeadCommercialAccess } from "@/lib/server/commercial-access";

const ASAAS_API_URL = process.env.ASAAS_API_URL || "https://api.asaas.com/v3";
const ASAAS_API_KEY = process.env.ASAAS_API_KEY;

type Body = {
  approvalActionId?: string;
  amount?: number;
  dueDate?: string;
  billingType?: "PIX" | "BOLETO" | "CREDIT_CARD" | string;
  leadId?: string;
  budgetId?: string | null;
  description?: string;
  customerInfo?: {
    name?: string;
    email?: string;
    cpfCnpj?: string;
    phone?: string;
  };
};

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

async function findAsaasChargeByExternalReference(externalReference: string) {
  const response = await fetch(
    `${ASAAS_API_URL}/payments?externalReference=${encodeURIComponent(externalReference)}&limit=2`,
    { headers: { access_token: ASAAS_API_KEY as string } }
  );
  if (!response.ok) throw new Error("charge_reference_lookup_unavailable");
  const payload = await response.json() as { data?: Array<Record<string, unknown>> };
  if (!Array.isArray(payload.data) || payload.data.length > 1) throw new Error("charge_reference_lookup_uncertain");
  const charge = payload.data[0];
  if (charge && (charge.externalReference !== externalReference || !clean(charge.id, 180))) {
    throw new Error("charge_reference_lookup_uncertain");
  }
  return charge || null;
}

function sameMoney(left: unknown, right: unknown) {
  return Math.round(Number(left) * 100) === Math.round(Number(right) * 100);
}

function chargeExecutionExpired(action: FirebaseFirestore.DocumentData | undefined) {
  const started = action?.executionStartedAt?.toMillis?.();
  return action?.status === "executing" && typeof started === "number" && Date.now() - started >= 300_000;
}

function assertChargeableBudget(budget: FirebaseFirestore.DocumentData | undefined,
  input: { tenantId: string; leadId: string; amount: number }) {
  if (!budget || budget.tenantId !== input.tenantId || budget.leadId !== input.leadId ||
      budget.status !== "Aprovado" || !sameMoney(budget.valorTotal, input.amount) ||
      budget.commercialNegotiation?.status === "counterproposal_sent" ||
      (budget.source === "commercial_os" && !budget.commercialOutcomeReviewId)) {
    throw new RouteAuthError(409, "charge_budget_not_current",
      "Confira a proposta vigente, o cliente e o valor aprovado antes de emitir a cobrança.");
  }
}

async function ensureAsaasCustomer(input: {
  name: string;
  email: string;
  cpfCnpj?: string;
  phone?: string;
}) {
  const searchRes = await fetch(`${ASAAS_API_URL}/customers?email=${encodeURIComponent(input.email)}`, {
    headers: { access_token: ASAAS_API_KEY as string },
  });
  const searchData = await searchRes.json();

  if (searchData.data && searchData.data.length > 0) {
    return String(searchData.data[0].id || "");
  }

  const createRes = await fetch(`${ASAAS_API_URL}/customers`, {
    method: "POST",
    headers: { "Content-Type": "application/json", access_token: ASAAS_API_KEY as string },
    body: JSON.stringify({
      name: input.name,
      email: input.email,
      cpfCnpj: input.cpfCnpj,
      mobilePhone: input.phone,
    }),
  });
  const createData = await createRes.json();
  if (createData.errors) {
    throw new Error(createData.errors[0]?.description || "Falha ao criar cliente no Asaas.");
  }
  return String(createData.id || "");
}

export async function POST(
  req: Request,
  context: { params: Promise<{ tenantId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantCapability(membership, "manage_commercial");

    if (!ASAAS_API_KEY) {
      return NextResponse.json({ error: "Configuracao Asaas ausente no servidor." }, { status: 500 });
    }

    const body = (await req.json()) as Body;
    const amount = normalizeChargeAmount(body.amount);
    const billingType = normalizeChargeBillingType(body.billingType);
    const leadId = clean(body.leadId, 140);
    const budgetId = clean(body.budgetId, 140);
    const approvalActionId = clean(body.approvalActionId, 180);
    const explicitDescription = clean(body.description, 180);
    const dueDate = resolveChargeDueDate(body.dueDate);

    if (!amount || !leadId || !approvalActionId) {
      return NextResponse.json({ error: "A cobranca precisa de cliente, valor e aprovacao humana valida." }, { status: 400 });
    }
    await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId });

    const actionRef = adminDb.collection("commercial_agent_actions").doc(approvalActionId);
    const actionSnap = await actionRef.get();
    if (!actionSnap.exists) {
      return NextResponse.json({ error: "Aprovacao de cobranca nao encontrada." }, { status: 404 });
    }
    const action = actionSnap.data() as Record<string, unknown>;
    const actionPayload = action.payload && typeof action.payload === "object"
      ? action.payload as Record<string, unknown>
      : {};
    const actionBudgetId = clean(actionPayload.budgetId, 140);
    const actionStatus = clean(action.status, 40);
    if (
      clean(action.tenantId, 180) !== tenantId ||
      clean(action.leadId, 140) !== leadId ||
      clean(action.type, 60) !== "review_charge"
    ) {
      return NextResponse.json({ error: "Aprovacao nao pertence a esta cobranca." }, { status: 403 });
    }
    if (!sameMoney(action.amount, amount)) {
      return NextResponse.json({ error: "O valor mudou depois da aprovacao. Prepare uma nova solicitacao." }, { status: 409 });
    }
    if (actionBudgetId !== budgetId) {
      return NextResponse.json({ error: "A proposta vinculada mudou depois da aprovacao." }, { status: 409 });
    }
    if (normalizeChargeBillingType(actionPayload.billingType) !== billingType) {
      return NextResponse.json({ error: "O meio de pagamento mudou depois da aprovacao." }, { status: 409 });
    }
    if (resolveChargeDueDate(actionPayload.dueDate as string | undefined) !== dueDate) {
      return NextResponse.json({ error: "O vencimento mudou depois da aprovacao." }, { status: 409 });
    }

    const legacyFinanceRef = adminDb.collection("financeiro").doc(`agent_charge_${approvalActionId}`);
    if (actionStatus === "executed") {
      const storedFinanceId = clean((action.executionResult as { financeId?: unknown } | undefined)?.financeId, 180);
      const financeRef = storedFinanceId && !storedFinanceId.includes("/")
        ? adminDb.collection("financeiro").doc(storedFinanceId) : legacyFinanceRef;
      const existingFinance = await financeRef.get();
      const existing = existingFinance.data();
      if (!existing || existing.tenantId !== tenantId || existing.leadId !== leadId) {
        throw new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado à cobrança.");
      }
      return NextResponse.json({
        ok: true,
        tenantId,
        financeId: financeRef.id,
        chargeId: clean(existing.asaasChargeId, 180),
        invoiceUrl: clean(existing.invoiceUrl, 600) || undefined,
        bankSlipUrl: clean(existing.bankSlipUrl, 600) || undefined,
        billingType: clean(existing.billingType, 40) || billingType,
        reused: true,
      });
    }
    if (!["approved", "execution_failed"].includes(actionStatus) && !chargeExecutionExpired(action)) {
      return NextResponse.json({ error: actionStatus === "executing" ? "A cobranca ja esta sendo processada." : "A cobranca ainda nao foi aprovada." }, { status: 409 });
    }

    const leadSnap = await adminDb.collection("leads").doc(leadId).get();
    if (!leadSnap.exists) {
      return NextResponse.json({ error: "Lead nao encontrado." }, { status: 404 });
    }
    const lead = leadSnap.data() as Record<string, unknown>;
    if (String(lead.tenantId || "") !== tenantId) {
      return NextResponse.json({ error: "Lead fora do tenant informado." }, { status: 403 });
    }

    let budget: Record<string, unknown> | null = null;
    if (budgetId) {
      const budgetSnap = await adminDb.collection("orcamentos").doc(budgetId).get();
      if (budgetSnap.exists && String((budgetSnap.data() as Record<string, unknown>).tenantId || "") === tenantId) {
        budget = budgetSnap.data() as Record<string, unknown>;
      }
      if (!budget) {
        return NextResponse.json({ error: "A proposta aprovada nao esta mais disponivel." }, { status: 409 });
      }
      assertChargeableBudget(budget, { tenantId, leadId, amount });
    }

    const customerName = clean(body.customerInfo?.name, 180) || clean(lead.nome, 180);
    const customerEmail = clean(body.customerInfo?.email, 180) || clean(lead.email, 180);
    const customerPhone = clean(body.customerInfo?.phone, 40) || clean(lead.telefone, 40);
    const customerCpfCnpj = clean(body.customerInfo?.cpfCnpj, 30);

    if (!customerName || !customerEmail) {
      return NextResponse.json({ error: "Lead precisa ter nome e email para gerar cobranca." }, { status: 400 });
    }

    const method = resolveChargeMethodForAsaas(billingType);
    const description = resolveChargeDescription({
      explicitDescription,
      budgetTitle: budget?.titulo,
      customerName,
    });

    const externalReference = `altum:${approvalActionId}`;
    const reservation = await adminDb.runTransaction(async (transaction) => {
      const freshSnap = await transaction.get(actionRef);
      const freshAction = freshSnap.data(), freshStatus = clean(freshAction?.status, 40);
      const expiredExecution = chargeExecutionExpired(freshAction);
      if (!["approved", "execution_failed"].includes(freshStatus) && !expiredExecution) {
        throw new TenantAccessError("charge_action_not_ready", "Esta cobranca ja foi processada ou nao esta aprovada.");
      }
      if (freshAction?.tenantId !== tenantId || freshAction.leadId !== leadId ||
          freshAction.type !== "review_charge" || !sameMoney(freshAction.amount, amount) ||
          clean(freshAction.payload?.budgetId, 140) !== budgetId ||
          normalizeChargeBillingType(freshAction.payload?.billingType) !== billingType ||
          resolveChargeDueDate(freshAction.payload?.dueDate) !== dueDate) {
        throw new RouteAuthError(409, "charge_approval_outdated", "A aprovação mudou. Confira os dados da cobrança.");
      }
      let financeRef = legacyFinanceRef;
      let useCanonicalFinance = false;
      if (budgetId) {
        const freshBudget = await transaction.get(adminDb.collection("orcamentos").doc(budgetId));
        const proposal = freshBudget.data();
        assertChargeableBudget(proposal, { tenantId, leadId, amount });
        const entries = await transaction.get(adminDb.collection("financeiro").where("tenantId", "==", tenantId)
          .where("orcamentoId", "==", budgetId).limit(2));
        const entry = entries.docs[0];
        const finance = entry?.data();
        if (entries.size > 1 || (!entry && proposal?.source === "commercial_os") ||
            (finance && ((finance.leadId != null && finance.leadId !== "" && finance.leadId !== leadId) ||
              !sameMoney(finance.valor, amount) || finance.status !== "pendente" || finance.asaasChargeId ||
              (finance.commercialAgentActionId && finance.commercialAgentActionId !== approvalActionId)))) {
          throw new RouteAuthError(409, "charge_finance_outdated",
            "Confira o lançamento da proposta. Já pode haver uma cobrança em andamento.");
        }
        const binding = { commercialAgentActionId: approvalActionId, externalReference, updatedAt: FieldValue.serverTimestamp() };
        financeRef = entry?.ref || adminDb.collection("financeiro").doc(canonicalProposalRevenueId(tenantId, budgetId));
        useCanonicalFinance = true;
        if (entry) {
          transaction.update(financeRef, binding);
        } else {
          const existing = await transaction.get(financeRef);
          if (existing.exists) throw new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado à proposta.");
          transaction.create(financeRef, {
            ...binding, tenantId, leadId, leadName: customerName, ownerId: clean(lead.ownerId, 140) || user.uid,
            descricao: description, tipo: "Receita", categoria: "Orcamento aprovado", status: "pendente",
            valor: amount, orcamentoId: budgetId, referencia: `budget:${budgetId}`,
            createdBy: user.uid, createdByName: user.name, createdAt: FieldValue.serverTimestamp(),
          });
        }
      }
      transaction.set(actionRef, {
        status: "executing",
        executionStartedAt: FieldValue.serverTimestamp(),
        executionStartedBy: user.uid,
        externalReference,
        financeId: financeRef.id,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { financeRef, useCanonicalFinance, reconcileOnly: freshStatus === "execution_failed" || expiredExecution };
    });
    const { financeRef, useCanonicalFinance, reconcileOnly } = reservation;

    let chargeData: Record<string, unknown> | null = null;
    try {
      chargeData = await findAsaasChargeByExternalReference(externalReference);
      if (!chargeData) {
        if (reconcileOnly) throw new Error("charge_waiting_for_provider_reconciliation");
        const customerId = await ensureAsaasCustomer({
          name: customerName,
          email: customerEmail,
          cpfCnpj: customerCpfCnpj || undefined,
          phone: customerPhone || undefined,
        });
        const chargeRes = await fetch(`${ASAAS_API_URL}/payments`, {
          method: "POST",
          headers: { "Content-Type": "application/json", access_token: ASAAS_API_KEY },
          body: JSON.stringify({
            customer: customerId,
            billingType: method,
            value: amount,
            dueDate,
            description,
            externalReference,
          }),
        });
        chargeData = await chargeRes.json() as Record<string, unknown>;
        const errors = Array.isArray(chargeData.errors) ? chargeData.errors as Array<{ description?: string }> : [];
        if (!chargeRes.ok && (chargeRes.status >= 500 ||
            [408, 409, 429].includes(chargeRes.status) || !errors.length)) {
          throw new Error("charge_waiting_for_provider_reconciliation");
        }
        if (errors.length) {
          await adminDb.runTransaction(async transaction => {
            const current = await transaction.get(actionRef);
            if (current.get("status") !== "executing" || current.get("financeId") !== financeRef.id) return;
            const finance = useCanonicalFinance ? await transaction.get(financeRef) : null;
            if (finance?.get("asaasChargeId")) return;
            if (finance?.get("commercialAgentActionId") === approvalActionId) {
              transaction.update(financeRef, { commercialAgentActionId: FieldValue.delete(),
                externalReference: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
            }
            transaction.update(actionRef, { status: "approved", lastExecutionError: errors[0]?.description || "Falha no Asaas.",
              updatedAt: FieldValue.serverTimestamp() });
          });
          return NextResponse.json({ error: errors[0]?.description || "Falha ao gerar cobranca." }, { status: 400 });
        }
      }
    } catch (error) {
      chargeData = await findAsaasChargeByExternalReference(externalReference).catch(() => null);
      if (!chargeData) {
        await actionRef.set({ status: "execution_failed", lastExecutionError: error instanceof Error ? error.message : "Retorno inconclusivo do Asaas.", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return NextResponse.json({ error: "O Asaas ainda não confirmou a cobrança. Confira esta mesma emissão antes de preparar outra.", code: "charge_reconciliation_pending" }, { status: 502 });
      }
    }

    const settings = await getTenantSettings(tenantId);
    if (!chargeData?.id) {
      await actionRef.set({ status: "execution_failed", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return NextResponse.json({ error: "Não foi possível confirmar a cobrança pelo recibo do Asaas." }, { status: 502 });
    }
    const projection = adminDb.batch();
    projection.set(financeRef, {
      tenantId,
      clientId: tenantId,
      clientName: clean(settings?.name, 180) || "Cliente",
      leadId,
      leadName: clean(lead.nome, 180) || customerName,
      ownerId: clean(lead.ownerId, 140) || user.uid,
      owner: clean(lead.owner, 180) || user.name,
      descricao: description,
      valor: amount,
      tipo: "Receita",
      ...(!useCanonicalFinance ? { categoria: "Cobranca Asaas", status: "pendente",
        dataPagamento: null, createdBy: user.uid, createdByName: user.name,
        createdAt: FieldValue.serverTimestamp() } : {}),
      payoutStatus: "pendente",
      vencimento: dueDate,
      meioPagamento: billingType,
      orcamentoId: budgetId || null,
      referencia: budgetId ? `budget:${budgetId}` : "Asaas Checkout",
      asaasChargeId: String(chargeData.id || ""),
      commercialAgentActionId: approvalActionId,
      externalReference,
      billingType,
      invoiceUrl: chargeData.invoiceUrl || null,
      bankSlipUrl: chargeData.bankSlipUrl || null,
      clientEmail: customerEmail,
      clientPhone: customerPhone || null,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    projection.update(leadSnap.ref, {
      asaasChargeId: String(chargeData.id || ""),
      lastChargeAmount: amount,
      lastBillingType: billingType,
      updatedAt: FieldValue.serverTimestamp(),
    });
    projection.set(leadSnap.ref.collection("events").doc(`charge_${approvalActionId}`), {
        type: "finance_charge_created",
        title: "Cobranca criada",
        detail: `${description} gerada via Asaas.`,
        financeId: financeRef.id,
        asaasChargeId: String(chargeData.id || ""),
        actorId: user.uid,
        actorName: user.name,
        createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    projection.update(actionRef, {
        status: "executed",
        executedAt: FieldValue.serverTimestamp(),
        executedBy: user.uid,
        executionResult: {
          financeId: financeRef.id,
          asaasChargeId: String(chargeData.id || ""),
          invoiceUrl: chargeData.invoiceUrl || null,
        },
        updatedAt: FieldValue.serverTimestamp(),
    });
    await projection.commit();

    const responseData: {
      ok: boolean;
      tenantId: string;
      financeId: string;
      chargeId: string;
      invoiceUrl?: string;
      billingType?: string;
      pix?: { encodedImage?: string; payload?: string };
      bankSlipUrl?: string;
    } = {
      ok: true,
      tenantId,
      financeId: financeRef.id,
      chargeId: String(chargeData.id || ""),
      invoiceUrl: clean(chargeData.invoiceUrl, 600) || undefined,
      billingType: clean(chargeData.billingType, 40) || billingType,
    };

    if (billingType === "PIX") {
      const qrRes = await fetch(`${ASAAS_API_URL}/payments/${chargeData.id}/pixQrCode`, {
        headers: { access_token: ASAAS_API_KEY },
      });
      const qrData = await qrRes.json();
      responseData.pix = { encodedImage: qrData.encodedImage, payload: qrData.payload };
    }

    if (billingType === "BOLETO") {
      responseData.bankSlipUrl = clean(chargeData.bankSlipUrl, 600) || undefined;
    }

    return NextResponse.json(responseData);
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao criar cobranca Asaas do tenant:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Falha ao criar cobranca." },
      { status: 500 }
    );
  }
}
