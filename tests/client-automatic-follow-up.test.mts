import assert from "node:assert/strict";
import test from "node:test";
import { canConfigureAutomaticReturn, readAutomaticReturnPolicy, readAutomaticReturnSettings, readAutomaticReturnTemplates } from "../lib/client-automatic-follow-up.ts";

const policy = { revision: null, enabled: false, stageId: "", hours: 24, siteText: "", channelId: "", templateId: "" };

test("automatic return configuration requires the same AI and response access as the API", () => {
  const all = { hasCapability: () => true, hasModule: () => true };
  assert.equal(canConfigureAutomaticReturn(all), true);
  for (const missing of ["manage_ai", "respond_inbox"]) assert.equal(canConfigureAutomaticReturn({ ...all, hasCapability: key => key !== missing }), false);
  for (const missing of ["ai", "crm"]) assert.equal(canConfigureAutomaticReturn({ ...all, hasModule: key => key !== missing }), false);
});

test("an incomplete saved response cannot be presented as a confirmed rule", () => {
  assert.deepEqual(readAutomaticReturnPolicy(policy), policy);
  for (const value of [null, { enabled: true }, { ...policy, revision: "" }, { ...policy, hours: 72 }, { ...policy, enabled: "false" }, { ...policy, siteText: "x".repeat(1025) }]) assert.equal(readAutomaticReturnPolicy(value), null);
});

test("missing or duplicated stage and channel catalogues are rejected before rendering the form", () => {
  const data = { policy, stages: [{ id: "qualificado", label: "Qualificado" }], channels: [] };
  assert.deepEqual(readAutomaticReturnSettings(data), data);
  assert.equal(readAutomaticReturnSettings({ ...data, stages: null }), null);
  assert.equal(readAutomaticReturnSettings({ ...data, channels: [{ id: "wa", label: 123 }] }), null);
  assert.equal(readAutomaticReturnSettings({ ...data, stages: [...data.stages, ...data.stages] }), null);
});

test("template responses require a usable identity and preview text", () => {
  const template = { id: "approved", templateName: "retomar", displayText: "Podemos retomar sua proposta?" };
  assert.deepEqual(readAutomaticReturnTemplates([template]), [template]);
  for (const value of [null, [{ ...template, id: "a/b" }], [{ ...template, displayText: null }], [template, template]]) assert.equal(readAutomaticReturnTemplates(value), null);
  assert.deepEqual(readAutomaticReturnTemplates([]), []);
});
