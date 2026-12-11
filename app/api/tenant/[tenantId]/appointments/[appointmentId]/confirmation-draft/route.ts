import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { validMeetingUrl } from "@/lib/assisted-meeting-context";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { isConversationMessageId } from "@/lib/conversation-source-link";
import { assertAssignedCommercialRecordAccess, assertChatCommercialAccess } from "@/lib/server/commercial-access";
import { appointmentTimeZone } from "@/lib/server/commercial-os/appointment-wall-time";
import { appointmentDateIso } from "@/lib/server/crm/appointment-mutation";
import { observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";
import { TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";

export async function GET(req: Request, { params }: { params: Promise<{ tenantId: string; appointmentId: string }> }) {
  try {
    const [user, { tenantId, appointmentId }] = await Promise.all([requireRequestUser(req), params]);
    const chatId = commercialRecordId(new URL(req.url).searchParams.get("chatId"));
    if (!chatId || !commercialRecordId(appointmentId) || !commercialRecordId(tenantId)) {
      return NextResponse.json({ error: "O compromisso ou a conversa é inválido." }, { status: 400 });
    }

    const draft = await adminDb.runTransaction(async tx => {
      const membership = await assertTransactionalTenantAuthority(tx, {
        tenantId, userId: user.uid, capability: "respond_inbox", module: "inbox",
      });
      await assertTenantModule(tenantId, "crm");
      const appointment = (await tx.get(adminDb.collection("appointments").doc(appointmentId))).data();
      const leadId = commercialRecordId(appointment?.leadId);
      if (!appointment || appointment.tenantId !== tenantId || appointment.sourceChatId !== chatId ||
        appointment.requestedByCustomer !== true || !leadId || !isConversationMessageId(appointment.sourceMessageId)) return null;

      assertAssignedCommercialRecordAccess(membership, user.uid, appointment);
      const chat = await assertChatCommercialAccess({ tenantId, userId: user.uid, chatId, membership, transaction: tx });
      if (chat.leadId !== leadId || chat.deletedAt || chat.opportunityUnlinked || chat.isGroup || chat.groupJid) return null;
      const [lead, message, settings] = await tx.getAll(
        adminDb.collection("leads").doc(leadId),
        adminDb.collection("messages").doc(appointment.sourceMessageId),
        adminDb.collection("tenant_settings").doc(tenantId),
      );
      if (lead.get("tenantId") !== tenantId || lead.get("deletedAt") ||
        !appointment.sourceLeadGeneration?.isEqual?.(lead.createTime)) return null;
      assertAssignedCommercialRecordAccess(membership, user.uid, lead.data()!);
      const created = message.createTime;
      const generation = created && String(created.seconds).padStart(12, "0") + ":" + String(created.nanoseconds).padStart(9, "0");
      if (message.get("tenantId") !== tenantId || message.get("chatId") !== chatId ||
        message.get("sender") !== "client" || message.get("deletedAt") ||
        (message.get("leadId") && message.get("leadId") !== leadId) ||
        !generation || generation !== appointment.sourceMessageGeneration ||
        observationSnapshotVersion(message.updateTime) !== appointment.sourceMessageRevision) return null;

      const startAt = appointmentDateIso(appointment.startAt);
      const endAt = appointmentDateIso(appointment.endAt);
      const timeZone = appointmentTimeZone(settings.get("timezone"));
      if (appointment.status !== "confirmed" || !startAt || !endAt || !timeZone ||
        startAt <= new Date().toISOString() || endAt <= startAt) return null;

      const start = new Date(startAt);
      const date = new Intl.DateTimeFormat("pt-BR", {
        timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric",
      }).format(start);
      const time = new Intl.DateTimeFormat("pt-BR", {
        timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset",
      }).format(start);
      const location = typeof appointment.location === "string" ? appointment.location.replace(/\s+/gu, " ").trim().slice(0, 180) : "";
      const link = typeof appointment.meetingUrl === "string" ? validMeetingUrl(appointment.meetingUrl) : null;
      return [
        "Olá! Sua reunião ficou confirmada para " + date + ", às " + time + ".",
        location ? "Local: " + location : "",
        link ? "Link da reunião: " + link : "",
        "Se precisar ajustar o horário, me avise por aqui.",
      ].filter(Boolean).join("\n");
    });

    const headers = { "Cache-Control": "private, no-store" };
    return draft ? NextResponse.json({ chatId, appointmentId, draft }, { headers })
      : NextResponse.json({ error: "A confirmação não está disponível nesta conversa. Confira o compromisso na Agenda." }, { status: 409, headers });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("Erro ao preparar confirmação de reunião:", error);
    return NextResponse.json({ error: "Não foi possível preparar a confirmação agora." }, { status: 500 });
  }
}
