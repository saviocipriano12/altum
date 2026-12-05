import { ALTUM_SOCIAL_PROFILES } from "@/lib/public-social";

export type FaqItem = {
  question: string;
  answer: string;
};

type OrganizationSchemaOptions = {
  siteUrl?: string;
  name?: string;
  logoPath?: string;
  socialLinks?: string[];
};

type WebSiteSchemaOptions = {
  siteUrl?: string;
  name?: string;
  description?: string;
};

type SoftwareApplicationSchemaOptions = {
  siteUrl?: string;
  name?: string;
  description?: string;
};

type ArticleSchemaOptions = {
  headline: string;
  description: string;
  url: string;
  datePublished: string;
  dateModified?: string;
  authorName?: string;
  publisherName?: string;
  publisherUrl?: string;
  publisherLogoPath?: string;
  imageUrl?: string;
};

type ItemListSchemaOptions = {
  name: string;
  description: string;
  url: string;
  itemUrls: string[];
};

const DEFAULT_SITE_URL = "https://cyprian.company";

const normalizeSiteUrl = (value: string): string =>
  value.trim().replace(/\/+$/, "");

export const getSiteUrl = (): string =>
  normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_SITE_URL);

export const toAbsoluteUrl = (siteUrl: string, pathOrUrl: string): string => {
  if (!pathOrUrl) return siteUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${siteUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
};

export const getSocialLinksFromEnv = (): string[] => {
  const siteUrl = getSiteUrl();
  const maybeLinks = [
    ...ALTUM_SOCIAL_PROFILES.map((profile) => profile.href),
    process.env.NEXT_PUBLIC_LINKEDIN_URL,
    process.env.NEXT_PUBLIC_INSTAGRAM_URL,
    process.env.NEXT_PUBLIC_YOUTUBE_URL,
    process.env.NEXT_PUBLIC_FACEBOOK_URL,
    process.env.NEXT_PUBLIC_X_URL,
  ];

  return [
    ...new Set(
      maybeLinks.filter((item): item is string =>
        Boolean(item && /^https?:\/\//i.test(item) && item !== siteUrl),
      ),
    ),
  ];
};

export const buildOrganizationSchema = (
  options: OrganizationSchemaOptions = {},
) => {
  const siteUrl = normalizeSiteUrl(options.siteUrl ?? getSiteUrl());
  const socialLinks = options.socialLinks ?? [];
  const logoPath = options.logoPath?.trim();

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${siteUrl}/#organization`,
    name: options.name ?? "CYPRIAN",
    alternateName: "Cyprian — operação comercial com IA",
    url: siteUrl,
  };

  if (logoPath) {
    schema.logo = toAbsoluteUrl(siteUrl, logoPath);
  }

  if (socialLinks.length > 0) {
    schema.sameAs = socialLinks;
  }

  return schema;
};

export const buildWebSiteSchema = (options: WebSiteSchemaOptions = {}) => {
  const siteUrl = normalizeSiteUrl(options.siteUrl ?? getSiteUrl());
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${siteUrl}/#website`,
    url: siteUrl,
    name: options.name ?? "CYPRIAN",
    description:
      options.description ??
      "Plataforma de vendas e relacionamento com IA para centralizar atendimento, CRM, pipeline e automacoes.",
    publisher: {
      "@id": `${siteUrl}/#organization`,
    },
    inLanguage: "pt-BR",
  };
};

export const buildSoftwareApplicationSchema = (
  options: SoftwareApplicationSchemaOptions = {},
) => {
  const siteUrl = normalizeSiteUrl(options.siteUrl ?? getSiteUrl());
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${siteUrl}/#software`,
    name: options.name ?? "CYPRIAN",
    url: siteUrl,
    description:
      options.description ??
      "Plataforma de vendas e relacionamento com CRM, inbox, pipeline, automacoes, follow-up e inteligencia artificial.",
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "CRM e atendimento com inteligência artificial",
    featureList: [
      "Atendimento por canais conectados",
      "Clientes e oportunidades",
      "Funil de vendas",
      "Agenda e follow-up",
      "Assistente de inteligência artificial",
    ],
    image: `${siteUrl}/images/cyprian-social-card.png`,
    operatingSystem: "Web",
    inLanguage: "pt-BR",
    publisher: {
      "@id": `${siteUrl}/#organization`,
    },
  };
};

export const buildArticleSchema = (options: ArticleSchemaOptions) => {
  const publisherUrl = options.publisherUrl ?? getSiteUrl();
  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: options.headline,
    description: options.description,
    datePublished: options.datePublished,
    dateModified: options.dateModified ?? options.datePublished,
    mainEntityOfPage: options.url,
    author: {
      "@type": /^(?:(?:time|equipe)\s+)?(?:altum|cyprian)$/i.test(
        options.authorName ?? "Time CYPRIAN",
      )
        ? "Organization"
        : "Person",
      name: options.authorName ?? "Time CYPRIAN",
      ...(/^(?:(?:time|equipe)\s+)?(?:altum|cyprian)$/i.test(options.authorName ?? "Time CYPRIAN")
        ? { url: `${publisherUrl}/sobre` }
        : {}),
    },
    publisher: {
      "@type": "Organization",
      "@id": `${publisherUrl}/#organization`,
      name: options.publisherName ?? "CYPRIAN",
      url: publisherUrl,
    },
  };

  if (options.imageUrl)
    schema.image = toAbsoluteUrl(publisherUrl, options.imageUrl);
  schema.inLanguage = "pt-BR";

  if (options.publisherLogoPath) {
    const publisher = schema.publisher as Record<string, unknown>;
    publisher.logo = {
      "@type": "ImageObject",
      url: toAbsoluteUrl(publisherUrl, options.publisherLogoPath),
    };
  }

  return schema;
};

export const buildItemListSchema = (options: ItemListSchemaOptions) => ({
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: options.name,
  description: options.description,
  url: options.url,
  itemListOrder: "https://schema.org/ItemListOrderDescending",
  numberOfItems: options.itemUrls.length,
  itemListElement: options.itemUrls.map((itemUrl, index) => ({
    "@type": "ListItem",
    position: index + 1,
    url: itemUrl,
  })),
});

export const buildFaqSchema = (items: FaqItem[]) => ({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: items.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: item.answer,
    },
  })),
});

export const toJsonLdScript = (schema: unknown): { __html: string } => ({
  __html: JSON.stringify(schema).replace(/</g, "\\u003c"),
});

export const buildBreadcrumbSchema = (
  items: readonly { name: string; href: string }[],
) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: toAbsoluteUrl(getSiteUrl(), item.href),
  })),
});
