import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import { clientReadinessCriterionHref } from "@/lib/client-readiness-navigation";
import type { SupportReply } from "@/lib/client-support";
import { productSetupStatus } from "@/lib/server/product-onboarding";
import { getTenantSettings } from "@/lib/server/tenant";

const blockerGuidance: Record<string, string> = {
  ai_enabled: "O atendimento com IA está desativado. Revise o Assistente Cyprian antes de habilitar.",
  knowledge_minimum: "O Assistente ainda precisa de mais informações publicadas para orientar as respostas.",
  owner_handoff: "Confira quem é responsável pela operação, quem assume as conversas da IA e qual é a equipe padrão.",
  usage_cost_limits: "Confira os limites mensais de uso e orçamento do Assistente Cyprian.",
};

export async function diagnoseSupportImplementation(user: PortalRequestUser, unresolved: boolean): Promise<SupportReply> {
  const topic = "implementation";
  const hasCapability = (capability: string) => user.capabilities.some(value => value === capability);
  if (!hasCapability("manage_settings")) {
    return { topic, text: "Quem administra a empresa pode consultar a Implantação e orientar o próximo passo.", offerHandoff: unresolved };
  }

  const base = { topic, destination: "implementation", offerHandoff: unresolved } as const;
  try {
    const settings = await getTenantSettings(user.tenantId);
    const setupStatus = productSetupStatus(settings?.onboarding);
    if (setupStatus === "not_started") {
      return { ...base, text: "A preparação da empresa ainda não começou. Em Implantação, escolha Preparar empresa para informar o que você vende e organizar a operação." };
    }
    if (setupStatus === "in_progress") {
      return { ...base, text: "Sua preparação tem um rascunho salvo. Em Implantação, escolha Continuar preparação para retomar de onde parou." };
    }

    const { getTenantReadinessSnapshot } = await import("@/lib/server/tenant-readiness");
    const readiness = await getTenantReadinessSnapshot(user.tenantId, settings);
    const blockers = readiness.checklist.filter(item => item.critical && item.blocking);
    const blocker = blockers.find(item =>
      Boolean(clientReadinessCriterionHref(item, user.tenantId, hasCapability, user.entitlements.modules.ai)));
    if (blocker) {
      const guidance = blocker.id === "channel_connected"
        ? readiness.summary.configuredMessagingChannels > 0 ? blocker.evidence : "Conecte um canal que possa receber e responder mensagens."
        : blockerGuidance[blocker.id];
      return {
        ...base,
        readinessItem: blocker.id,
        text: guidance ? `${guidance} Abra Implantação para resolver essa pendência.`
          : "Há uma pendência para revisar. Abra Implantação para ver o requisito e as opções para resolvê-lo.",
      };
    }
    if (blockers.length) {
      return { ...base, text: "Ainda há requisitos pendentes. Abra Implantação e peça ajuda a quem administra as áreas indicadas." };
    }

    if (readiness.whatsappDeliveryTest && !readiness.whatsappDeliveryTest.verifiedAt &&
        user.entitlements.modules.inbox && user.entitlements.modules.whatsapp &&
        hasCapability("manage_channels") && hasCapability("respond_inbox")) {
      return { ...base, text: "O número está configurado. Em Implantação, escolha Testar número conectado para conferir a entrada e a entrega antes do primeiro atendimento." };
    }
    if (readiness.activation.status === "approved") {
      return { ...base, text: unresolved
        ? "A Implantação está aprovada. Conte em qual tela o problema continuou ou envie à equipe o que você já tentou."
        : "A verificação da Implantação foi aprovada. Você pode consultar o resultado e os testes registrados na tela de Implantação." };
    }
    return { ...base, text: "Os requisitos foram atendidos. Em Implantação, escolha Registrar verificação para registrar o resultado." };
  } catch (error) {
    console.warn("Falha ao consultar a implantação no suporte da Cyprian:", error instanceof Error ? error.name : "erro inesperado");
    return { ...base, offerHandoff: true, text: "Não consegui conferir a implantação agora. Você pode abrir Implantação para consultar novamente ou pedir ajuda à equipe." };
  }
}
