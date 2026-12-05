"use client";

import { lazy, Suspense, type ReactNode } from "react";
import { usePathname } from "next/navigation";
const AuthProvider = lazy(() =>
  import("@/context/AuthContext").then((module) => ({
    default: module.AuthProvider,
  })),
);

// Marketing pages must render on the server without waiting for Firebase.
const publicRoots = new Set([
  "agencia",
  "automacao-com-ia",
  "automacao-instagram",
  "automacoes",
  "blog",
  "cases",
  "chatbot-para-empresas",
  "chatbot-whatsapp",
  "cidades",
  "contato",
  "crm",
  "crm-para-whatsapp",
  "diagnostico",
  "estrutura-digital",
  "exclusao-de-dados",
  "follow-up",
  "ia-no-whatsapp",
  "ia-para-vendas",
  "implantacao",
  "inbox",
  "integracoes",
  "pipeline",
  "plataforma",
  "politica-de-privacidade",
  "portfolio",
  "precos",
  "preview",
  "privacidade",
  "qualificacao-de-leads-com-ia",
  "segmentos",
  "sobre",
  "solucoes",
  "termos",
]);

export function PublicRenderingBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const root = pathname.split("/")[1];
  // The client portal checks access through its own workspace guard.
  if (root === "cliente" || pathname === "/" || publicRoots.has(root)) return children;

  return (
    <Suspense fallback={null}>
      <AuthProvider>{children}</AuthProvider>
    </Suspense>
  );
}
