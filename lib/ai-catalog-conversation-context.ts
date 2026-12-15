type CatalogContext = {
  id: string; type: string; productName?: string | null; serviceKey?: string | null;
  availability?: string; availabilityConfigured?: boolean; useInAi?: boolean; inventoryQuantity?: number | null; backorderConfirmed?: boolean;
};
const comparable = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9?\s]/g, " ").replace(/\s+/g, " ").trim();

/** A ranked retrieval containing one hit is not proof of a one-offer catalog.
 * The caller must supply the complete tenant snapshot, before ranking. */
export function singleCatalogOfferId(docs: readonly CatalogContext[], complete: boolean) {
  const catalog = docs.filter(doc => doc.type === "catalog");
  if (!complete || catalog.length !== 1) return null;
  const offer = catalog[0];
  return offer.useInAi !== false && offer.availabilityConfigured === true && offer.availability === "active" &&
    (offer.inventoryQuantity !== 0 || offer.backorderConfirmed === true) && !!(offer.productName?.trim() || offer.serviceKey?.trim()) ? offer.id : null;
}

/** A declared budget can also name the chosen offer. Keep that catalog context
 * without turning every budget acknowledgement into a product pitch. */
export function referencesExplicitCatalogOffer(inbound: string, docs: readonly CatalogContext[]) {
  const text = ` ${comparable(inbound).replace(/\?/g, " ")} `;
  return docs.some(doc => doc.type === "catalog" && [doc.productName, doc.serviceKey].some(value => {
    const name = value ? comparable(value) : "";
    return name.length >= 4 && text.includes(` ${name} `);
  }));
}

/** Only generic price questions may inherit a verified single-offer scope.
 * An unknown named product still needs clarification or a product lookup. */
export function isGenericCatalogPriceRequest(inbound: string) {
  const head = comparable(inbound).split(/\s+e\s+(?=o que\b|quais\b|como\b)/)[0].replace(/\?$/, "").trim();
  return /^(?:qual (?:e )?(?:o |a )?(?:preco|valor|custo|mensalidade)|quanto (?:custa|fica))(?: (?:do|da|de um|de uma) (?:plano|produto|servico|pacote|assinatura))?(?: (?:para|pra) (?:(?:os|as|a|o|meus|minhas|nossos|nossas) )?(?:(?:\d{1,3}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez) )?(?:vendedores|atendentes|usuarios|pessoas|equipe|time))?(?: por mes)?$/.test(head);
}
