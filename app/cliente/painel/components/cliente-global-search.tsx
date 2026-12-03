"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { getPipelineStageLabel } from "@/lib/pipeline";

type SearchResponse = {
  modules?: Array<{ id: string; label: string; path: string; description?: string }>;
  leads?: Array<{ id: string; name: string; opportunityTitle?: string; email?: string; phone?: string; stage?: string }>;
  chats?: Array<{ id: string; contactName: string; contactPhone?: string; preview?: string }>;
  budgets?: Array<{ id: string; title: string; leadId?: string; leadName?: string; status?: string }>;
  finance?: Array<{ id: string; description: string; leadId?: string; leadName?: string; status?: string; type?: string }>;
  tasks?: Array<{ id: string; title: string; leadId?: string; leadName?: string; status?: string; dueAt?: string | null }>;
  orders?: Array<{ id: string; orderNumber: string; customerName: string; leadId?: string; status?: string; totalPrice?: number | null; currency?: string }>;
};

const EMPTY_RESULTS: SearchResponse = {
  modules: [],
  leads: [],
  chats: [],
  budgets: [],
  finance: [],
  tasks: [],
  orders: [],
};

export function ClienteGlobalSearch() {
  const router = useRouter();
  const { tenant } = useClienteTenant();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<SearchResponse>({});

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const isTypingContext =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (event.key === "/" && !isTypingContext) {
        event.preventDefault();
        setOpen(true);
        window.requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }

      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    function onOutside(event: MouseEvent) {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(event.target as Node)) setOpen(false);
    }

    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    if (!open || !tenant?.tenantId) return;

    const normalized = query.trim();
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        setLoading(true);
        setError("");
        const res = await authedFetch(
          `/api/tenant/${tenant.tenantId}/search?q=${encodeURIComponent(normalized)}`,
          { signal: controller.signal }
        );
        const payload = (await res.json()) as SearchResponse;
        if (controller.signal.aborted) return;

        if (res.ok) {
          setData({
            modules: payload.modules || [],
            leads: payload.leads || [],
            chats: payload.chats || [],
            budgets: payload.budgets || [],
            finance: payload.finance || [],
            tasks: payload.tasks || [],
            orders: payload.orders || [],
          });
          return;
        }

        setData(EMPTY_RESULTS);
        setError("Não foi possível concluir a busca.");
      } catch {
        if (!controller.signal.aborted) {
          setData(EMPTY_RESULTS);
          setError("Não foi possível concluir a busca.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 200);

    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [open, query, tenant?.tenantId]);

  const hasAnyResult = useMemo(() => {
    return Boolean(
      (data.modules || []).length ||
        (data.leads || []).length ||
        (data.chats || []).length ||
        (data.budgets || []).length ||
        (data.finance || []).length ||
        (data.tasks || []).length ||
        (data.orders || []).length
    );
  }, [data]);

  function navigate(path: string) {
    setOpen(false);
    router.push(path);
  }

  return (
    <div ref={rootRef} className="relative">
      <label className="flex h-8 w-[240px] items-center gap-2 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-[12.5px] text-[var(--cliente-text-muted)] shadow-[var(--cliente-shadow-soft)] focus-within:border-[var(--cliente-primary)] focus-within:w-[300px] 2xl:w-[280px]">
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--cliente-text-soft)]" />
        <input
          ref={inputRef}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar cliente, conversa, proposta..."
          className="w-full bg-transparent text-[12.5px] text-[var(--cliente-text)] outline-none placeholder:text-[var(--cliente-text-soft)]"
        />
        <kbd className="rounded-[4px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--cliente-text-soft)]">
          /
        </kbd>
      </label>

      {open ? (
        <div className="client-scrollbar absolute right-0 top-[calc(100%+6px)] z-50 max-h-[min(72vh,480px)] w-[440px] overflow-y-auto rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2 shadow-[var(--cliente-shadow-hard)]">
          {loading ? (
            <div className="flex items-center justify-center py-6 text-[var(--cliente-text-soft)]">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : error ? (
            <p role="alert" className="px-3 py-4 text-xs text-[var(--cliente-danger)]">
              {error}
            </p>
          ) : hasAnyResult ? (
            <div className="space-y-2.5">
              {(data.modules || []).length ? (
                <SearchSection title="Navegação">
                  {(data.modules || []).map((item) => (
                    <SearchButton
                      key={item.id}
                      title={item.label}
                      subtitle={item.description || item.path}
                      onClick={() => navigate(item.path)}
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.leads || []).length ? (
                <SearchSection title="Clientes e negócios">
                  {(data.leads || []).map((lead) => (
                    <SearchButton
                      key={lead.id}
                      title={lead.opportunityTitle ? `${lead.name} · ${lead.opportunityTitle}` : lead.name}
                      subtitle={`${lead.email || lead.phone || "Sem contato"} · ${getPipelineStageLabel(lead.stage || "captado")}`}
                      onClick={() => navigate(`/cliente/painel/crm?leadId=${encodeURIComponent(lead.id)}`)}
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.chats || []).length ? (
                <SearchSection title="Conversas">
                  {(data.chats || []).map((chat) => (
                    <SearchButton
                      key={chat.id}
                      title={chat.contactName || "Conversa"}
                      subtitle={`${chat.contactPhone || "Sem telefone"} · ${chat.preview || "Sem mensagens recentes"}`}
                      onClick={() => navigate(`/cliente/painel/inbox?chatId=${encodeURIComponent(chat.id)}`)}
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.budgets || []).length ? (
                <SearchSection title="Propostas">
                  {(data.budgets || []).map((budget) => (
                    <SearchButton
                      key={budget.id}
                      title={budget.title}
                      subtitle={`${budget.leadName || "Sem contato"} · ${budget.status || "Rascunho"}`}
                      onClick={() =>
                        navigate(
                          budget.leadId
                            ? `/cliente/painel/comercial?leadId=${encodeURIComponent(budget.leadId)}&budgetStatus=${encodeURIComponent(budget.status || "")}`
                            : "/cliente/painel/comercial"
                        )
                      }
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.finance || []).length ? (
                <SearchSection title="Financeiro">
                  {(data.finance || []).map((item) => (
                    <SearchButton
                      key={item.id}
                      title={item.description}
                      subtitle={`${item.leadName || "Sem contato"} · ${item.type || "Receita"} · ${item.status || "pendente"}`}
                      onClick={() =>
                        navigate(
                          item.leadId
                            ? `/cliente/painel/comercial?leadId=${encodeURIComponent(item.leadId)}&financeStatus=${encodeURIComponent(item.status || "")}&financeType=${encodeURIComponent(item.type || "")}`
                            : "/cliente/painel/comercial"
                        )
                      }
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.tasks || []).length ? (
                <SearchSection title="Retornos">
                  {(data.tasks || []).map((item) => (
                    <SearchButton
                      key={item.id}
                      title={item.title}
                      subtitle={`${item.leadName || "Sem cliente"} · ${item.status === "done" ? "Concluído" : "Pendente"}`}
                      onClick={() =>
                        navigate(
                          item.leadId
                            ? `/cliente/painel/follow-ups?leadId=${encodeURIComponent(item.leadId)}&taskId=${encodeURIComponent(item.id)}`
                            : "/cliente/painel/follow-ups"
                        )
                      }
                    />
                  ))}
                </SearchSection>
              ) : null}

              {(data.orders || []).length ? (
                <SearchSection title="Pedidos">
                  {(data.orders || []).map((item) => (
                    <SearchButton
                      key={item.id}
                      title={`Pedido ${item.orderNumber}`}
                      subtitle={`${item.customerName} · ${item.status || "Recebido"}${
                        typeof item.totalPrice === "number"
                          ? ` · ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: item.currency || "BRL" }).format(item.totalPrice)}`
                          : ""
                      }`}
                      onClick={() =>
                        navigate(
                          item.leadId
                            ? `/cliente/painel/crm?leadId=${encodeURIComponent(item.leadId)}`
                            : "/cliente/painel/produtos-servicos"
                        )
                      }
                    />
                  ))}
                </SearchSection>
              ) : null}
            </div>
          ) : (
            <div className="py-6 text-center">
              <p className="text-xs font-medium text-[var(--cliente-text)]">Nenhum resultado encontrado</p>
              <p className="mt-1 text-[11px] text-[var(--cliente-text-soft)]">
                Busque por cliente, telefone, conversa, proposta ou pedido.
              </p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SearchSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--cliente-text-soft)]">
        {title}
      </p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function SearchButton({
  title,
  subtitle,
  onClick,
}: {
  title: string;
  subtitle: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-[7px] px-2.5 py-2 text-left hover:bg-[var(--cliente-surface-hover)]"
    >
      <p className="truncate text-[12.5px] font-medium text-[var(--cliente-text)]">{title}</p>
      <p className="truncate text-[11px] text-[var(--cliente-text-soft)]">{subtitle}</p>
    </button>
  );
}
