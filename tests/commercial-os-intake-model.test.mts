import assert from "node:assert/strict";
import { test } from "node:test";
import { selectIntakeMemory } from "../lib/server/commercial-os/intake-memory.ts";

test("intake model returns only exact cited answers for plan fields", async () => {
  const previousKey = process.env.OPENAI_API_KEY, previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-key";
  let request: Record<string, unknown> | null = null;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ output_text: JSON.stringify({ candidates: [
      { fieldId: "size", quote: "G" },
    ] }) }), { status: 200 });
  };
  try {
    const fields = [{ fieldId: "size", label: "Tamanho", question: "Qual tamanho você usa?" }];
    const result = await selectIntakeMemory({ text: "Uso tamanho G", fields });
    assert.deepEqual(result.candidates, [{ fieldId: "size", quote: "G" }]);
    assert.equal(request?.store, false);
    assert.equal((request?.text as { format: { strict: boolean } }).format.strict, true);
    await assert.rejects(() => selectIntakeMemory({ text: "Camisa do Galo", fields }),
      /invalid_memory_extraction/);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});
