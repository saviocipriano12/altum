import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError, getTenantSettings } from "@/lib/server/tenant";
import {
  canonicalProposalRevenueId,
  chargeExecutionAction,
  chargeSourceMatches,
  isChargeableProposal,
  normalizeChargeAmount,
  normalizeChargeBillingType,
  resolveChargeDescription,
  resolveChargeDueDate,
  resolveChargeMethodForAsaas,
  sameChargeAmount,
} from "@/lib/server/commercial-charge";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertAssignedCommercialRecordAccess, assertLeadCommercialAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { CommercialCustomerError, ensureCommercialAsaasCustomer } from "@/lib/server/asaas-commercial-customer";
import { normalizeBrazilianDocument } from "@/lib/brazilian-document";

const ASAAS_API_URL = process.env.ASAAS_API_URL || "https://api.asaas.com/v3";
const ASAAS_API_KEY = process.env.ASAAS_API_KEY;

type Body = {
  approvalActionId?: string;
  reconcileOnly?: boolean;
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

async function findAsaasChargeByExternalReference(externalReference: string, signal: AbortSignal) {
  const response = await fetch(
    `${ASAAS_API_URL}/payments?externalReference=${encodeURIComponent(externalReference)}&limit=2`,
    { headers: { access_token: ASAAS_API_KEY as string }, signal }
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

async function readOptionalAsaasPix(chargeId: string) {
  if (!chargeId) return undefined;
  try {
    const response = await fetch(`${ASAAS_API_URL}/payments/${encodeURIComponent(chargeId)}/pixQrCode`, {
      headers: { access_token: ASAAS_API_KEY as string },
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return undefined;
    const data = await response.json() as { encodedImage?: unknown; payload?: unknown };
    const encodedImage = typeof data?.encodedImage === "string" ? data.encodedImage : undefined;
    const payload = typeof data?.payload === "string" ? data.payload : undefined;
    return encodedImage || payload ? { encodedImage, payload } : undefined;
  } catch {
    // The provider has already confirmed the payment link at this point.
    return undefined;
  }
}

function ownsChargeExecution(current: FirebaseFirestore.DocumentSnapshot, attemptId: string, financeId: string) {
  return current.get("status") === "executing" && current.get("executionAttemptId") === attemptId && current.get("financeId") === financeId;
}

function assertChargeableBudget(budget: FirebaseFirestore.DocumentData | undefined,
  input: { tenantId: string; leadId: string; amount: number }) {
  if (!isChargeableProposal(budget, input)) {
    throw new RouteAuthError(409, "charge_budget_not_current",
      "Confira a proposta vigente, o cliente e o valor aprovado antes de emitir a cobrança.");
  }
}

function customerIdentity(lead: FirebaseFirestore.DocumentData) {
  return JSON.stringify([clean(lead.nome, 180), clean(lead.email, 180).toLowerCase(),
    clean(lead.telefone, 40).replace(/\D/g, ""), normalizeBrazilianDocument(lead.cpfCnpj || lead.cpf || lead.cnpj)]);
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
    if (!sameChargeAmount(action.amount, amount)) {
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
    const leadSnap = await adminDb.collection("leads").doc(leadId).get();
    const lead = leadSnap.data();
    if (!lead || lead.tenantId !== tenantId || !chargeSourceMatches(leadSnap, action.sourceLeadGeneration)) {
      throw new RouteAuthError(409, "charge_customer_outdated", "O vínculo do cliente mudou. Confira os dados da cobrança.");
    }
    assertAssignedCommercialRecordAccess(membership, user.uid, lead);

    const legacyFinanceRef = adminDb.collection("financeiro").doc(`agent_charge_${approvalActionId}`);
    if (actionStatus === "executed") {
      const storedFinanceId = clean((action.executionResult as { financeId?: unknown } | undefined)?.financeId, 180);
      const financeRef = storedFinanceId && !storedFinanceId.includes("/")
        ? adminDb.collection("financeiro").doc(storedFinanceId) : legacyFinanceRef;
      const existingFinance = await financeRef.get();
      const existing = existingFinance.data();
      if (!existing || existing.tenantId !== tenantId || existing.leadId !== leadId ||
        (existing.commercialAgentActionId && existing.commercialAgentActionId !== approvalActionId) ||
        (existing.orcamentoId || "") !== budgetId) {
        throw new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado à cobrança.");
      }
      const existingChargeId = clean(existing.asaasChargeId, 180);
      return NextResponse.json({
        ok: true,
        tenantId,
        financeId: financeRef.id,
        chargeId: existingChargeId,
        invoiceUrl: clean(existing.invoiceUrl, 600) || undefined,
        bankSlipUrl: clean(existing.bankSlipUrl, 600) || undefined,
        billingType: clean(existing.billingType, 40) || billingType,
        pix: billingType === "PIX" ? await readOptionalAsaasPix(existingChargeId) : undefined,
        reused: true,
      });
    }
    const execution = chargeExecutionAction(action);
    if (execution !== "issue" && execution !== "reconcile") {
      return NextResponse.json({ error: actionStatus === "executing" ? "A cobranca ja esta sendo processada." : "A cobranca ainda nao foi aprovada." }, { status: 409 });
    }

    let budget: Record<string, unknown> | null = null;
    if (budgetId) {
      const budgetSnap = await adminDb.collection("orcamentos").doc(budgetId).get();
      if (chargeSourceMatches(budgetSnap, action.sourceBudgetGeneration) && budgetSnap.get("tenantId") === tenantId) {
        budget = budgetSnap.data() as Record<string, unknown>;
      }
      if (!budget) {
        return NextResponse.json({ error: "A proposta aprovada nao esta mais disponivel." }, { status: 409 });
      }
      assertChargeableBudget(budget, { tenantId, leadId, amount });
    }

    const initialCustomerIdentity = customerIdentity(lead);
    const customerName = clean(lead.nome, 180);
    const customerEmail = clean(lead.email, 180);
    const customerPhone = clean(lead.telefone, 40);
    const registeredDocument = normalizeBrazilianDocument(lead.cpfCnpj || lead.cpf || lead.cnpj);
    const customerCpfCnpj = normalizeBrazilianDocument(body.customerInfo?.cpfCnpj) || registeredDocument;
    const issuing = execution === "issue";
    if (issuing && ((body.customerInfo?.name && clean(body.customerInfo.name, 180) !== customerName) ||
      (body.customerInfo?.email && clean(body.customerInfo.email, 180).toLowerCase() !== customerEmail.toLowerCase()) ||
      (body.customerInfo?.phone && clean(body.customerInfo.phone, 40).replace(/\D/g, "") !== customerPhone.replace(/\D/g, "")) ||
      (registeredDocument && customerCpfCnpj !== registeredDocument))) {
      throw new RouteAuthError(409, "charge_customer_outdated", "Os dados do pagador mudaram. Confira nome, e-mail e CPF/CNPJ antes de emitir.");
    }

    if (issuing && (!customerName || !customerEmail)) {
      return NextResponse.json({ error: "Lead precisa ter nome e email para gerar cobranca." }, { status: 400 });
    }

    const method = resolveChargeMethodForAsaas(billingType);
    const description = resolveChargeDescription({
      explicitDescription,
      budgetTitle: budget?.titulo,
      customerName,
    });

    const externalReference = `altum:${approvalActionId}`;
    const attemptId = randomUUID();
    const budgetRef = budgetId ? adminDb.collection("orcamentos").doc(budgetId) : null;
    const reservation = await adminDb.runTransaction(async (transaction) => {
      const authority = await assertTransactionalTenantAuthority(transaction, { tenantId, userId: user.uid, capability: "manage_commercial", module: "crm" });
      const [freshSnap, freshLead] = await transaction.getAll(actionRef, leadSnap.ref);
      if (freshLead.get("tenantId") !== tenantId || !chargeSourceMatches(freshLead, leadSnap.createTime)) {
        throw new RouteAuthError(409, "charge_customer_outdated", "O vínculo do cliente mudou. Confira a cobrança antes de emitir.");
      }
      assertAssignedCommercialRecordAccess(authority, user.uid, freshLead.data()!);
      const freshAction = freshSnap.data();
      const nextAction = chargeExecutionAction(freshAction);
      if (nextAction !== "issue" && nextAction !== "reconcile") {
        throw new RouteAuthError(409, "charge_action_not_ready", "A situação da cobrança mudou. Atualize a fila para conferir a emissão.");
      }
      if (freshAction?.tenantId !== tenantId || freshAction.leadId !== leadId || !chargeSourceMatches(freshSnap, actionSnap.createTime) ||
          freshAction.type !== "review_charge" || !sameChargeAmount(freshAction.amount, amount) ||
          !chargeSourceMatches(freshLead, freshAction.sourceLeadGeneration) ||
          clean(freshAction.payload?.budgetId, 140) !== budgetId ||
          normalizeChargeBillingType(freshAction.payload?.billingType) !== billingType ||
          resolveChargeDueDate(freshAction.payload?.dueDate) !== dueDate) {
        throw new RouteAuthError(409, "charge_approval_outdated", "A aprovação mudou. Confira os dados da cobrança.");
      }
      const reconcileOnly = nextAction === "reconcile";
      if (body.reconcileOnly === true && !reconcileOnly) {
        throw new RouteAuthError(409, "charge_review_required", "Revise os dados da cobrança para confirmar a emissão.");
      }
      let financeRef = legacyFinanceRef;
      if (budgetRef) {
        const freshBudget = await transaction.get(budgetRef);
        const proposal = freshBudget.data();
        if (!chargeSourceMatches(freshBudget, freshAction.sourceBudgetGeneration)) {
          throw new RouteAuthError(409, "charge_budget_not_current", "A proposta vinculada mudou. Confira os dados antes de emitir.");
        }
        assertChargeableBudget(proposal, { tenantId, leadId, amount });
        const entries = await transaction.get(adminDb.collection("financeiro").where("tenantId", "==", tenantId)
          .where("orcamentoId", "==", budgetId).limit(2));
        const entry = entries.docs[0];
        const finance = entry?.data();
        if (entries.size > 1 || (!entry && proposal?.source === "commercial_os") ||
            (finance && ((finance.leadId != null && finance.leadId !== "" && finance.leadId !== leadId) ||
              !sameChargeAmount(finance.valor, amount) || finance.status !== "pendente" || finance.asaasChargeId ||
              (finance.commercialAgentActionId && finance.commercialAgentActionId !== approvalActionId)))) {
          throw new RouteAuthError(409, "charge_finance_outdated",
            "Confira o lançamento da proposta. Já pode haver uma cobrança em andamento.");
        }
        const binding = { commercialAgentActionId: approvalActionId, externalReference, updatedAt: FieldValue.serverTimestamp() };
        financeRef = entry?.ref || adminDb.collection("financeiro").doc(canonicalProposalRevenueId(tenantId, budgetId));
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
        executionAttemptId: attemptId,
        executionPhase: reconcileOnly ? "reconciling" : "preparing",
        executionStartedAt: FieldValue.serverTimestamp(),
        executionStartedBy: user.uid,
        externalReference,
        financeId: financeRef.id,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { financeRef, reconcileOnly };
    });
    const { financeRef, reconcileOnly } = reservation;
    async function assertCustomerBeforeCreate() {
      await adminDb.runTransaction(async tx => {
        const authority = await assertTransactionalTenantAuthority(tx, { tenantId, userId: user.uid, capability: "manage_commercial", module: "crm" });
        const [current, customer] = await tx.getAll(actionRef, leadSnap.ref);
        if (!ownsChargeExecution(current, attemptId, financeRef.id) || current.get("executionPhase") !== "preparing" ||
          customer.get("tenantId") !== tenantId || !chargeSourceMatches(customer, leadSnap.createTime) || customerIdentity(customer.data()!) !== initialCustomerIdentity) {
          throw new RouteAuthError(409, "charge_customer_outdated", "O pagador ou a revisão mudou. Confira os dados da cobrança antes de emitir.");
        }
        assertAssignedCommercialRecordAccess(authority, user.uid, customer.data()!);
      });
    }

    async function recordAttemptFailure(providerRejected = false) {
      return adminDb.runTransaction(async tx => {
        const current = await tx.get(actionRef);
        if (!ownsChargeExecution(current, attemptId, financeRef.id)) return "changed";
        const canRetry = providerRejected || current.get("executionPhase") === "preparing";
        tx.update(actionRef, {
          status: canRetry ? "approved" : "execution_failed",
          executionPhase: canRetry ? (providerRejected ? "provider_rejected" : "interrupted_before_send") : "awaiting_confirmation",
          lastExecutionError: canRetry ? (providerRejected ? "charge_rejected_by_provider" : "charge_preparation_unavailable") : "charge_reconciliation_pending",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return canRetry ? "can_retry" : "unconfirmed";
      });
    }

    let chargeData: Record<string, unknown> | null = null;
    let executionCustomerId = clean(action.executionCustomerId, 180);
    try {
      const providerSignal = AbortSignal.timeout(15_000);
      chargeData = await findAsaasChargeByExternalReference(externalReference, providerSignal);
      if (!chargeData) {
        if (reconcileOnly) throw new Error("charge_waiting_for_provider_reconciliation");
        const customerId = await ensureCommercialAsaasCustomer({
          tenantId, leadId, generation: leadSnap.createTime!, apiUrl: ASAAS_API_URL, apiKey: ASAAS_API_KEY,
          beforeCreate: assertCustomerBeforeCreate,
          name: customerName,
          email: customerEmail,
          cpfCnpj: customerCpfCnpj || undefined,
          phone: customerPhone || undefined,
        }, providerSignal);
        providerSignal.throwIfAborted();
        await adminDb.runTransaction(async tx => {
          const authority = await assertTransactionalTenantAuthority(tx, { tenantId, userId: user.uid, capability: "manage_commercial", module: "crm" });
          const [current, customer, linked] = await tx.getAll(actionRef, leadSnap.ref, financeRef);
          if (!ownsChargeExecution(current, attemptId, financeRef.id) || current.get("executionPhase") !== "preparing") {
            throw new RouteAuthError(409, "charge_action_not_ready", "A situação da cobrança mudou. Atualize a fila.");
          }
          if (customer.get("tenantId") !== tenantId || !chargeSourceMatches(customer, leadSnap.createTime) || customerIdentity(customer.data()!) !== initialCustomerIdentity) {
            throw new RouteAuthError(409, "charge_customer_outdated", "O vínculo do cliente mudou. Confira os dados da cobrança.");
          }
          assertAssignedCommercialRecordAccess(authority, user.uid, customer.data()!);
          if (budgetRef) {
            const currentBudget = await tx.get(budgetRef);
            if (!chargeSourceMatches(currentBudget, current.get("sourceBudgetGeneration"))) {
              throw new RouteAuthError(409, "charge_budget_not_current", "A proposta vinculada mudou. Confira os dados antes de emitir.");
            }
            assertChargeableBudget(currentBudget.data(), { tenantId, leadId, amount });
            if (linked.get("commercialAgentActionId") !== approvalActionId || linked.get("externalReference") !== externalReference ||
              linked.get("tenantId") !== tenantId || linked.get("orcamentoId") !== budgetId || linked.get("status") !== "pendente" ||
              !sameChargeAmount(linked.get("valor"), amount) || linked.get("asaasChargeId")) {
              throw new RouteAuthError(409, "charge_finance_outdated", "O lançamento da proposta mudou. Confira a cobrança antes de emitir.");
            }
          } else if (linked.exists) {
            throw new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado antes de emitir a cobrança.");
          }
          providerSignal.throwIfAborted();
          tx.update(actionRef, { executionPhase: "dispatching", executionCustomerId: customerId, updatedAt: FieldValue.serverTimestamp() });
        });
        executionCustomerId = customerId;
        const chargeRes = await fetch(`${ASAAS_API_URL}/payments`, {
          method: "POST",
          headers: { "Content-Type": "application/json", access_token: ASAAS_API_KEY },
          signal: providerSignal,
          body: JSON.stringify({
            customer: customerId,
            billingType: method,
            value: amount,
            dueDate,
            description,
            externalReference,
          }),
        });
        const receipt = await chargeRes.json() as Record<string, unknown> | null;
        const errors = Array.isArray(receipt?.errors) ? receipt.errors as Array<{ description?: string }> : [];
        if ([400, 422].includes(chargeRes.status) && errors.length && !receipt?.id) {
          await recordAttemptFailure(true);
          return NextResponse.json({ error: clean(errors[0]?.description, 300) || "O Asaas recusou a emissão. Confira os dados da cobrança." }, { status: 400 });
        }
        if (!chargeRes.ok || errors.length || !clean(receipt?.id, 180) ||
          (receipt?.externalReference && receipt.externalReference !== externalReference)) throw new Error("charge_waiting_for_provider_reconciliation");
        chargeData = receipt;
      }
    } catch (error) {
      if (error instanceof CommercialCustomerError) {
        await recordAttemptFailure();
        return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
      }
      if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
        await recordAttemptFailure();
        throw error;
      }
      chargeData = await findAsaasChargeByExternalReference(externalReference, AbortSignal.timeout(4_000)).catch(() => null);
      if (!chargeData) {
        const failure = await recordAttemptFailure();
        if (failure === "can_retry") {
          return NextResponse.json({ error: "A cobrança continua aprovada. O envio ao Asaas ainda não começou. Revise a emissão para tentar novamente.", code: "charge_preparation_unavailable" }, { status: 502 });
        }
        if (failure === "changed") throw new RouteAuthError(409, "charge_action_not_ready", "A situação da cobrança mudou. Atualize a fila.");
        return NextResponse.json({ error: "O Asaas ainda não confirmou a cobrança. Confira esta mesma emissão antes de preparar outra.", code: "charge_reconciliation_pending" }, { status: 502 });
      }
    }

    if (executionCustomerId && chargeData?.customer !== executionCustomerId) {
      await recordAttemptFailure();
      return NextResponse.json({ error: "O pagador da cobrança retornada ainda precisa ser conferido. Confira esta mesma emissão antes de criar outra.", code: "charge_reconciliation_pending" }, { status: 502 });
    }
    const receipt = chargeData;
    if (!receipt) {
      throw new RouteAuthError(502, "charge_reconciliation_pending", "Confira esta mesma emissão antes de preparar outra cobrança.");
    }
    const settings = await getTenantSettings(tenantId);
    const providerChargeId = clean(receipt.id, 180);
    const links = await adminDb.runTransaction(async projection => {
      const [current, linked, customer] = await projection.getAll(actionRef, financeRef, leadSnap.ref);
      if (!ownsChargeExecution(current, attemptId, financeRef.id)) {
        throw new RouteAuthError(409, "charge_action_not_ready", "A situação da cobrança mudou. Atualize a fila para conferir a emissão.");
      }
      const finance = linked.data();
      if ((budgetId && (finance?.commercialAgentActionId !== approvalActionId || finance?.externalReference !== externalReference)) ||
        (finance && (finance.tenantId !== tenantId ||
        (finance.leadId && finance.leadId !== leadId) || (finance.orcamentoId || "") !== budgetId || !sameChargeAmount(finance.valor, amount) ||
        (finance.commercialAgentActionId && finance.commercialAgentActionId !== approvalActionId) ||
        (finance.asaasChargeId && finance.asaasChargeId !== providerChargeId)))) {
        throw new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado à cobrança confirmada.");
      }
      const sameCustomer = customer.get("tenantId") === tenantId && chargeSourceMatches(customer, leadSnap.createTime);
      const invoiceUrl = clean(receipt.invoiceUrl, 600) || clean(finance?.invoiceUrl, 600) || null;
      const bankSlipUrl = clean(receipt.bankSlipUrl, 600) || clean(finance?.bankSlipUrl, 600) || null;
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
        ...(!finance ? { categoria: "Cobranca Asaas", status: "pendente",
          dataPagamento: null, createdBy: user.uid, createdByName: user.name,
          createdAt: FieldValue.serverTimestamp() } : {}),
        ...(!finance?.payoutStatus ? { payoutStatus: "pendente" } : {}),
        vencimento: dueDate,
        meioPagamento: billingType,
        orcamentoId: budgetId || null,
        referencia: budgetId ? `budget:${budgetId}` : "Asaas Checkout",
        asaasChargeId: providerChargeId,
        commercialAgentActionId: approvalActionId,
        externalReference,
        billingType,
        invoiceUrl,
        bankSlipUrl,
        clientEmail: customerEmail,
        clientPhone: customerPhone || null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      if (sameCustomer) {
        projection.update(leadSnap.ref, {
          asaasChargeId: providerChargeId,
          lastChargeAmount: amount,
          lastBillingType: billingType,
          updatedAt: FieldValue.serverTimestamp(),
        });
        projection.set(leadSnap.ref.collection("events").doc(`charge_${approvalActionId}`), {
          type: "finance_charge_created",
          title: "Cobrança criada",
          detail: `${description} gerada via Asaas.`,
          financeId: financeRef.id,
          asaasChargeId: providerChargeId,
          actorId: user.uid,
          actorName: user.name,
          createdAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      projection.update(actionRef, {
        status: "executed",
        executionPhase: "confirmed",
        lastExecutionError: FieldValue.delete(),
        executedAt: FieldValue.serverTimestamp(),
        executedBy: user.uid,
        executionResult: {
          financeId: financeRef.id,
          asaasChargeId: providerChargeId,
          invoiceUrl,
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { invoiceUrl, bankSlipUrl };
    });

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
      chargeId: providerChargeId,
      invoiceUrl: links.invoiceUrl || undefined,
      billingType: clean(receipt.billingType, 40) || billingType,
    };

    if (billingType === "PIX") responseData.pix = await readOptionalAsaasPix(responseData.chargeId);

    if (billingType === "BOLETO") {
      responseData.bankSlipUrl = links.bankSlipUrl || undefined;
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
