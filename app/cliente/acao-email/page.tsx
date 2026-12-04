import { AcaoEmailClient } from "./acao-email-client";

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
  let tenantId = "";
  try {
    const url = new URL(first(params.continueUrl));
    if (url.pathname === "/cliente/painel/conta") tenantId = url.searchParams.get("tenantId")?.slice(0, 160) || "";
  } catch { /* Existing action links may omit a destination. */ }
  return <AcaoEmailClient mode={first(params.mode)} oobCode={first(params.oobCode)} tenantId={tenantId} />;
}
