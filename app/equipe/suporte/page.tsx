import type { Metadata } from "next";
import Link from "next/link";
import { isSupportReference, SUPPORT_TEAM_PATH } from "@/lib/client-support";
import { TeamSupportCase } from "./team-support-case";
import { TeamSupportQueue } from "./team-support-queue";

export const metadata: Metadata = {
  title: "Equipe de suporte",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function TeamSupportPage({ searchParams }: {
  searchParams: Promise<{ protocolo?: string | string[]; cursor?: string | string[] }>;
}) {
  const { protocolo, cursor } = await searchParams;
  const reference = typeof protocolo === "string" && isSupportReference(protocolo) ? protocolo : null;

  return <main className="min-h-dvh bg-neutral-50 px-4 py-8 text-neutral-950 sm:px-6 sm:py-14">
    <div className="mx-auto grid max-w-2xl gap-5">
      <header className="grid gap-2">
        <p className="text-sm font-semibold">Cyprian</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Equipe de suporte</h1>
      </header>
      {reference ? <>
        <Link className="inline-flex min-h-11 items-center justify-self-start text-sm font-medium underline" href={SUPPORT_TEAM_PATH}>Ver todos os pedidos</Link>
        <TeamSupportCase key={reference} reference={reference} />
      </> : <TeamSupportQueue cursor={typeof cursor === "string" && isSupportReference(cursor) ? cursor : null} />}
    </div>
  </main>;
}
