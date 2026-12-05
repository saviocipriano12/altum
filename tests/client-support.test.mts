import assert from "node:assert/strict";
import { test } from "node:test";
import { detectSupportTopic, isSupportTopic, redactSupportText, requestedSupportName, supportChannelRequested } from "../lib/client-support";

test("support only renames an operator after a direct request with one valid display name", () => {
  assert.equal(requestedSupportName("Por favor, mude meu nome para Ana D’Ávila."), "Ana D’Ávila");
  assert.equal(requestedSupportName("Pode trocar meu nome para João Silva, por favor?"), "João Silva");
  assert.equal(requestedSupportName("Como troco meu nome para Ana Silva?"), null);
  assert.equal(requestedSupportName("Mude o nome do meu cliente para Ana Silva"), null);
  assert.equal(requestedSupportName("Mude meu nome para Ana e meu e-mail"), null);
  assert.equal(requestedSupportName("Mude meu nome para Ana#123"), null);
});

test("support guides keep the requested channel and recognized subject", () => {
  assert.equal(detectSupportTopic("Bloqueei as notificações"), "notifications");
  assert.equal(detectSupportTopic("Como troco o cartão?"), "billing");
  assert.equal(detectSupportTopic("Meu Instagram desconectou"), "channels");
  assert.equal(supportChannelRequested("O Instagram parou de funcionar"), "instagram");
  assert.equal(isSupportTopic("rename_profile"), false);
});

test("the model's issue description has contact links and obvious credentials removed", () => {
  const clean = redactSupportText("Contato: nome@demo.invalid. senha: Fake123! e código 123456. Veja https://example.invalid/caso");
  assert.doesNotMatch(clean, /nome@|Fake123|123456|example\.invalid/);
  assert.match(clean, /\[dado de acesso\]/);
});
