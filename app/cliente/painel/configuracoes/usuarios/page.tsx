import { redirect } from "next/navigation";

export default async function ClienteUsuariosPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string | string[] }>;
}) {
  const { tenantId } = await searchParams;
  const company = Array.isArray(tenantId) ? tenantId[0] : tenantId;
  const query = company ? "?" + new URLSearchParams({ tenantId: company }).toString() : "";
  redirect("/cliente/painel/configuracoes/times" + query + "#pessoas");
}
