import assert from "node:assert/strict";
import { test } from "node:test";
import {
  channelCondition, channelInDirectory, channelType,
} from "../app/cliente/painel/configuracoes/canais/channel-directory.ts";

test("a seleção mantém o identificador exato e nunca cai na primeira conta", () => {
  const records = [{ id: "comercial-a", type: "whatsapp" }, { id: "comercial-b", type: "whatsapp" }];
  assert.equal(channelInDirectory(records, "comercial-b"), records[1]);
  assert.equal(channelInDirectory(records, ""), null);
  assert.equal(channelInDirectory(records, "de-outra-empresa"), null);
  assert.equal(channelType("site_form"), null);
});

test("um número ativo exige evidência de conexão e dos recursos que usa", () => {
  const base = { type: "whatsapp", status: "active", connectionStatus: "ready", inboundReady: true, outboundReady: true };
  assert.equal(channelCondition({ ...base, connectionStatus: "active", routingReady: true }).label, "Conexão a confirmar");
  assert.equal(channelCondition({ ...base, connectionStatus: "qr_required" }).label, "Aguardando pareamento");
  assert.equal(channelCondition({ ...base, outboundReady: false }).label, "Conexão parcial");
  assert.equal(channelCondition({ ...base, routingReady: true }).label, "Pronto para atender");
  assert.equal(channelCondition({ ...base, channelScope: "personal", routingReady: false }).label, "Pronto para atender");
  assert.equal(channelCondition({ ...base, distributionEnabled: false }).label, "Distribuição pausada");
});

test("anúncios com autorização e sincronização pendente ficam em estados distintos", () => {
  const base = { type: "meta_ads", status: "active", connectionStatus: "connected" };
  assert.equal(channelCondition({ ...base, connectionStatus: "revoked" }).label, "Desconectado");
  assert.equal(channelCondition({ ...base, syncReady: false }).label, "Sincronização pendente");
  assert.equal(channelCondition({ ...base, syncReady: true }).label, "Pronto para sincronizar");
});
