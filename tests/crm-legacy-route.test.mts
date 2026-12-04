import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "../app/cliente/painel/pipeline/route.ts";

const oldPipeline = "http://localhost/cliente/painel/pipeline";

test("the old pipeline URL opens the canonical CRM", () => {
  const response = GET(new Request(oldPipeline));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "/cliente/painel/crm?view=pipeline");
});

test("old pipeline links retain the company, selected lead and repeated filters", () => {
  const response = GET(new Request(`${oldPipeline}?tenantId=demo&leadId=lead%20A&view=list&tag=a&tag=b`));
  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    "/cliente/painel/crm?tenantId=demo&leadId=lead+A&tag=a&tag=b&view=pipeline",
  );
});
