import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { generateBusinessBlueprint, type BusinessBlueprintInput } from "@/lib/business-blueprint";
import { applyBusinessBlueprint, BlueprintReviewRequiredError } from "@/lib/server/business-blueprint-provisioning";
import { interpretBusinessBrief, interpretBusinessBriefWithRules } from "@/lib/server/business-blueprint-ai";
import { normalizeProductOnboarding, onboardingContentRevision, savedOnboardingRevision } from "@/lib/server/product-onboarding";

type Body = {
  action?: "interpret" | "preview" | "apply";
  data?: BusinessBlueprintInput;
  brief?: string;
  current?: unknown;
  reviewedFingerprint?: string;
  onboarding?: boolean;
  expectedRevision?: string | null;
  reviewedRevision?: string;
};

export async function POST(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    assertTenantCapability(membership, "manage_settings");
    const body = (await req.json().catch(() => ({}))) as Body;
    if (body.action === "interpret") {
      const brief = String(body.brief || "").trim().slice(0, 8000);
      if (brief.length < 30) return NextResponse.json({ error: "Conte um pouco mais sobre como a empresa funciona e vende." }, { status: 400 });
      try {
        const interpreted = await interpretBusinessBrief({ brief, current: body.current });
        return NextResponse.json({ ok: true, tenantId, interpreted: interpreted.result, model: interpreted.model });
      } catch (aiError) {
        console.warn("Blueprint AI indisponível; usando interpretação local segura.", { tenantId, error: aiError instanceof Error ? aiError.message : "unknown" });
        return NextResponse.json({ ok: true, tenantId, interpreted: interpretBusinessBriefWithRules({ brief, current: body.current }), model: "altum_rules", warning: "A análise com IA ficou indisponível. A Cyprian preparou sugestões iniciais para você revisar." });
      }
    }
    if (!body.data?.company?.name || !body.data.company.segment || !body.data.offer?.summary || !body.data.sales?.salesMotion) {
      return NextResponse.json({ error: "Preencha empresa, segmento, oferta e forma de fechamento antes de preparar a prévia." }, { status: 400 });
    }
    const draft = body.onboarding === true ? normalizeProductOnboarding(body.data) : undefined;
    if (draft && (!draft.company.name || !draft.company.segment || !draft.offer.summary)) {
      return NextResponse.json({ error: "Preencha o nome, o segmento e a oferta da empresa para continuar." }, { status: 400 });
    }
    const draftRevision = draft ? onboardingContentRevision(draft) : null;
    const blueprint = generateBusinessBlueprint(draft || body.data);
    if (body.action === "apply") {
      if (draft && (body.reviewedRevision !== draftRevision || body.reviewedFingerprint !== blueprint.fingerprint)) {
        throw new BlueprintReviewRequiredError("As respostas mudaram desde a última prévia. Gere uma nova prévia antes de aplicar.");
      }
      if (body.reviewedFingerprint && body.reviewedFingerprint !== blueprint.fingerprint) {
        throw new BlueprintReviewRequiredError("As informações mudaram desde a última prévia. Revise o plano atualizado antes de aplicar.");
      }
      const applied = await applyBusinessBlueprint({
        tenantId, blueprint, actorId: user.uid, actorName: user.name,
        expectedDraftFingerprint: blueprint.fingerprint,
        draft: draft && draftRevision ? { state: draft, revision: draftRevision } : undefined,
      });
      return NextResponse.json({ ok: true, tenantId, blueprint, applied });
    }
    const ref = adminDb.collection("tenant_settings").doc(tenantId);
    const patch = {
      businessBlueprint: {
        draft: blueprint, draftFingerprint: blueprint.fingerprint, draftRevision: draftRevision || FieldValue.delete(),
        generatedAt: FieldValue.serverTimestamp(), generatedBy: user.uid,
      },
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (draft) {
      const saved = await adminDb.runTransaction(async (transaction) => {
        const current = await transaction.get(ref);
        const revision = savedOnboardingRevision(current.get("onboarding.product.state"));
        if (revision !== body.expectedRevision && revision !== draftRevision) return false;
        const appliedRevision = current.get("businessBlueprint.appliedRevision");
        const hasPendingDraft = current.get("onboarding.product.status") === "ready" &&
          (appliedRevision ? appliedRevision !== draftRevision : true);
        transaction.set(ref, { ...patch, onboarding: { product: {
          state: draft, hasPendingDraft, updatedAt: FieldValue.serverTimestamp(), updatedBy: user.uid, updatedByName: user.name,
        } } }, { merge: true });
        return true;
      });
      if (!saved) return NextResponse.json({ code: "draft_changed", error: "O rascunho mudou em outra aba. Confira a versão salva antes de continuar." }, { status: 409 });
    } else {
      await ref.set(patch, { merge: true });
    }
    return NextResponse.json({ ok: true, tenantId, blueprint, draftRevision });
  } catch (error) {
    if (error instanceof BlueprintReviewRequiredError) {
      return NextResponse.json({ error: error.message, code: "review_required" }, { status: 409 });
    }
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao gerar Business Blueprint:", error);
    return NextResponse.json({ error: "Falha ao gerar o Blueprint da empresa." }, { status: 500 });
  }
}
