import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { measureAltumSpeechDuration, normalizeVoice, prepareAltumVoiceReplyText, voiceReplyWrittenCompanion } from "../lib/server/ai/voice";
import { OTHER_AI_VOICES, RECOMMENDED_AI_VOICES } from "../lib/ai-voice-options";

test("voz da IA parte de uma fonte sem perdas e gera saidas separadas para WhatsApp e navegador", async () => {
  const voiceSource = await readFile(new URL("../lib/server/ai/voice.ts", import.meta.url), "utf8");
  const previewSource = await readFile(new URL("../app/api/tenant/[tenantId]/ai-voice/preview/route.ts", import.meta.url), "utf8");
  const nextConfigSource = await readFile(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(voiceSource, /ALTUM_TTS_SOURCE_FORMAT \|\| "wav"/);
  assert.match(voiceSource, /DEFAULT_MAX_VOICE_CHARS = 460/);
  assert.match(voiceSource, /uma única pessoa/);
  assert.match(voiceSource, /createMobileAudioRenditions/);
  assert.match(voiceSource, /contentType: "audio\/ogg; codecs=opus"/);
  assert.match(voiceSource, /playbackContentType: "audio\/mpeg"/);
  assert.match(voiceSource, /voice_synthesis_no_credits/);
  assert.match(previewSource, /speech\.playbackBuffer\.toString\("base64"\)/);
  assert.match(previewSource, /allowSourcePlaybackFallback: true/);
  assert.match(voiceSource, /nativeVoiceReady: false/);
  assert.match(nextConfigSource, /"\/api\/tenant\/\*\/ai-voice\/preview"/);
  assert.match(nextConfigSource, /"\/api\/internal\/jobs\/ai\/process"/);
  assert.match(nextConfigSource, /"\/api\/webhooks\/whatsapp"/);
  assert.match(previewSource, /saldo da API de áudio acabou/);
});

test("WhatsApp recebe nota de voz nativa em OGG Opus com flag de voz", async () => {
  const voiceSource = await readFile(new URL("../lib/server/ai/voice.ts", import.meta.url), "utf8");
  const metaSource = await readFile(new URL("../app/lib/server/whatsapp-channel.ts", import.meta.url), "utf8");
  const evolutionSource = await readFile(new URL("../lib/server/messaging/evolution-media.ts", import.meta.url), "utf8");
  assert.match(voiceSource, /voice: true/);
  assert.match(metaSource, /input\.voice === true \? \{ voice: true \}/);
  assert.match(evolutionSource, /sendWhatsAppAudio/);
  assert.match(evolutionSource, /encoding:\s*!String\(input\.contentType/);
});

test("duracao de WAV e medida pelo cabecalho; outros formatos sao marcados como estimativa", () => {
  const wav = Buffer.alloc(16_044);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(16_036, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt32LE(16_000, 28);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(16_000, 40);
  assert.deepEqual(measureAltumSpeechDuration(wav, "wav", "ola"), {
    durationMs: 1000,
    durationSource: "measured_wav",
  });
  assert.equal(measureAltumSpeechDuration(Buffer.from("not-an-audio"), "mp3", "uma frase curta").durationSource, "estimated_text");
});

test("as vozes que o painel oferece correspondem às aceitas pelo gerador", async () => {
  const choices = [...RECOMMENDED_AI_VOICES, ...OTHER_AI_VOICES].map(({ id }) => id);
  const pageSource = await readFile(new URL("../app/cliente/painel/ia/page.tsx", import.meta.url), "utf8");
  assert.deepEqual([...choices].sort(), ["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse"]);
  for (const voice of choices) assert.equal(normalizeVoice(voice.toUpperCase()), voice);
  assert.equal(normalizeVoice("unsupported"), "marin");
  assert.match(pageSource, /RECOMMENDED_AI_VOICES\.map/);
  assert.match(pageSource, /OTHER_AI_VOICES\.map/);
  assert.match(pageSource, /voice: selectedVoice.id/);
});

test("fala preços em reais e centavos sem desmontar datas, palavras ou referências", () => {
  assert.equal(prepareAltumVoiceReplyText("Pré-venda na terça-feira - AB-123 por R$ 1.299,90."),
    "Pré-venda na terça-feira. AB-123 por 1299 reais e 90 centavos.");
  assert.equal(prepareAltumVoiceReplyText("R$ 1,01, R$ 0,50 e R$ 12.00!"), "1 real e 1 centavo, 50 centavos e 12 reais!");
  assert.equal(prepareAltumVoiceReplyText("R$ 1.000,00 ou R$ 0,00."), "1000 reais ou 0 reais.");
});

test("a nota de voz curta respeita o limite e mantém condições completas por escrito", () => {
  const condition = "O desconto não vale " + "para este produto ".repeat(26) + "sem autorização.";
  const full = "O prazo é terça-feira. " + condition;
  for (const text of [full, condition]) {
    const spoken = prepareAltumVoiceReplyText(text, 260);
    assert.ok(spoken.length <= 260);
    assert.equal(prepareAltumVoiceReplyText(spoken, 260), spoken);
    assert.doesNotMatch(spoken, /desconto/);
    assert.match(spoken, /por escrito/);
    assert.equal(voiceReplyWrittenCompanion(text, 260), text);
  }
  assert.match(prepareAltumVoiceReplyText(full, 260), /^O prazo é terça-feira\./);
  assert.doesNotMatch(prepareAltumVoiceReplyText("Confira em HTTPS://example.invalid/product"), /https|example/i);
});
