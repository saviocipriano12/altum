import type { LiveCatalogProduct } from "./shopify-live-catalog";

const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
type Audience = "male" | "female";
type AudienceOption = Audience | "unisex";

// Parse exclusions on the buyer's words before any search normalization strips
// negatives. A comparison may request more than one audience, not their intersection.
export function audienceConstraints(request: string) {
  const value = fold(request);
  const include = new Set<AudienceOption>(), exclude = new Set<AudienceOption>();
  for (const term of value.matchAll(/\b(?:masculin[oa]s?|feminin[oa]s?|unissex|unisex|mens?|womens?|male|female|homens?|homem|mulheres?)\b/g)) {
    const attr = evidence(term[0]);
    const key = attr.male ? "male" : attr.female ? "female" : "unisex";
    const prefix = value.slice(0, term.index).split(/[,;.!?]/).at(-1) || "";
    const suffix = value.slice(term.index! + term[0].length);
    const negative = /\b(?:sem|exceto|menos|nem|dispenso|nao(?: quero| serve| e| pode ser| gosto)?)(?: (?:d?[ao]s?|um[a]?|modelos?|camisas?|versao|opcao|no))*\s*$/.test(prefix)
      || /^\s+nao(?:\s*[,;.!?]|\s*$)/.test(suffix);
    (negative ? exclude : include).add(key);
  }
  if (include.size && !include.has("unisex") && /\b(?:exclusivamente|somente|so|apenas)\s+(?:(?:a|o|modelo|camisa) )*(?:masculin|feminin)/.test(value)) exclude.add("unisex");
  return { include, exclude };
}

export function allowedSearchTerms(phrase: string, request: string) {
  const { include, exclude } = audienceConstraints(request);
  if (!exclude.size && include.size < 2) return phrase;
  return phrase.split(/\s+/).filter(word => {
    const key = catalogAudienceTerm(word) || (evidence(word).unisex ? "unisex" : null);
    return !key || (include.size === 1 && include.has(key) && !exclude.has(key));
  }).join(" ");
}
function evidence(value: string) {
  const text = fold(value);
  return { male: /\b(?:masculin[oa]s?|mens?|male|homens?|homem)\b/.test(text),
    female: /\b(?:feminin[oa]s?|womens?|female|mulheres?)\b/.test(text), unisex: /\b(?:unissex|unisex)\b/.test(text) };
}
export function catalogAudienceTerm(value: string): Audience | null {
  const found = evidence(value);
  return found.male && !found.female ? "male" : found.female && !found.male ? "female" : null;
}
/** Search both real merchant fields. Customer text cannot supply operators;
 * these fixed clauses only discover candidates, which are checked again below. */
export function shopifyAudienceSearchClause(value: string): string | null {
  const audience = catalogAudienceTerm(value);
  if (!audience) return null;
  const roots = audience === "male" ? ["masculin", "men", "male"] : ["feminin", "women", "female"];
  // Shopify matches tags literally. A title prefix does not imply tag prefixes work.
  const tags = audience === "male"
    ? ["masculina","masculino","masculinas","masculinos","masculin","homem","homens","men","male"]
    : ["feminina","feminino","femininas","femininos","feminin","mulher","mulheres","women","female"];
  const titles = [...roots, "unissex", "unisex"].map(root => `title:${root}*`);
  return "(" + [...titles, ...[...tags,"unissex","unisex"].map(tag => `tag:${tag}`)].join(" OR ") + ")";
}

export function withoutAudienceTerms(query: string) {
  return query.split(/\s+/).filter(word => !catalogAudienceTerm(word) && !evidence(word).unisex).join(" ");
}
/** Absence of "feminina" never proves "masculina". A merchant must identify
 * the audience in a title or complete tags. Contradictory labels stay excluded. */
export function matchesCatalogAudience(product: Pick<LiveCatalogProduct, "name" | "tags" | "tagsComplete">, request: string) {
  const { include, exclude } = audienceConstraints(request);
  const child = /\b(?:infantil|infantis|juvenil|kids?|criancas?|junior|bebe|meninos?|meninas?)\b/;
  if (include.size && !child.test(fold(request)) && child.test(fold([product.name,...(product.tags || [])].join(" ")))) return false;
  if (!include.size && !exclude.size) return true;
  const title = evidence(product.name), tags = evidence((product.tags || []).join("\n"));
  const male = title.male || tags.male, female = title.female || tags.female;
  const unisex = title.unisex || product.tagsComplete === true && tags.unisex;
  if (male && female && !unisex) return false;
  if ((male && exclude.has("male")) || (female && exclude.has("female")) || (unisex && exclude.has("unisex"))) return false;
  if (unisex) return true;
  if (male && (title.male || product.tagsComplete === true)) return !include.size || include.has("male");
  if (female && (title.female || product.tagsComplete === true)) return !include.size || include.has("female");
  return false;
}
