import { AcaoEmailClient } from "./acao-email-client";
import { readClientEmailContinuation } from "@/lib/client-access";

type EmailActionParams = {
  mode?: string | string[];
  oobCode?: string | string[];
  continueUrl?: string | string[];
};

function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

export default async function AcaoEmailPage({ searchParams }: { searchParams: Promise<EmailActionParams> }) {
  const params = await searchParams;
  const context = readClientEmailContinuation(first(params.continueUrl));
  const mode = first(params.mode);
  const oobCode = first(params.oobCode);
  return <AcaoEmailClient key={JSON.stringify([mode, oobCode])} mode={mode} oobCode={oobCode} {...context} />;
}
