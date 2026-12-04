import assert from "node:assert/strict";
import test from "node:test";
import { trackingDomains, trackingInstallationState, trackingInstallCode, trackingInstructions } from "../lib/client-tracking-setup.ts";

const config = { enabled: true, publicWriteKey: "alt_pk_test-only", allowedDomains: ["example.com"], consentMode: "required" as const };

test("setting up a site distinguishes missing configuration, paused collection and waiting for evidence", () => {
  assert.equal(trackingInstallationState().title, "Instalação ainda não iniciada");
  assert.equal(trackingInstallationState({ ...config, enabled: false }).title, "Coleta pausada");
  assert.deepEqual(trackingInstallationState(config), { title: "Aguardando o primeiro evento", ready: false });
  assert.equal(trackingInstallationState({ ...config, lastEventAt: "2026-12-04T15:00:00Z" }).ready, true);
  assert.deepEqual(trackingDomains(" example.com\nexample.com, landing.example.net\n"), ["example.com", "landing.example.net"]);
});

test("the script uses the saved consent mode, with separate instructions for the site owner", () => {
  const snippet = trackingInstallCode("https://cyprian.example/painel", config);
  assert.match(snippet, /https:\/\/cyprian\.example\/cyprian-tracker\.js/);
  assert.match(snippet, /data-consent-mode="required"/);
  assert.match(trackingInstructions(config, snippet), /Cyprian\.consent\("granted"\)/);
  const implicit = { ...config, consentMode: "implicit" as const };
  assert.doesNotMatch(trackingInstructions(implicit, trackingInstallCode("https://cyprian.example", implicit)), /Cyprian\.consent/);
  assert.equal(trackingInstallCode("javascript:void(0)", config), "");
  assert.equal(trackingInstallCode("https://cyprian.example", { ...config, publicWriteKey: 'invalid"key' }), "");
});
