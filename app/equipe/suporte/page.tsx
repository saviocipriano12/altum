import type { Metadata } from "next";
import { isSupportReference } from "@/lib/client-support";
import { TeamSupportCase } from "./team-support-case";

export const metadata: Metadata = {
  title: "Equipe de suporte",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function TeamSupportPage({ searchParams }: {
  searchParams: Promise<{ protocolo?: string | string[] }>;
}) {
  const { protocolo } = await searchParams;
  const reference = typeof protocolo === "string" && isSupportReference(protocolo) ? protocolo : null;

  return <main className="min-h-dvh bg-neutral-50 px-4 py-8 text-neutral-950 sm:px-6 sm:py-14">
    <div className="mx-auto grid max-w-2xl gap-5">
      <header className="grid gap-2">
        <p className="text-sm font-semibold">Cyprian</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Equipe de suporte</h1>
      </header>
      {reference ? <TeamSupportCase key={reference} reference={reference} /> :
        <p className="text-neutral-600">Abra o link que acompanha o pedido recebido por e-mail.</p>}
    </div>
  </main>;
}
