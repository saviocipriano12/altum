export type AiResponseFormatPreference = "audio" | "text";
export type AiVoiceReplyMode = "audio_only" | "smart" | "always";

/** Explicit instructions are read across the complete current request. A later
 * correction wins; mentioning a previously sent audio is not a voice request. */
export function explicitCustomerResponseFormat(value: string): AiResponseFormatPreference | null {
  const text = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const signals: Array<{ index: number; format: AiResponseFormatPreference }> = [];
  const collect = (pattern: RegExp, format: AiResponseFormatPreference) => {
    for (const match of text.matchAll(pattern)) signals.push({ index: match.index!, format });
  };
  collect(/\b(?:nao (?:consigo|posso) (?:ouvir|escutar)|sem (?:audio|voz|fone)|nao (?:quero|mande|manda|envie|envia)(?: (?:em|por))? (?:audio|voz))\b/g, "text");
  collect(/\bnao (?:quero|mande|manda|envie|envia)(?: (?:em|por))? (?:texto|mensagem escrita)\b/g, "audio");
  const request = /\b(?:prefiro|quero|manda[r]?|mande|envia[r]?|envie|responda|responde[r]?|fala[r]?|fale)(?:\s+(?:me|comigo|receber|tudo|isso|so|somente|aqui|em|por|via|uma|mensagem)){0,5}\s+(audio|voz|texto|escrito|escrita)\b/g;
  for (const match of text.matchAll(request)) {
    const prefix = text.slice(Math.max(0, match.index! - 6), match.index!);
    if (/\bnao\s+$/.test(prefix)) continue;
    signals.push({ index: match.index!, format: /^(audio|voz)$/.test(match[1]) ? "audio" : "text" });
  }
  collect(/\b(?:audio|voz) (?:por favor|em vez de texto)\b/g, "audio");
  collect(/\b(?:texto|escrito) (?:por favor|em vez de audio)\b/g, "text");
  return signals.sort((a, b) => b.index - a.index)[0]?.format || null;
}

export type AiVoiceReplyDecision = {
  shouldSend: boolean;
  reason:
    | "voice_not_available"
    | "lead_prefers_text"
    | "lead_prefers_audio"
    | "inbound_audio"
    | "voice_audio_only_mode"
    | "voice_always_mode"
    | "smart_requires_audio_signal";
};

export function shouldProactivelySendVoiceReply(input: {
  preference: AiResponseFormatPreference | null;
  voiceReplyEnabled: boolean;
  voiceReplyMode?: AiVoiceReplyMode;
  shouldUseWhatsApp: boolean;
  serviceWindowClosed: boolean;
  hasChannel: boolean;
  hasLeadPhone: boolean;
  inboundMessageType?: string | null;
}): AiVoiceReplyDecision {
  if (
    !input.voiceReplyEnabled ||
    !input.shouldUseWhatsApp ||
    input.serviceWindowClosed ||
    !input.hasChannel ||
    !input.hasLeadPhone
  ) {
    return { shouldSend: false, reason: "voice_not_available" };
  }

  const inboundType = String(input.inboundMessageType || "").trim().toLowerCase();
  if (input.preference === "text") return { shouldSend: false, reason: "lead_prefers_text" };
  if (input.preference === "audio") return { shouldSend: true, reason: "lead_prefers_audio" };
  if (inboundType === "audio") return { shouldSend: true, reason: "inbound_audio" };
  if (input.voiceReplyMode === "always") return { shouldSend: true, reason: "voice_always_mode" };
  if (input.voiceReplyMode === "audio_only") {
    return { shouldSend: false, reason: "voice_audio_only_mode" };
  }

  return { shouldSend: false, reason: "smart_requires_audio_signal" };
}

export function shouldPlanAudioResponse(input: {
  preference: AiResponseFormatPreference | null;
  voiceReplyEnabled: boolean;
  voiceReplyMode?: AiVoiceReplyMode;
  inboundMessageType?: string | null;
}) {
  if (!input.voiceReplyEnabled || input.preference === "text") return false;
  if (input.preference === "audio") return true;
  if (String(input.inboundMessageType || "").trim().toLowerCase() === "audio") return true;
  return input.voiceReplyMode === "always";
}
