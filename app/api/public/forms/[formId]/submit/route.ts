import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import {
  isCaptureFieldVisible,
  normalizeCaptureFields,
  normalizeCaptureFieldValue,
} from "@/lib/capture-form";
import { recordInboundLead } from "@/lib/server/lead-intake";
import { resolveCaptureFormOwner } from "@/lib/server/capture-form-owner";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";
import { recordNativeGrowthEvent } from "@/lib/server/growth/record-event";

type Body = {
  nome?: string;
  email?: string;
  telefone?: string;
  empresa?: string;
  mensagem?: string;
  customFields?: Record<string, unknown>;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  gclid?: string;
  fbclid?: string;
  landingPage?: string;
  referrer?: string;
};

type CustomFieldMap = Record<string, string | number | boolean>;

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export async function POST(
  req: Request,
  context: { params: Promise<{ formId: string }> }
) {
  try {
    const { formId } = await context.params;
    await assertPublicRateLimit(req, { scope: "capture_form_submit", subject: formId, limit: 8, windowMs: 10 * 60 * 1000 });
    const body = (await req.json()) as Body;

    const formSnap = await adminDb.collection("capture_forms").doc(formId).get();
    if (!formSnap.exists) {
      return NextResponse.json({ error: "Formulario nao encontrado." }, { status: 404 });
    }

    const form = formSnap.data() as Record<string, unknown>;
    if (String(form.status || "draft") !== "active") {
      return NextResponse.json({ error: "Formulario indisponivel no momento." }, { status: 403 });
    }

    const fields = normalizeCaptureFields(form.fields);
    const tenantId = clean(form.tenantId, 140);
    if (!tenantId) {
      return NextResponse.json({ error: "Formulario sem tenant vinculado." }, { status: 400 });
    }

    const nome = clean(body.nome, 180);
    const email = clean(body.email, 180).toLowerCase();
    const telefone = clean(body.telefone, 40);
    const empresa = clean(body.empresa, 180);
    const mensagem = clean(body.mensagem, 4000);
    const utmSource = clean(body.utmSource, 120);
    const utmMedium = clean(body.utmMedium, 120);
    const utmCampaign = clean(body.utmCampaign, 180);
    const utmTerm = clean(body.utmTerm, 160);
    const utmContent = clean(body.utmContent, 240);
    const gclid = clean(body.gclid, 240);
    const fbclid = clean(body.fbclid, 240);
    const landingPage = clean(body.landingPage, 500);
    const referrer = clean(body.referrer, 500);

    const customFieldEntries = fields
      .map((field) => [field.id, normalizeCaptureFieldValue(field, body.customFields?.[field.id])] as const)
      .filter(
        (
          entry
        ): entry is readonly [string, string | number | boolean] => entry[1] !== null
      );
    const customFieldValues: CustomFieldMap = Object.fromEntries(customFieldEntries);

    const missingRequiredField = fields.find((field) => {
      if (!field.required) return false;
      if (!isCaptureFieldVisible(field, customFieldValues)) return false;
      const value = customFieldValues[field.id];
      return value === undefined || value === null || value === "";
    });

    if (missingRequiredField) {
      return NextResponse.json(
        { error: `Campo obrigatorio: ${missingRequiredField.label}.` },
        { status: 400 }
      );
    }

    if (!nome && !email && !telefone) {
      return NextResponse.json(
        { error: "Informe nome, telefone ou email para enviar o formulario." },
        { status: 400 }
      );
    }

    const configuredOwner = await resolveCaptureFormOwner(tenantId, clean(form.defaultOwnerId, 140));
    const lead = await recordInboundLead({
      tenantId,
      sourceType: "capture_form",
      sourceId: formId,
      sourceLabel: clean(form.sourceLabel, 120) || "Formulario",
      channel: "site_form",
      nome,
      email,
      telefone,
      empresa,
      mensagem,
      customFields: customFieldValues,
      tags: [...(Array.isArray(form.tags) ? form.tags : []), "captacao_formulario"],
      defaultOwnerId: configuredOwner?.userId,
      defaultOwnerName: configuredOwner?.name,
      defaultPipelineStage: clean(form.defaultPipelineStage, 80) || "captado",
      attribution: {
        source: utmSource || clean(form.sourceLabel, 120) || "formulario",
        medium: utmMedium || "form",
        campaign: utmCampaign || "",
        term: utmTerm,
        content: utmContent,
        formId,
        formName: clean(form.name, 140) || "Formulario",
        landingPage,
        referrer,
        gclid,
        fbclid,
      },
      submission: {
        formId,
        formName: clean(form.name, 140) || "Formulario",
        sourceLabel: clean(form.sourceLabel, 120) || "Formulario",
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        utmContent,
        gclid,
        fbclid,
        landingPage,
        referrer,
      },
      automationActorId: "altum_capture_form",
      automationActorName: "ALTUM Capture",
    });

    await formSnap.ref.set(
      {
        submissionsCount: FieldValue.increment(1),
        lastSubmissionAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    await recordNativeGrowthEvent({
      tenantId,
      eventId: `capture-form:${formId}:${lead.leadId}:${Date.now()}`,
      name: "form_submitted",
      externalId: lead.leadId,
      url: landingPage,
      properties: { formId, formName: clean(form.name, 140) || "Formulario" },
      attribution: { source: utmSource, medium: utmMedium || "form", campaign: utmCampaign, content: utmContent, term: utmTerm, gclid, fbclid },
    }).catch((error) => console.error("Falha ao registrar evento nativo do formulario:", error));

    return NextResponse.json({
      ok: true,
      formId,
      leadId: lead.leadId,
      message: clean(form.successMessage, 220) || "Lead recebido com sucesso.",
    });
  } catch (error) {
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
    }
    console.error("Erro ao processar formulario publico:", error);
    return NextResponse.json({ error: "Falha ao enviar formulario." }, { status: 500 });
  }
}
