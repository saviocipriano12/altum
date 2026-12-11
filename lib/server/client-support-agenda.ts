import "server-only";
import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import type { SupportReply } from "@/lib/client-support";
import { readAppointmentGoogleCalendar } from "@/lib/server/crm/google-calendar-appointment";
import { GoogleCalendarError } from "@/lib/server/crm/google-calendar";
import { assertTenantAccess, hasTenantCapability, TenantAccessError } from "@/lib/server/tenant";

function agendaGuide(user: PortalRequestUser): SupportReply {
  if (!user.entitlements.modules.crm) return {
    topic: "agenda", offerHandoff: true,
    text: "A Agenda não está disponível para esta empresa. Peça a quem administra a Cyprian para conferir seu acesso.",
  };
  return {
    topic: "agenda", destination: "agenda",
    text: "Abra o compromisso na Agenda e use Ajuda. Assim posso conferir o estado dessa reunião e o que falta para ela aparecer no Google Calendar.",
  };
}

export async function diagnoseSupportAppointment(user: PortalRequestUser, appointmentId: string | null, unresolved: boolean): Promise<SupportReply> {
  const guide = agendaGuide(user);
  if (!appointmentId || !guide.destination) return guide;
  try {
    const membership = await assertTenantAccess(user.uid, user.tenantId);
    if (!hasTenantCapability(membership, "edit_leads")) return {
      ...guide, offerHandoff: true,
      text: "Seu perfil pode abrir a Agenda. Para conferir a sincronização de uma reunião, peça ajuda ao responsável pelo compromisso ou a um gestor.",
    };
    const state = await readAppointmentGoogleCalendar({ tenantId: user.tenantId, userId: user.uid, appointmentId }, membership);
    const scoped: SupportReply = { ...guide, appointmentId, offerHandoff: unresolved };
    if (state.status === "inactive") return {
      ...scoped, text: "Esta reunião ainda não pode ser publicada. Abra a Agenda para conferir se o horário foi definido e se ela está agendada ou confirmada.",
    };
    if (state.status === "unpublished" || state.status === "removed") return {
      ...scoped, text: "A reunião foi cancelada na Cyprian. O registro indica que ela não tem um evento ativo no Google Calendar.",
    };
    if (state.status === "synced") return {
      ...scoped, text: "A última sincronização consta como concluída. Se você ainda não vê a reunião no Google, confira se abriu o mesmo calendário usado pela Cyprian.",
    };
    if (state.status === "working" || state.automatic?.state === "queued") return {
      ...scoped, text: state.status === "working" ? "A sincronização está em andamento. Confira novamente daqui a pouco."
        : "A atualização do Google Calendar está na fila. Confira novamente daqui a pouco para ver o resultado.",
    };
    if (!state.ready || ["reconnect_required", "calendar_write_unavailable"].includes(state.automatic?.reason || "")) {
      const canManage = hasTenantCapability(membership, "manage_channels");
      return {
        ...scoped, destination: canManage ? "calendar_integration" : "agenda",
        text: canManage
          ? "A publicação precisa de uma conexão autorizada com permissão para editar o calendário. Abra as configurações do Google Calendar e volte para conferir."
          : "A publicação precisa de uma conexão autorizada com permissão para editar o calendário. Peça a quem administra a empresa para revisar a conexão.",
      };
    }
    const reason = state.automatic?.reason;
    if (reason === "calendar_slot_occupied") return {
      ...scoped, text: "O Google Calendar informou que esse horário está ocupado. Abra a reunião na Agenda para conferir outra data ou horário.",
    };
    if (reason === "google_event_has_guests") return {
      ...scoped, text: "O Google Calendar tem convidados neste evento. Faça a alteração no Google para decidir como avisá-los.", offerHandoff: true,
    };
    if (reason === "appointment_past") return {
      ...scoped, text: "O horário original da reunião já passou. Abra a Agenda para conferir o registro antes de decidir o próximo passo.",
    };
    if (reason === "appointment_access_changed") return {
      ...scoped, text: "A atualização automática foi interrompida após uma mudança de acesso. O responsável atual pela reunião pode conferir e aplicar a atualização.",
      action: state.proof ? { kind: "review_calendar_sync" } : undefined,
    };
    return {
      ...scoped,
      text: state.status === "remove"
        ? "A reunião foi cancelada na Cyprian. Ainda há uma remoção pendente no Google Calendar. Você pode conferir o evento antes de removê-lo."
        : state.status === "update"
          ? "O evento do Google Calendar ainda precisa receber os dados atuais da reunião. Você pode conferir a alteração por aqui."
          : "Esta reunião está registrada na Agenda e ainda pode ser publicada no Google Calendar. Confira os dados antes de publicar.",
      action: state.proof ? { kind: "review_calendar_sync" } : undefined,
    };
  } catch (error) {
    if (error instanceof TenantAccessError || error instanceof GoogleCalendarError && error.code === "appointment_unavailable") return {
      ...guide, offerHandoff: true,
      text: "Não consegui acessar essa reunião com sua conta. Abra a Agenda e escolha um compromisso disponível para você.",
    };
    console.warn("Falha ao conferir a reunião pelo suporte:", error instanceof Error ? error.name : "erro inesperado");
    return { ...guide, offerHandoff: true, text: "Não consegui conferir a sincronização agora. Você pode tentar pela Agenda ou pedir ajuda à equipe." };
  }
}
