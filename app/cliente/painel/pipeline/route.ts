export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  query.delete("view");
  const location = query.size ? `/cliente/painel/crm?${query}` : "/cliente/painel/crm";

  return new Response(null, { status: 307, headers: { Location: location } });
}
