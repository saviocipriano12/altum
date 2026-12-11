import "server-only";
import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import type { CampaignRecipientStatus, CampaignRunReference, CampaignRunResults } from "@/lib/campaign-run-results";
import type { SupportReply } from "@/lib/client-support";
import { getCampaignRunResults } from "@/lib/server/campaign-run-results";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const recipientLabels = {
  scheduled: ["agendado", "agendados"],
  queued: ["na fila", "na fila"],
  paused: ["pausado", "pausados"],
  cancelled: ["cancelado", "cancelados"],
  pending_confirmation: ["aguardando confirmação", "aguardando confirmação"],
  sent: ["enviado com entrega ainda sem confirmação", "enviados com entrega ainda sem confirmação"],
  delivered: ["entregue", "entregues"],
  read: ["lido", "lidos"],
  skipped: ["ignorado", "ignorados"],
  failed: ["com falha confirmada", "com falha confirmada"],
  unavailable: ["sem situação confirmada", "sem situação confirmada"],
} as const satisfies Record<CampaignRecipientStatus, readonly [string, string]>;
const statusList = new Intl.ListFormat("pt-BR");

function describeRun(result: CampaignRunResults) {
  const counts = new Map<CampaignRecipientStatus, number>();
  for (const { status } of result.recipients) counts.set(status, (counts.get(status) || 0) + 1);
  const totals = (Object.keys(recipientLabels) as CampaignRecipientStatus[]).flatMap(status => {
    const count = counts.get(status);
    return count ? [`${count} ${recipientLabels[status][count === 1 ? 0 : 1]}`] : [];
  });
  const statements: string[] = [];
  if (result.cancelled) statements.push("O agendamento consta como cancelado.");
  if (totals.length) statements.push(`Encontrei ${statusList.format(totals)} no resultado por destinatário.`);
  if (!result.audienceKnown) statements.push("Este histórico contém apenas os registros individuais disponíveis.");
  if (result.preflightExcluded) {
    const excluded = result.preflightExcluded;
    statements.push(excluded === 1
      ? "Um contato ficou fora na revisão do público."
      : `${excluded} contatos ficaram fora na revisão do público.`);
  }
  if (counts.has("pending_confirmation")) {
    statements.push("Abra o resultado e use Atualizar para conferir a confirmação do canal antes de tentar outro disparo.");
  } else if (result.cancelScheduledAt) {
    statements.push("Abra o resultado para conferir o horário previsto ou revisar o cancelamento.");
  } else if (counts.has("paused") || counts.has("queued")) {
    statements.push("Abra o resultado e use Atualizar para conferir se a fila avançou.");
  } else if (result.recovery?.started) {
    statements.push("A recuperação deste disparo já consta no histórico.");
  } else if (result.recovery?.eligibleCount) {
    statements.push("Abra o resultado para revisar a recuperação dos destinatários com falha elegível.");
  } else {
    statements.push("Abra o resultado para ver os detalhes disponíveis.");
  }
  return statements.join(" ");
}

export async function diagnoseSupportCampaign(
  user: PortalRequestUser, campaignRun: CampaignRunReference | null, unresolved: boolean,
): Promise<SupportReply> {
  const denied: SupportReply = {
    topic: "campaigns", offerHandoff: true,
    text: "Para conferir disparos, peça a quem administra a Cyprian na sua empresa para revisar seu acesso a Campanhas.",
  };
  if (!user.capabilities.includes("manage_automations") || !user.entitlements.modules.marketing) return denied;
  const guide: SupportReply = {
    topic: "campaigns", destination: "campaigns", offerHandoff: unresolved,
    text: "Em Disparos, abra um resultado ou agendamento, selecione os destinatários e use Pedir ajuda com este disparo. Assim posso conferir a situação desse envio.",
  };
  if (!campaignRun) return guide;

  try {
    const membership = await assertTenantAccess(user.uid, user.tenantId);
    assertTenantCapability(membership, "manage_automations");
    await assertTenantModule(user.tenantId, "marketing");
    const result = await getCampaignRunResults({ tenantId: user.tenantId, ...campaignRun }, { includeRecipientNames: false });
    if (!result) return {
      ...guide, offerHandoff: true,
      text: "Este disparo está indisponível nesta empresa. Abra Disparos para selecionar outro resultado.",
    };
    return { ...guide, campaignRun, text: describeRun(result) };
  } catch (error) {
    if (error instanceof TenantAccessError) return denied;
    console.warn("Consulta de disparo no suporte da Cyprian", error instanceof Error ? error.name : "erro inesperado");
    return {
      ...guide, offerHandoff: true,
      text: "Não consegui conferir o resultado agora. Tente conferir este disparo novamente ou peça ajuda à equipe.",
    };
  }
}
