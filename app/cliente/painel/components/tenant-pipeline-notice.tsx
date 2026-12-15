"use client";

export function TenantPipelineNotice({ loading, error, onReload }: { loading: boolean; error: boolean; onReload: () => Promise<void> }) {
  if (!loading && !error) return null;
  return <div className="my-2 text-sm text-[var(--cliente-card-text-muted)]">
    <p role="status">{loading ? "Consultando o funil da empresa…" : "Não foi possível atualizar o funil da empresa."}</p>
    {error && <button type="button" className="min-h-11 font-semibold underline underline-offset-4" onClick={() => void onReload()}>Atualizar etapas</button>}
  </div>;
}
