export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  query.delete("view");
  query.append("view", "pipeline");
  const location = `/cliente/painel/crm?${query}`;

  return new Response(null, { status: 307, headers: { Location: location } });
}
