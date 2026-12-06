import { after, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { createHash, randomUUID } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import {
  isCaptureFieldVisible,
  normalizeCaptureFields,
  normalizeCaptureFieldValue,
} from "@/lib/capture-form";
import { enqueueIncomingMessageJob, processAiJobAfterSettle, triggerAiQueueWorker } from "@/lib/server/ai/queue";
import { runLeadAutomations } from "@/lib/server/automations";
import { resolveCaptureFormOwner } from "@/lib/server/capture-form-owner";
import { buildIncomingChatOperationalPatch, resolveFirstResponseSlaMinutes } from "@/lib/server/chat-operations";
import { upsertContactProfile } from "@/lib/server/contact-profile";
import { CaptureRequestConflict, recordInboundLead } from "@/lib/server/lead-intake";
import { getTenantSettings } from "@/lib/server/tenant";
import { loadInboundAssignmentTeam, prepareInboundAssignment, prepareInboundReservationConsumption,
  preparePreferredInboundAssignment, reserveInboundAssignment } from "@/lib/server/tenant-routing";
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
  requestId?: string;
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
    await assertPublicRateLimit(req, { scope: "capture_chat_start", subject: formId, limit: 5, windowMs: 10 * 60 * 1000 });
    const body = (await req.json()) as Body;
    if (body.requestId !== undefined && (typeof body.requestId !== "string" || !/^[a-f0-9]{32}$/.test(body.requestId))) {
      return NextResponse.json({ error: "Identificação de conversa inválida." }, { status: 400 });
    }

    const formSnap = await adminDb.collection("capture_forms").doc(formId).get();
    if (!formSnap.exists) {
      return NextResponse.json({ error: "Formulario nao encontrado." }, { status: 404 });
    }

    const form = formSnap.data() as Record<string, unknown>;
    if (String(form.status || "draft") !== "active") {
      return NextResponse.json({ error: "Formulario indisponivel." }, { status: 403 });
    }

    const fields = normalizeCaptureFields(form.fields);
    const tenantId = clean(form.tenantId, 140);
    const tenantSettings = await getTenantSettings(tenantId);
    const slaMinutes = resolveFirstResponseSlaMinutes(tenantSettings as Record<string, unknown> | null);
    const nome = clean(body.nome, 180);
    const email = clean(body.email, 180).toLowerCase();
    const telefone = normalizePhoneBR(clean(body.telefone, 40));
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
    const startKey = body.requestId ? createHash("sha256").update(JSON.stringify([tenantId, formId, body.requestId])).digest("hex") : null;
    const captureRequest = startKey ? {
      id: `site_start_${startKey}`,
      fingerprint: createHash("sha256").update(JSON.stringify([nome, email, telefone, empresa, mensagem, [...customFieldEntries].sort()])).digest("hex"),
    } : undefined;

    const missingRequiredField = fields.find((field) => {
      if (!field.required) return false;
      if (!isCaptureFieldVisible(field, customFieldValues)) return false;
      const value = customFieldValues[field.id];
      return value === undefined || value === null || value === "";
    });

    if (missingRequiredField) {
      return NextResponse.json({ error: `Campo obrigatorio: ${missingRequiredField.label}.` }, { status: 400 });
    }

    if (!nome && !email && !telefone) {
      return NextResponse.json({ error: "Informe nome, telefone ou email." }, { status: 400 });
    }

    const existingLeadSnap = telefone || email
      ? await adminDb
          .collection("leads")
          .where("tenantId", "==", tenantId)
          .where(telefone ? "telefone" : "email", "==", telefone || email)
          .limit(1)
          .get()
      : null;
    const existingLead =
      existingLeadSnap && !existingLeadSnap.empty
        ? (existingLeadSnap.docs[0].data() as Record<string, unknown>)
        : {};
    const existingOwnerId = clean(existingLead.ownerId || existingLead.assignedTo || existingLead.ownerUserId, 140);
    const configuredOwner = existingOwnerId ? null : await resolveCaptureFormOwner(tenantId, clean(form.defaultOwnerId, 140));
    const siteChatRouting = { channel: "site_chat", requireChannelAccess: true };
    // A fresh submission can share a CRM record without sharing a chat.
    const chats = adminDb.collection("chats");
    const chatRef = startKey ? chats.doc(`site_chat_${startKey}`) : chats.doc();
    const originalReservation = existingOwnerId || configuredOwner
      ? null
      : await reserveInboundAssignment(tenantId, chatRef.id, siteChatRouting);
    const defaultOwner = configuredOwner || originalReservation;

    const intake = await recordInboundLead({
      tenantId,
      sourceType: "site_chat_widget",
      sourceId: null,
      sourceLabel: clean(form.sourceLabel, 120) || "Site chat",
      channel: "site_chat",
      nome,
      email,
      telefone,
      empresa,
      mensagem,
      customFields: customFieldValues,
      tags: [...(Array.isArray(form.tags) ? form.tags : []), "site_chat", "captacao_widget"],
      defaultOwnerId: defaultOwner?.userId,
      defaultOwnerName: defaultOwner?.name,
      defaultPipelineStage: clean(form.defaultPipelineStage, 80) || "captado",
      captureRequest,
      attribution: {
        source: utmSource || clean(form.sourceLabel, 120) || "site_chat",
        medium: utmMedium || "chat",
        campaign: utmCampaign,
        term: utmTerm,
        content: utmContent,
        formId,
        formName: clean(form.name, 140) || "Widget chat",
        landingPage,
        referrer,
        gclid,
        fbclid,
        channel: "site_chat",
        sourceType: "site_chat_widget",
        sourceLabel: clean(form.sourceLabel, 120) || "Site chat",
      },
      submission: {
        formId,
        formName: clean(form.name, 140) || "Widget chat",
        sourceLabel: clean(form.sourceLabel, 120) || "Site chat",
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
      automationActorId: "site_chat_widget",
      automationActorName: "Site Chat Widget",
    });

    const leadRef = adminDb.collection("leads").doc(intake.leadId);
    const leadSnap = await leadRef.get();
    const resolvedLead = leadSnap.exists ? (leadSnap.data() as Record<string, unknown>) : {};
    const leadOwnerId = clean(resolvedLead.ownerId || resolvedLead.assignedTo || resolvedLead.ownerUserId, 140);

    const newToken = randomUUID();
    const initialMessage = mensagem ? adminDb.collection("messages").doc() : null;
    const knownOwner = configuredOwner?.userId === leadOwnerId ? configuredOwner
      : existingOwnerId && existingOwnerId === leadOwnerId ? await resolveCaptureFormOwner(tenantId, leadOwnerId) : null;
    const operators = await loadInboundAssignmentTeam(tenantId, siteChatRouting);
    const chatPayload: Record<string, unknown> = {
      tenantId,
      leadId: intake.leadId,
      channel: "site_chat",
      sourceType: "site_chat_widget",
      sourceId: formId,
      contactName: nome || clean(resolvedLead.nome, 180) || "Lead",
      contactPhone: telefone || clean(resolvedLead.telefone, 40),
      contactEmail: email || clean(resolvedLead.email, 180),
      company: empresa || clean(resolvedLead.empresa, 180),
      priority: "medium",
      publicAccessToken: newToken,
      ...(initialMessage ? { siteStartMessageId: initialMessage.id } : {}),
      publicAccessTokenCreatedAt: FieldValue.serverTimestamp(),
      lastMessage: mensagem || "Conversa iniciada no site",
      lastMessageTime: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const session = await adminDb.runTransaction(async (entry) => {
      const submissionRef = intake.submissionId ? adminDb.collection("capture_submissions").doc(intake.submissionId) : null;
      const [existingChat, captured] = startKey && submissionRef
        ? await Promise.all([entry.get(chatRef), entry.get(submissionRef)]) : [null, null];
      const current = existingChat?.data();
      if (current) {
        if (current.tenantId !== tenantId || current.sourceId !== formId || current.leadId !== intake.leadId || typeof current.publicAccessToken !== "string") {
          throw new CaptureRequestConflict();
        }
        return { token: current.publicAccessToken, messageId: clean(current.siteStartMessageId, 140), queued: Boolean(current.siteStartQueuedAt), created: false };
      }
      if (captured?.get("chatId")) throw new CaptureRequestConflict();
      const slot = await prepareInboundReservationConsumption(entry, tenantId, chatRef.id);
      const preferred = !slot?.operator && knownOwner?.canRespondInSiteChat
        ? await preparePreferredInboundAssignment(entry, tenantId, knownOwner.userId, siteChatRouting.channel) : null;
      const automatic = !slot?.operator && !preferred ? await prepareInboundAssignment(entry, tenantId, operators, siteChatRouting) : null;
      const assigned = slot?.operator || preferred?.operator || automatic?.operator;
      slot?.commit();
      preferred?.commit();
      automatic?.commit();
      entry.create(chatRef, {
        ...chatPayload,
        assignedTo: assigned?.userId || null,
        ownerId: assigned?.userId || null,
        ownerName: assigned?.name || null,
        assignedUserName: assigned?.name || null,
        ...buildIncomingChatOperationalPatch({ status: "open", assignedTo: assigned?.userId, slaMinutes }),
      });
      if (initialMessage) entry.create(initialMessage, {
        chatId: chatRef.id, tenantId, leadId: intake.leadId, sender: "client", text: mensagem,
        type: "text", status: "received", channel: "site_chat", createdAt: FieldValue.serverTimestamp(),
      });
      if (submissionRef) entry.update(submissionRef, { chatId: chatRef.id });
      entry.update(formSnap.ref, {
        submissionsCount: FieldValue.increment(1),
        lastSubmissionAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { token: newToken, messageId: initialMessage?.id || "", queued: false, created: true };
    });

    if (session.created) await recordNativeGrowthEvent({
      tenantId,
      eventId: `site-chat:${chatRef.id}`,
      name: "form_submitted",
      externalId: intake.leadId,
      url: landingPage,
      properties: { formId, chatId: chatRef.id, channel: "site_chat" },
      attribution: { source: utmSource, medium: utmMedium || "chat", campaign: utmCampaign, content: utmContent, term: utmTerm, gclid, fbclid },
    }).catch((error) => console.error("Falha ao registrar evento nativo do chat:", error));

    await upsertContactProfile({
      tenantId,
      phone: telefone || clean(resolvedLead.telefone, 40),
      leadId: intake.leadId,
      channel: "site_chat",
      name: nome || clean(resolvedLead.nome, 180) || "Lead",
      email: email || clean(resolvedLead.email, 180),
      company: empresa || clean(resolvedLead.empresa, 180),
    });

    if (session.messageId && !session.queued) {
      await runLeadAutomations({
        tenantId,
        trigger: "message_received",
        sourceMessageId: session.messageId,
        leadId: intake.leadId,
        chatId: chatRef.id,
        channel: "site_chat",
        messageText: mensagem,
        actorId: "site_chat_widget",
        actorName: "Site Chat Widget",
      });

      const queue = await enqueueIncomingMessageJob({
        tenantId,
        chatId: chatRef.id,
        messageId: session.messageId,
        source: "site_chat_widget",
        dedupeKey: `${tenantId}_${session.messageId}`,
      });
      await chatRef.update({ siteStartQueuedAt: FieldValue.serverTimestamp() });
      triggerAiQueueWorker({ limit: 8, drain: true });
      after(async () => {
        await processAiJobAfterSettle(queue.jobId, { source: "site_chat_widget" });
      });
    }

    return NextResponse.json({
      ok: true,
      tenantId,
      leadId: intake.leadId,
      chatId: chatRef.id,
      token: session.token,
    });
  } catch (error) {
    if (error instanceof CaptureRequestConflict) {
      return NextResponse.json({ error: "Revise os dados para iniciar uma nova conversa." }, { status: 409 });
    }
    if (error instanceof PublicRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
    }
    console.error("Erro ao iniciar chat publico:", error);
    return NextResponse.json({ error: "Falha ao iniciar chat." }, { status: 500 });
  }
}

