type AiVoiceOption = { id: string; label: string; profile?: string };

export const RECOMMENDED_AI_VOICES: readonly AiVoiceOption[] = [
  { id: "marin", label: "Marin", profile: "Natural e equilibrada" },
  { id: "cedar", label: "Cedar", profile: "Segura e próxima" },
  { id: "coral", label: "Coral", profile: "Calorosa e positiva" },
  { id: "sage", label: "Sage", profile: "Calma e consultiva" },
  { id: "nova", label: "Nova", profile: "Clara e dinâmica" },
  { id: "echo", label: "Echo", profile: "Firme e conversacional" },
];

export const OTHER_AI_VOICES: readonly AiVoiceOption[] = [
  { id: "alloy", label: "Alloy" },
  { id: "ash", label: "Ash" },
  { id: "ballad", label: "Ballad" },
  { id: "fable", label: "Fable" },
  { id: "onyx", label: "Onyx" },
  { id: "shimmer", label: "Shimmer" },
  { id: "verse", label: "Verse" },
];

export function resolveAiVoice(value: unknown): AiVoiceOption {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return RECOMMENDED_AI_VOICES.find((voice) => voice.id === id) ??
    OTHER_AI_VOICES.find((voice) => voice.id === id) ??
    RECOMMENDED_AI_VOICES[0];
}
