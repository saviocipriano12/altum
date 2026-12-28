/** Small independent interpreter for the read-only search grammar used by the
 * handler fixture. Unlike the old mock, OR clauses are not flattened into AND. */
export function fixtureShopifySearch(query: string, product: { title: string; status: string; tags?: string[] }) {
  const tokens = query.match(/\(|\)|\bAND\b|\bOR\b|(?:title|tag|status):(?:"[^"]*"|[\p{L}\p{N}/-]+\*?)/gu) || [];
  if (tokens.join("").replace(/\s/g, "") !== query.replace(/\s/g, "")) throw Error("Unsupported synthetic Shopify search grammar");
  const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  let cursor = 0;
  const atom = (): boolean => {
    const token = tokens[cursor++];
    if (token === "(") { const result = or(); if (tokens[cursor++] !== ")") throw Error("Unbalanced fixture query"); return result; }
    const match = /^(title|tag|status):(.+)$/.exec(token || ""); if (!match) throw Error("Invalid fixture query");
    const raw = match[2].replace(/^"|"$/g, ""), prefix = raw.endsWith("*"), term = fold(prefix ? raw.slice(0, -1) : raw);
    const values = match[1] === "title" ? fold(product.title).match(/[\p{L}\p{N}/-]+/gu) || [] : match[1] === "tag" ? (product.tags || []).map(fold) : [fold(product.status)];
    if (match[1] === "tag" && prefix) return false;
    return values.some(value => prefix ? value.startsWith(term) : value === term);
  };
  const and = (): boolean => { let result = atom(); while (tokens[cursor] === "AND") { cursor++; const right = atom(); result = result && right; } return result; };
  const or = (): boolean => { let result = and(); while (tokens[cursor] === "OR") { cursor++; const right = and(); result = result || right; } return result; };
  const result = or(); if (cursor !== tokens.length) throw Error("Incomplete fixture query"); return result;
}
