export type TrackingConfiguration = {
  enabled: boolean;
  publicWriteKey: string;
  allowedDomains: string[];
  consentMode: "required" | "implicit";
  lastEventAt?: string | null;
  lastEventName?: string;
};

export function trackingInstallationState(config?: TrackingConfiguration) {
  if (!config?.publicWriteKey) return { title: "Instalação ainda não iniciada", ready: false };
  if (!config.enabled) return { title: "Coleta pausada", ready: false };
  if (!config.lastEventAt) return { title: "Aguardando o primeiro evento", ready: false };
  return { title: "Eventos recebidos", ready: true };
}

export function trackingInstallCode(origin: string, config?: TrackingConfiguration) {
  if (!config?.publicWriteKey || !/^[A-Za-z0-9_-]+$/.test(config.publicWriteKey)) return "";
  try {
    const script = new URL("/cyprian-tracker.js", origin);
    if (script.protocol !== "http:" && script.protocol !== "https:") return "";
    return `<script async src="${script.href}" data-key="${config.publicWriteKey}" data-consent-mode="${config.consentMode === "implicit" ? "implicit" : "required"}"></script>`;
  } catch {
    return "";
  }
}

export function trackingDomains(text: string) {
  return [...new Set(text.split(/[\n,]/).map(value => value.trim()).filter(Boolean))];
}

export function trackingInstructions(config: TrackingConfiguration, snippet: string) {
  return [
    "Instale este código uma vez no modelo do site, antes do fechamento de </body>.",
    `Domínios autorizados: ${config.allowedDomains.join(", ") || "nenhum"}.`,
    snippet,
    config.consentMode === "required" ? 'Quando o visitante aceitar a medição, chame Cyprian.consent("granted"). Para uma recusa, chame Cyprian.consent("denied").' : "",
    "Abra uma página do site e confira o evento em Campanhas > Rastreamento.",
  ].filter(Boolean).join("\n\n");
}
