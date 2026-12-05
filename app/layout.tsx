import "./globals.css";
import "./brand.css";
import type { Metadata, Viewport } from "next";
import { Manrope } from "next/font/google";
import { Suspense } from "react";
import { PublicRenderingBoundary } from "@/components/public/public-rendering-boundary";
import {
  buildOrganizationSchema,
  buildSoftwareApplicationSchema,
  buildWebSiteSchema,
  getSiteUrl,
  getSocialLinksFromEnv,
  toJsonLdScript,
} from "@/lib/schema";
import { TrackingScripts } from "@/components/analytics/TrackingScripts";

const PUBLIC_SITE_URL = "https://cyprian.company";

const manrope = Manrope({
  subsets: ["latin"],
  variable: "--font-altum",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL((process.env.NEXT_PUBLIC_SITE_URL || PUBLIC_SITE_URL).trim()),
  applicationName: "CYPRIAN",
  alternates: {
    canonical: "/",
  },
  title: {
    default: "CYPRIAN | Plataforma de Vendas e Relacionamento com IA",
    template: "%s | CYPRIAN",
  },
  description:
    "Centralize atendimento, CRM, pipeline, automacoes, follow-up e inteligencia artificial em uma unica operacao comercial.",
  keywords: [
    "plataforma de vendas com IA",
    "CRM com IA",
    "CRM para WhatsApp",
    "automacao comercial",
    "atendimento com IA",
    "pipeline de vendas",
  ],
  openGraph: {
    title: "CYPRIAN | Plataforma de Vendas e Relacionamento com IA",
    description:
      "Atendimento, CRM, pipeline, automacoes, follow-up e IA trabalhando juntos para transformar conversas em vendas.",
    url: "/",
    siteName: "CYPRIAN",
    images: [{ url: "/images/cyprian-social-card.png", width: 1200, height: 630, alt: "Cyprian" }],
    locale: "pt_BR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "CYPRIAN | Plataforma de Vendas e Relacionamento com IA",
    description:
      "Atendimento, CRM, pipeline, automacoes, follow-up e IA em uma unica operacao comercial.",
    images: ["/images/cyprian-social-card.png"],
  },
  icons: {
    icon: "/favicon.ico",
  },
  manifest: "/site.webmanifest",
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || undefined,
  },
};

export const viewport: Viewport = {
  themeColor: "#04131f",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const siteUrl = getSiteUrl();
  const organizationSchema = buildOrganizationSchema({
    siteUrl,
    name: "CYPRIAN",
    logoPath: process.env.NEXT_PUBLIC_SITE_LOGO_PATH ?? "/logo-a.png",
    socialLinks: getSocialLinksFromEnv(),
  });
  const websiteSchema = buildWebSiteSchema({
    siteUrl,
    name: "CYPRIAN",
    description:
      "Plataforma de vendas e relacionamento com IA para centralizar atendimento, CRM, pipeline e automacoes.",
  });
  const softwareSchema = buildSoftwareApplicationSchema({
    siteUrl,
    name: "CYPRIAN",
    description:
      "Plataforma de vendas e relacionamento com CRM, inbox, pipeline, automacoes, follow-up e inteligencia artificial.",
  });

  return (
    <html lang="pt-BR" className={`${manrope.variable} scroll-smooth`} data-scroll-behavior="smooth">
      <body className="bg-[#07111f] font-sans text-white antialiased selection:bg-blue-600 selection:text-white">
        <script type="application/ld+json" dangerouslySetInnerHTML={toJsonLdScript(organizationSchema)} />
        <script type="application/ld+json" dangerouslySetInnerHTML={toJsonLdScript(websiteSchema)} />
        <script type="application/ld+json" dangerouslySetInnerHTML={toJsonLdScript(softwareSchema)} />
        <Suspense fallback={null}>
          <TrackingScripts />
        </Suspense>
        <PublicRenderingBoundary>{children}</PublicRenderingBoundary>
      </body>
    </html>
  );
}
