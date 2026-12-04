import { EsqueciSenhaForm } from "./esqueci-senha-form";
import { clientAccessContext } from "@/lib/client-access";

export default async function EsqueciSenhaPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string | string[]; next?: string; tenantId?: string }>;
}) {
  const params = await searchParams;
  const initialEmail = Array.isArray(params.email) ? params.email[0] : params.email;
  return <EsqueciSenhaForm initialEmail={String(initialEmail || "")} {...clientAccessContext(
    typeof params.next === "string" ? params.next : null, typeof params.tenantId === "string" ? params.tenantId : null,
  )} />;
}
