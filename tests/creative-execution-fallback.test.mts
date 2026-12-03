import test from "node:test";
import assert from "node:assert/strict";
import { executeCreativeJobWithFallback } from "../lib/server/agent-os/creative-executor.ts";

test("executor tenta a próxima conexão compatível quando a primeira recusa o job", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("first.example")) return new Response(JSON.stringify({ error: "quota exhausted" }), { status: 429, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ status: "completed", jobId: "second-job", assetUrl: "https://provider.example/result.png" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await executeCreativeJobWithFallback({
      job: { id: "job-1", capability: "GENERATE_IMAGE", format: "image", prompt: "Uma campanha", tenantId: "tenant-1", projectId: "project-1", outputId: "output-1" },
      candidates: [
        { id: "first", connection: { providerId: "custom-openai-compatible", baseUrl: "https://first.example/render", credential: "test-key" } },
        { id: "second", connection: { providerId: "custom-openai-compatible", baseUrl: "https://second.example/render", credential: "test-key" } },
      ],
    });
    assert.equal(result.connectionId, "second");
    assert.equal(result.providerJobId, "second-job");
    assert.equal(result.attempts.length, 2);
    assert.equal(result.attempts[0].status, "failed");
    assert.equal(result.attempts[1].status, "completed");
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("adaptador LTX Cloud usa o endpoint oficial assíncrono em vez de um bridge genérico", async () => {
  const originalFetch = globalThis.fetch;
  let request = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    request = `${String(input)} ${String(init?.headers instanceof Headers ? init.headers.get("authorization") : (init?.headers as Record<string, string>)?.Authorization || "")}`;
    return new Response(JSON.stringify({ id: "ltx-job-1" }), { status: 202, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await executeCreativeJobWithFallback({
      job: { id: "job-ltx", capability: "GENERATE_VIDEO", format: "video", prompt: "Um produto em movimento", tenantId: "tenant-1", projectId: "project-1", outputId: "output-1" },
      candidates: [{ id: "ltx", connection: { providerId: "ltx-cloud", baseUrl: "https://api.ltx.video", credential: "test-key" } }],
    });
    assert.match(request, /https:\/\/api\.ltx\.io\/v2\/text-to-video/);
    assert.match(request, /Bearer test-key/);
    assert.equal(result.status, "submitted");
    assert.equal(result.providerStatusUrl, "https://api.ltx.io/v2/text-to-video/ltx-job-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const ambiguous of ["timeout", "server error", "rejection with receipt"] as const) {
  test(`executor não envia a outro provedor após ${ambiguous}`, async () => {
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = async input => {
      calls.push(String(input));
      if (ambiguous === "timeout") throw new DOMException("lost acknowledgment", "TimeoutError");
      if (ambiguous === "server error") return Response.json({ error: "upstream unavailable" }, { status: 503 });
      return Response.json({ error: "inconsistent response", jobId: "first-provider-receipt" }, { status: 429 });
    };
    try {
      await assert.rejects(executeCreativeJobWithFallback({
        job: { id: "job-uncertain", capability: "GENERATE_IMAGE", format: "image", prompt: "Fictitious render", tenantId: "fixture", projectId: "p", outputId: "o" },
        candidates: [
          { id: "first", connection: { providerId: "custom-openai-compatible", baseUrl: "https://first.example/render", credential: "test-key" } },
          { id: "fallback", connection: { providerId: "custom-openai-compatible", baseUrl: "https://fallback.example/render", credential: "test-key" } },
        ],
      }), { code: "creative_submission_requires_reconciliation" });
      assert.deepEqual(calls, ["https://first.example/render"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
