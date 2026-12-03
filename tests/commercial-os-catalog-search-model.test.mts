import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretCatalogSearch } from "../lib/server/commercial-os/catalog-search-model.ts";

test("catalog interpretation returns only a search phrase, never a product claim", async () => {
  const previousKey = process.env.OPENAI_API_KEY, previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "fake-test-key";
  let body: Record<string, unknown> | null = null;
  let suggested = "Atlético Mineiro";
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ output_text: JSON.stringify({ searchQuery: suggested }) }), { status: 200 });
  };
  try {
    const query = await interpretCatalogSearch({ customerText: "Tem camisa do Galo?",
      specialistRequest: "Procure a camisa de time que a pessoa pediu" });
    assert.equal(query, "Atlético Mineiro");
    assert.equal(body?.store, false);
    assert.equal((body?.text as { format: { strict: boolean } }).format.strict, true);
    const request = body?.input as Array<{ content: Array<{ text: string }> }>;
    assert.equal(JSON.parse(request[0].content[0].text).customerText, "Tem camisa do Galo?");
    const inputs = { customerText: "Quero a titular do Galo tamanho G", specialistRequest: "Pesquisar a camisa" };
    suggested = "Camisa Atlético Mineiro titular 26/27 tamanho G";
    assert.equal(await interpretCatalogSearch(inputs), "Camisa Atlético Mineiro titular 26/27");
    suggested = "Camisa Atlético Mineiro tam. 3GG";
    assert.equal(await interpretCatalogSearch(inputs), "Camisa Atlético Mineiro");
    suggested = "tamanho: G";
    assert.equal(await interpretCatalogSearch(inputs), "");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("catalog interpretation rejects search syntax supplied by a model", async () => {
  const previousKey = process.env.OPENAI_API_KEY, previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "fake-test-key";
  globalThis.fetch = async () => new Response(JSON.stringify({ output_text: JSON.stringify({ searchQuery: "title:*" }) }), { status: 200 });
  try {
    await assert.rejects(() => interpretCatalogSearch({ customerText: "camisa", specialistRequest: "camisa" }),
      /invalid_catalog_interpretation/);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});
