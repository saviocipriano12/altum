import { RedefinirSenhaForm } from "./redefinir-senha-form";
import { clientAccessContext } from "@/lib/client-access";

type EmailActionParams = {
  oobCode?: string | string[];
  next?: string;
  tenantId?: string;
};

export default async function RedefinirSenhaPage({ searchParams }: { searchParams: Promise<EmailActionParams> }) {
  const params = await searchParams;
  const oobCode = Array.isArray(params.oobCode) ? params.oobCode[0] : params.oobCode;
  return <RedefinirSenhaForm key={oobCode} oobCode={String(oobCode || "")} {...clientAccessContext(
    typeof params.next === "string" ? params.next : null, typeof params.tenantId === "string" ? params.tenantId : null,
  )} />;
}
