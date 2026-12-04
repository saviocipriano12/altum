"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

import { authedFetch } from "@/app/lib/authed-fetch";
import { useAuth } from "@/context/AuthContext";
import {
  Plus,
  Search,
  Loader2,
  ArrowRight,
  FileText,
  UserCircle2,
  Target,
  DollarSign,
  Calendar,
} from "lucide-react";
import type { TimestampLike } from "@/app/types/domain";

type OrcamentoStatus = "Rascunho" | "Enviado" | "Aprovado" | "Perdido";
type OrcamentoTipo = "Projeto unico" | "Recorrente";

interface ClienteOption {
  id: string;
  name: string;
}

interface ProjetoOption {
  id: string;
  titulo: string;
  clientName: string;
}

interface Orcamento {
  id: string;
  titulo: string;
  clientId: string;
  clientName: string;
  projectId?: string | null;
  projectTitle?: string | null;
  tipo: OrcamentoTipo;
  status: OrcamentoStatus;
  valorTotal?: number;
  validade?: string;
  resumo?: string;
  createdAt?: TimestampLike | number | string | null;
}

const STATUS_OPTIONS: OrcamentoStatus[] = [
  "Rascunho",
  "Enviado",
  "Aprovado",
  "Perdido",
];

const TIPO_OPTIONS: OrcamentoTipo[] = ["Projeto unico", "Recorrente"];

