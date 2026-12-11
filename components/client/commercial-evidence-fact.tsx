import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { conversationSourceHref, scopeConversationSourceHref } from "@/lib/conversation-source-link";
import type { CommercialEvidenceFact as Fact } from "@/lib/crm-field-evidence";

export function CommercialEvidenceFact({ fact, tenantId, sourceHref, actionSlot, onSourceNavigate }: {
  fact: Fact; tenantId?: string; sourceHref?: string | null; actionSlot?: ReactNode;
  onSourceNavigate?: ComponentProps<typeof Link>["onNavigate"];
}) {
  const href = sourceHref === undefined ? scopeConversationSourceHref(fact.conversationHref, tenantId) : sourceHref;
  const hasMessage = href && new URLSearchParams(href.split("?", 2)[1]).has("messageId");
  const action = hasMessage ? fact.sourceLabel === "Extraído de áudio" ? "Ver áudio" : "Ver mensagem" : "Abrir conversa";

  return <li className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-2">
    <div className="min-w-0">
      <p className="text-xs text-[var(--cliente-card-text-soft)]">{fact.label}</p>
      <p className="mt-0.5 break-words text-sm font-semibold text-[var(--cliente-card-text)]">{fact.value}</p>
    </div>
    {href || actionSlot ? <div className="flex min-w-0 flex-wrap items-center justify-end">
      {href ? <Link href={href} prefetch={false} onNavigate={onSourceNavigate}
        aria-label={`${action} · ${fact.label}`}
        className="inline-flex min-h-11 items-center rounded-lg px-2 text-right text-xs font-semibold text-[var(--cliente-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
        {action}
      </Link> : null}
      {actionSlot}
    </div> : null}
    <CommercialEvidenceOrigin fact={fact} />
  </li>;
}

export function CommercialEvidenceOrigin({ fact }: { fact: Fact }) {
  return fact.excerpt ? <details className="col-span-full min-w-0 text-xs text-[var(--cliente-card-text-soft)]">
      <summary className="min-h-8 w-fit cursor-pointer py-2">{fact.sourceLabel || "Ver origem"}</summary>
      <blockquote className="mb-1 whitespace-pre-wrap break-words border-l-2 border-[var(--cliente-border)] pl-2">{fact.excerpt}</blockquote>
    </details> : fact.sourceLabel ?
      <p className="col-span-full mt-1 text-xs text-[var(--cliente-card-text-soft)]">{fact.sourceLabel}</p> : null;
}

export function CommercialMediaInsight({ insight, tenantId }: { insight?: unknown; tenantId?: string }) {
  if (!insight || typeof insight !== "object") return null;
  const row = insight as Record<string, unknown>;
  if (typeof row.text !== "string" || !row.text.trim() || row.reviewRequired !== true || !["image", "document", "video"].includes(String(row.kind))) return null;
  const label = row.kind === "image" ? "Imagem" : row.kind === "document" ? "Documento" : "Vídeo";
  const href = scopeConversationSourceHref(conversationSourceHref(row.chatId, row.messageId, row.sourceOrder, row.sourceRevision), tenantId);
  return <details className="mt-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 text-xs text-[var(--cliente-card-text)]">
    <summary className="cursor-pointer font-semibold">{label} · revisar interpretação</summary>
    <p className="mt-2 whitespace-pre-wrap break-words">{row.text}</p>
    <p className="mt-2 text-[var(--cliente-card-text-soft)]">Interpretação da mídia. Confirme com o cliente antes de usar como qualificação.</p>
    {href ? <Link href={href} className="mt-2 inline-block font-semibold text-[var(--cliente-primary)]">Abrir mensagem e conferir mídia</Link> : null}
  </details>;
}
