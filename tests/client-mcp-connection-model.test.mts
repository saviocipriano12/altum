import assert from "node:assert/strict";
import test from "node:test";
import { appAllowed, describeScope, safeConnectionAddress } from "../app/cliente/painel/configuracoes/mcp/connection-model";
import { scopes } from "../lib/mcp/scope-catalog";

test("the guide shares a public MCP address without credentials or return parameters", () => {
  const endpoint = "https://cyprian.example/api/mcp/remote";
  assert.equal(safeConnectionAddress(endpoint), endpoint);
  for (const invalid of [
    endpoint + "?token=private",
    endpoint + "#private",
    "https://private@cyprian.example/api/mcp/remote",
    "https://cyprian.example/api/mcp/oauth/token",
    "http://cyprian.example/api/mcp/remote",
    "https://localhost/api/mcp/remote",
  ]) {
    assert.equal(safeConnectionAddress(invalid), "");
  }
  const loopback = "http://127.0.0.1:48233/api/mcp/remote";
  assert.equal(safeConnectionAddress(loopback, true), loopback);
  assert.equal(safeConnectionAddress(loopback), "");
});

test("the guide reflects unrestricted legacy policies and explicit app restrictions", () => {
  const policy = { enabled: true, writeMode: "disabled" as const, notes: "" };
  assert.equal(appAllowed({ ...policy, allowedClients: [] }, "claude"), true);
  assert.equal(appAllowed({ ...policy, allowedClients: ["chatgpt", "other"] }, "claude"), true);
  assert.equal(appAllowed({ ...policy, allowedClients: ["chatgpt"] }, "chatgpt"), true);
  assert.equal(appAllowed({ ...policy, allowedClients: ["chatgpt"] }, "claude"), false);
});

test("each authorization scope has a plain-language description", () => {
  for (const scope of scopes) assert.notEqual(describeScope(scope), "Permissão adicional");
  assert.equal(describeScope("constructor"), "Permissão adicional");
});
