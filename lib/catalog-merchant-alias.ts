import type { LiveCatalogProduct } from "./shopify-live-catalog";
import { catalogSearchPhrase } from "./shopify-conversation-catalog";

const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const words = (value: string): string[] => fold(value).match(/[a-z0-9]+(?:[-/][a-z0-9]+)*/g) || [];
const qualifier = /^(camisa|camiseta|produto|modelo|manga|longa|curta|titular|reserva|torcedor|jogador|masculin[oa]|feminin[oa]|infantil|\d{2,4}(?:[-/]\d{2,4})?)$/;

/** Only literal spans of the customer's message can ask the store for a tag.
 * Model proposals, campaign hints and old context cannot register an alias. */
export function merchantAliasSearch(inboundText: string) {
  const phrase = catalogSearchPhrase(inboundText), terms = words(phrase);
  const anchors = new Set(terms.filter(term => !qualifier.test(term)));
  const raw = inboundText.normalize("NFC").match(/[\p{L}\p{N}]+(?:[-/][\p{L}\p{N}]+)*/gu)?.slice(0, 80) || [];
  const aliases: string[] = [], seen = new Set<string>();
  for (let first = 0; first < raw.length; first++) {
    if (!anchors.has(fold(raw[first]))) continue;
    for (let last = first; last < Math.min(raw.length, first + 8); last++) {
      if (!anchors.has(fold(raw[last]))) continue;
      const alias = raw.slice(first, last + 1).join(" ");
      if (alias.length > 180 || seen.has(fold(alias))) continue;
      seen.add(fold(alias)); aliases.push(alias);
    }
  }
  return { aliases: aliases.slice(0, 36), titleTerms: terms.filter(term => qualifier.test(term)),
    complete: aliases.length <= 36 && [...anchors].every(term => raw.some(word => fold(word) === term)) };
}

/** A merchant tag must occur verbatim (case/accent folded, whole tokens) in the
 * message. Every remaining requested attribute must be supported by the title. */
export function matchingMerchantTag(product: LiveCatalogProduct, inboundText: string): string | null {
  if (product.tagsComplete !== true || !product.tags || !/^gid:\/\/shopify\/Product\/[^\s/?#]+$/.test(product.id)) return null;
  const source = words(inboundText), requested = words(catalogSearchPhrase(inboundText)), title = words(product.name);
  for (const tag of product.tags) {
    const tagWords = words(tag), meaningful = words(catalogSearchPhrase(tag));
    if (!tagWords.length || !meaningful.some(term => !qualifier.test(term))) continue;
    const occurs = source.some((_, index) => tagWords.every((word, offset) => source[index + offset] === word));
    if (!occurs) continue;
    const remaining = [...requested];
    for (const term of meaningful) { const index = remaining.indexOf(term); if (index >= 0) remaining.splice(index, 1); }
    const supported = remaining.every(term => /^(masculin[oa]|feminin[oa])$/.test(term)
      ? title.some(word => word.startsWith(term.slice(0, -1))) : title.includes(term));
    if (supported) return tag;
  }
  return null;
}