export default function OrcamentosPage() {
  const { user } = useAuth();
  const [orcamentos, setOrcamentos] = useState<Orcamento[]>([]);
  const [clientes, setClientes] = useState<ClienteOption[]>([]);
  const [projetos, setProjetos] = useState<ProjetoOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const [form, setForm] = useState({
    clientId: "",
    projectId: "",
    titulo: "",
    tipo: "Projeto unico" as OrcamentoTipo,
    status: "Rascunho" as OrcamentoStatus,
    valorTotal: "",
    validade: "",
    resumo: "",
  });

  // A listagem usa a camada autenticada do servidor, sem listeners bloqueados no browser.
  useEffect(() => {
    if (!user) {
      setClientes([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    void Promise.all([
      authedFetch("/api/clientes"),
      authedFetch("/api/admin/dashboard?include=projetos,orcamentos"),
    ])
      .then(async ([clientsResponse, dashboardResponse]) => {
        const clientsPayload = (await clientsResponse.json()) as { clientes?: ClienteOption[] };
        const dashboardPayload = (await dashboardResponse.json()) as { projetos?: ProjetoOption[]; orcamentos?: Orcamento[] };
        if (!clientsResponse.ok || !dashboardResponse.ok) throw new Error("Falha ao carregar orçamentos.");
        if (cancelled) return;
        setClientes(Array.isArray(clientsPayload.clientes) ? clientsPayload.clientes : []);
        setProjetos(Array.isArray(dashboardPayload.projetos) ? dashboardPayload.projetos : []);
        setOrcamentos(Array.isArray(dashboardPayload.orcamentos) ? dashboardPayload.orcamentos : []);
      })
      .catch((error) => {
        console.error("Erro ao carregar orçamentos:", error);
        if (!cancelled) {
          setClientes([]);
          setProjetos([]);
          setOrcamentos([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user, refreshKey]);

  const filteredOrcamentos = useMemo(() => {
    if (!search.trim()) return orcamentos;
    const term = search.toLowerCase();
    return orcamentos.filter((o) => {
      return (
        o.titulo.toLowerCase().includes(term) ||
        o.clientName.toLowerCase().includes(term) ||
        (o.projectTitle || "").toLowerCase().includes(term)
      );
    });
  }, [orcamentos, search]);

  const enviados = orcamentos.filter((o) => o.status === "Enviado").length;
  const aprovados = orcamentos.filter((o) => o.status === "Aprovado").length;

  async function handleCreateOrcamento(e: React.FormEvent) {
    e.preventDefault();
    if (!form.titulo.trim()) return;
    if (!form.clientId) return;

    try {
      setCreating(true);

      const clienteSelecionado = clientes.find(
        (c) => c.id === form.clientId
      );

      const projetoSelecionado = form.projectId
        ? projetos.find((p) => p.id === form.projectId)
        : undefined;

      const valor = form.valorTotal.trim()
        ? Number(form.valorTotal.replace(",", "."))
        : undefined;

      const res = await authedFetch("/api/orcamentos/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          titulo: form.titulo.trim(),
          clientId: form.clientId,
          clientName: clienteSelecionado?.name || "Cliente",
          projectId: form.projectId || null,
          projectTitle: projetoSelecionado ? projetoSelecionado.titulo : null,
          tipo: form.tipo,
          status: form.status,
          valorTotal: valor,
          validade: form.validade.trim() || null,
          resumo: form.resumo.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Falha ao criar orcamento.");

      setRefreshKey((value) => value + 1);

      setForm({
        clientId: "",
        projectId: "",
        titulo: "",
        tipo: "Projeto unico",
        status: "Rascunho",
        valorTotal: "",
        validade: "",
        resumo: "",
      });
    } catch (err) {
      console.error("Erro ao criar orcamento:", err);
      alert("Nao foi possivel criar o orcamento.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-wide">Orcamentos</h1>
          <p className="text-sm text-slate-500">
            Central de propostas enviadas pela CYPRIAN: clientes, projetos, valores e status.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 text-xs text-slate-500">
          <span className="px-3 py-1 rounded-full border border-blue-500/50 bg-blue-500/10">
            {enviados} enviados
          </span>
          <span className="px-3 py-1 rounded-full border border-emerald-500/50 bg-emerald-500/10">
            {aprovados} aprovados
          </span>
          <span className="px-3 py-1 rounded-full border border-slate-200 bg-slate-50">
            {orcamentos.length} no total
          </span>
        </div>
      </div>

      {/* Filtro + criacao rapida */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Busca */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Buscar orcamento
          </p>
          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900">
            <Search size={16} className="text-slate-400" />
            <input
              placeholder="Titulo, cliente ou projeto"
              className="w-full bg-transparent text-xs outline-none placeholder:text-slate-400"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Novo orcamento rapido */}
        <form
          onSubmit={handleCreateOrcamento}
          className="rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Novo orcamento rapido
            </p>
            <span className="text-[11px] text-slate-400">
              Cadastro rapido para montar e enviar a proposta completa
            </span>
          </div>

          <div className="grid gap-2 md:grid-cols-2">
            {/* Cliente */}
            <select
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200"
              value={form.clientId}
              onChange={(e) =>
                setForm((f) => ({ ...f, clientId: e.target.value }))
              }
            >
              <option value="">Selecione um cliente *</option>
              {clientes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            {/* Projeto opcional */}
            <select
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200"
              value={form.projectId}
              onChange={(e) =>
                setForm((f) => ({ ...f, projectId: e.target.value }))
              }
            >
              <option value="">Vincular a um projeto (opcional)</option>
              {projetos.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.titulo} - {p.clientName}
                </option>
              ))}
            </select>

            {/* Titulo */}
            <input
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200 placeholder:text-slate-400"
              placeholder="Titulo do orcamento *"
              value={form.titulo}
              onChange={(e) =>
                setForm((f) => ({ ...f, titulo: e.target.value }))
              }
            />

            {/* Valor total */}
            <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 border border-slate-200">
              <DollarSign size={14} className="text-slate-400" />
              <input
                className="w-full bg-transparent text-xs outline-none placeholder:text-slate-400"
                placeholder="Valor total (opcional)"
                value={form.valorTotal}
                onChange={(e) =>
                  setForm((f) => ({ ...f, valorTotal: e.target.value }))
                }
              />
            </div>

            {/* Tipo */}
            <select
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200"
              value={form.tipo}
              onChange={(e) =>
                setForm((f) => ({ ...f, tipo: e.target.value as OrcamentoTipo }))
              }
            >
              {TIPO_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            {/* Status */}
            <select
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200"
              value={form.status}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  status: e.target.value as OrcamentoStatus,
                }))
              }
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            {/* Validade */}
            <input
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200 placeholder:text-slate-400"
              placeholder="Validade (ex: 7 dias, ate 10/01)"
              value={form.validade}
              onChange={(e) =>
                setForm((f) => ({ ...f, validade: e.target.value }))
              }
            />

            {/* Resumo */}
            <input
              className="rounded-lg bg-slate-50 px-3 py-2 text-xs outline-none border border-slate-200 placeholder:text-slate-400 md:col-span-2"
              placeholder="Resumo rapido (ex: LP + Trafego + CRM)"
              value={form.resumo}
              onChange={(e) =>
                setForm((f) => ({ ...f, resumo: e.target.value }))
              }
            />
          </div>

          <button
            type="submit"
            disabled={creating}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium hover:bg-blue-500 transition disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {creating ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Salvando...
              </>
            ) : (
              <>
                <Plus size={14} />
                Salvar orcamento
              </>
            )}
          </button>
        </form>
      </div>

      {/* Lista de orcamentos */}
      <div className="space-y-3">
        {loading && (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 size={16} className="animate-spin" />
            Carregando orcamentos...
          </div>
        )}

        {!loading && filteredOrcamentos.length === 0 && (
          <p className="text-sm text-slate-500">
            Nenhum orcamento encontrado. Crie o primeiro usando o formulario acima.
          </p>
        )}

        {filteredOrcamentos.map((orc) => {
          const statusStyles =
            orc.status === "Aprovado"
              ? "bg-emerald-500/10 text-emerald-700 border border-emerald-500/40"
              : orc.status === "Enviado"
              ? "bg-blue-500/10 text-blue-700 border border-blue-500/40"
              : orc.status === "Perdido"
              ? "bg-red-500/10 text-red-700 border border-red-500/40"
              : "bg-slate-50 text-slate-500 border border-slate-200";

          return (
            <div
              key={orc.id}
              className="rounded-xl border border-slate-200 bg-white p-4 hover:border-blue-500/60 transition"
            >
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                {/* Esquerda */}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-900">
                      {orc.titulo}
                    </h2>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${statusStyles}`}
                    >
                      {orc.status}
                    </span>
                    <span className="rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide border border-slate-200 bg-slate-50 text-slate-700">
                      {orc.tipo}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                    <span className="inline-flex items-center gap-1">
                      <UserCircle2 size={14} className="text-slate-400" />
                      {orc.clientName}
                    </span>
                    {orc.projectTitle && (
                      <span className="inline-flex items-center gap-1">
                        <Target size={14} className="text-slate-400" />
                        {orc.projectTitle}
                      </span>
                    )}
                    {typeof orc.valorTotal === "number" && (
                      <span className="inline-flex items-center gap-1">
                        <DollarSign size={14} className="text-slate-400" />
                        {orc.valorTotal.toLocaleString("pt-BR", {
                          style: "currency",
                          currency: "BRL",
                        })}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-1">
                    {orc.validade && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar size={13} className="text-slate-400" />
                        Validade: {orc.validade}
                      </span>
                    )}
                    {orc.resumo && (
                      <span className="inline-flex items-center gap-1">
                        <FileText size={13} className="text-slate-400" />
                        {orc.resumo}
                      </span>
                    )}
                  </div>
                </div>

                {/* Direita */}
                <div className="flex flex-col items-start gap-2 text-xs text-slate-700 md:items-end">
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                    ID: {orc.id.slice(0, 6)}...
                  </span>

                 <Link
  href={`/admin/orcamentos/${orc.id}`}
  className="mt-2 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] hover:bg-slate-50 transition"
>
  <span>Ver detalhes do orcamento</span>
  <ArrowRight size={14} />
</Link>

                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


