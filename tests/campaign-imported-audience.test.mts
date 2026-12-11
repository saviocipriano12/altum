import assert from "node:assert/strict";
import test from "node:test";
import { campaignImportBatchTag, readCampaignImportedAudience } from "../lib/campaign-imported-audience.ts";

test("a legacy import stays the audience boundary when other tags are present", () => {
  assert.deepEqual(readCampaignImportedAudience(undefined, ["imp_abcdef12", "Clientes recorrentes"]), {
    audience: { batchTag: "imp_abcdef12", label: "" }, tags: ["Clientes recorrentes"],
  });
  assert.deepEqual(readCampaignImportedAudience(undefined, ["imp_abcdef12", "imp_ghijkl12"]), {
    audience: null, tags: ["imp_abcdef12", "imp_ghijkl12"],
  });
});

test("a malformed imported selection is distinguishable from deliberately using the CRM base", () => {
  assert.equal(campaignImportBatchTag("../imp_abcdef"), null);
  assert.deepEqual(readCampaignImportedAudience({ batchTag: "inválido" }, []), {
    audience: { batchTag: "", label: "" }, tags: [],
  });
  assert.deepEqual(readCampaignImportedAudience(null, ["Clientes"]), { audience: null, tags: ["Clientes"] });
});
