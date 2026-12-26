import test, { after } from "node:test";
import assert from "node:assert/strict";
import { qaWaveBuffer } from "./fixtures/audio-wave.mts";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", OPENAI_API_KEY: "fictional-not-a-key" });
const { adminDb: db } = await import("../app/lib/server/firebase-admin.ts");
const { enrichInboundMessageForAgent: enrich } = await import("../lib/server/ai/multimodal.ts");
const { inboundSourceProof } = await import("../lib/server/ai/inbound-enrichment-source.ts");
const { conversationMessageContent } = await import("../lib/server/ai/customer-content.ts");
const tenantId = `qa_audio_understanding_${Date.now()}`;
let fileName = "";
let sequence = 0, calls = 0, fail = false, transcript = "Tamanho GG";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), "https://api.openai.com/v1/audio/transcriptions", "no real provider or business transport is allowed");
  assert.ok(init?.body instanceof FormData); assert.equal(init.body.get("language"), "pt"); calls++;
  fileName = (init.body.get("file") as File).name;
  return fail ? new Response("fictional unavailable", { status: 503 }) : Response.json({ text: transcript });
};
async function fixture() {
  const id = `${tenantId}_${++sequence}`, chat = db.collection("chats").doc(`${id}_chat`), lead = db.collection("leads").doc(`${id}_lead`),
    message = db.collection("messages").doc(`${id}_message`);
  await lead.set({ tenantId, nome: "Cliente fictício", pipelineStage: "captado", createdAt: new Date() });
  await chat.set({ tenantId, leadId: lead.id, channel: "whatsapp", createdAt: new Date() });
  await message.set({ tenantId, chatId: chat.id, leadId: lead.id, sender: "client", type: "audio", text: "", mediaDuration: 20,
    mediaUrl: `data:audio/wav;base64,${qaWaveBuffer().toString("base64")}`, createdAt: new Date() });
  return { message, input: async () => ({ tenantId, chatId: chat.id, messageId: message.id, message: (await message.get()).data()! }) };
}
after(async () => {
  globalThis.fetch = originalFetch;
  for (const name of ["chats", "leads", "messages", "crm_observation_jobs"]) {
    for (const row of (await db.collection(name).where("tenantId", "==", tenantId).get()).docs) await db.recursiveDelete(row.ref);
  }
  await db.terminate();
});

test("audio normalization, persistence, cache and history retain the last correction beyond the old cutoffs", async () => {
  const f = await fixture(); transcript = `${"Preciso explicar meu atendimento e as opções que vi. ".repeat(85)}Corrigindo: GG, não G. Quero saber o prazo antes de comprar.`;
  const first = await enrich(await f.input()); assert.equal(first.normalizedText, transcript);
  const row = await f.message.get(); assert.equal(row.get("aiNormalizedText"), transcript);
  assert.ok(conversationMessageContent(row.data()!, row.createTime).endsWith("antes de comprar."));
  const before = calls, cached = await enrich(await f.input());
  assert.equal(cached.source, "cached"); assert.equal(cached.normalizedText, transcript); assert.equal(calls, before);
});

test("a meaningful short answer after a long pause is not rejected solely by duration and word count", async () => {
  const f = await fixture(); transcript = "Tamanho GG";
  const result = await enrich(await f.input()); assert.equal(result.normalizedText, "Tamanho GG");
  assert.equal((await f.message.get()).get("aiMediaProcessError"), null);
});

test("an explicitly unintelligible short audio is unavailable, not a customer statement", async () => {
  const f = await fixture(); await f.message.update({ mediaDuration: 2 }); transcript = "[inaudível]";
  await enrich(await f.input()); const row = await f.message.get();
  assert.equal(row.get("aiMediaProcessError"), "audio_transcription_low_clarity");
  assert.match(conversationMessageContent(row.data()!, row.createTime), /transcrição indisponível/);
});

test("a legacy transcript cut at 1400 is reprocessed once and a provider failure cannot preserve that stale interpretation", async () => {
  const f = await fixture(), source = await f.message.get(), legacy = "a".repeat(1400);
  await f.message.update({ aiNormalizedText: legacy, aiMultimodalSummary: "Audio transcrito: antigo", aiMediaWriteToken: "legacy",
    aiMediaSourceProof: inboundSourceProof(source.data()!, source.createTime!) });
  transcript = "O correto é GG. Quero continuar por texto.";
  const before = calls, corrected = await enrich(await f.input()); assert.equal(calls, before + 1); assert.equal(corrected.normalizedText, transcript);
  assert.equal((await f.message.get()).get("aiMediaContentVersion"), 2);
  const f2 = await fixture(), s2 = await f2.message.get();
  await f2.message.update({ aiNormalizedText: legacy, aiMediaWriteToken: "legacy", aiMediaSourceProof: inboundSourceProof(s2.data()!, s2.createTime!) });
  fail = true;
  try { const unavailable = await enrich(await f2.input()); assert.equal(unavailable.source, "fallback"); assert.notEqual(unavailable.normalizedText, legacy); }
  finally { fail = false; }
});

test("only noise is unavailable, while a short correction after a noise marker stays in history", async () => {
  for (const value of ["[inaudível] [silêncio]...", "[ruído] (incompreensível)", "[noise] (no speech)", "…", "(música)"]) {
    const f = await fixture(); transcript = value;
    await enrich(await f.input());
    const row = await f.message.get();
    assert.equal(row.get("aiMediaProcessError"), "audio_transcription_low_clarity");
    assert.match(conversationMessageContent(row.data()!, row.createTime), /transcrição indisponível/);
  }
  for (const value of ["G", "Não", "2", "[ruído] Na verdade quero GG", "(silêncio) Não quero comprar"]) {
    const f = await fixture(); transcript = value;
    await enrich(await f.input());
    const row = await f.message.get();
    assert.equal(row.get("aiMediaProcessError"), null);
    assert.equal(conversationMessageContent(row.data()!, row.createTime), value);
    assert.equal((await enrich(await f.input())).source, "cached");
  }
});

test("noise-only legacy cache is not a buyer statement and a failed retry removes its stale summary", async () => {
  const f = await fixture(), src = await f.message.get(), noise = "(ruído) [inaudível]";
  await f.message.update({ aiNormalizedText: noise, aiMultimodalSummary: "Audio transcrito: " + noise, aiMediaWriteToken: "legacy",
    aiMediaSourceProof: inboundSourceProof(src.data()!, src.createTime!) });
  const cached = await f.message.get();
  assert.match(conversationMessageContent(cached.data()!, cached.createTime), /transcrição indisponível/);
  fail = true;
  try {
    assert.equal((await enrich(await f.input())).source, "fallback");
    assert.equal((await f.message.get()).get("aiMultimodalSummary"), null);
  } finally { fail = false; }
});

test("transcription request labels mobile formats by the declared MIME type", async () => {
  for (const [mime, extension] of [["audio/mp4", "mp4"], ["audio/x-m4a", "m4a"], ["audio/ogg; codecs=opus", "ogg"],
    ["audio/webm; codecs=opus", "webm"], ["audio/mpeg", "mp3"], ["audio/flac", "flac"]]) {
    const f = await fixture(); transcript = "Só amanhã";
    await f.message.update({ mediaUrl: "data:" + mime + ";base64," + qaWaveBuffer().toString("base64") });
    assert.equal((await enrich(await f.input())).normalizedText, transcript);
    assert.equal(fileName, "audio." + extension);
  }
});
