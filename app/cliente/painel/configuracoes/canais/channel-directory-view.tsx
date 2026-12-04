"use client";

import { ChevronRight, Plus } from "lucide-react";
import { BrandIcon, type BrandIconId, StateBadge } from "@/app/cliente/painel/components/ui";
import { channelCondition, channelType, type ChannelType, type DirectoryChannel } from "./channel-directory";
import styles from "./channels.module.css";

type Account = DirectoryChannel & {
  displayName?: string;
  phoneNumber?: string;
  username?: string;
  externalAccountId?: string;
  ownerUserName?: string;
  lastActivityAt?: string | null;
};

type Connector = { type: ChannelType; label: string; description: string; brand: BrandIconId };

export function ChannelDirectory({
  accounts, connectors, loading, unavailable, selectedId, newType, expanded, canManage, busy, onRetry, onOpen,
}: {
  accounts: Account[];
  connectors: Connector[];
  loading: boolean;
  unavailable: boolean;
  selectedId: string;
  newType: ChannelType | null;
  expanded: boolean;
  canManage: boolean;
  busy: boolean;
  onRetry: () => void;
  onOpen: (type: ChannelType, id: string, button: HTMLButtonElement) => void;
}) {
  const sorted = [...accounts].sort((left, right) =>
    Number(channelCondition(left).tone === "success") - Number(channelCondition(right).tone === "success"));
  const available = connectors.filter(connector => connector.type === "whatsapp" ||
    !accounts.some(account => account.type === connector.type));
  return <section className={styles.directory} aria-labelledby="channel-list-title" data-compact={expanded || undefined}>
    <h2 id="channel-list-title" tabIndex={-1}>Canais cadastrados</h2>
    {loading && !accounts.length ? <p className={styles.empty} role="status">Buscando os canais da empresa…</p>
      : unavailable ? <div className={styles.empty}>
        <p role="alert">Não foi possível atualizar a lista de canais.</p>
        <button type="button" className={styles.secondary} onClick={onRetry} disabled={loading}>Tentar novamente</button>
      </div>
      : accounts.length === 0 ? <p className={styles.empty}>Nenhum canal cadastrado. Escolha um serviço abaixo para conectar.</p>
      : null}
    {sorted.length ? <ul className={styles.accounts}>
      {sorted.map((account, index) => {
        const type = channelType(account.type);
        const connector = connectors.find(item => item.type === type);
        const name = account.displayName || connector?.label || "Canal da empresa";
        const selected = Boolean(account.id && account.id === selectedId);
        const status = unavailable ? { label: "Leitura anterior", tone: "neutral" as const } : channelCondition(account);
        const identity = account.phoneNumber || account.username || account.externalAccountId || connector?.label;
        const owner = account.channelScope === "personal" ? account.ownerUserName || "Responsável a definir" : "Equipe da empresa";
        const date = account.lastActivityAt ? new Date(account.lastActivityAt) : null;
        const activity = date && !Number.isNaN(date.getTime())
          ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date) : "Sem atividade registrada";
        const id = account.id;
        const row = <>
          {connector ? <span aria-hidden="true"><BrandIcon id={connector.brand} size="sm" /></span> : null}
          <span className={styles.identity}><strong>{name}</strong>{identity ? <small>{identity}</small> : null}</span>
          <span className={styles.rowState}><StateBadge {...status} /></span>
          <span className={styles.accountMeta}><span>{owner}</span><small>{activity}</small></span>
          {id && type ? <ChevronRight className={styles.chevron} size={17} aria-hidden="true" /> : null}
        </>;
        return <li key={id || `${name}-${index}`}>
          {id && type ? <button type="button" onClick={event => onOpen(type, id, event.currentTarget)}
            aria-current={selected ? "true" : undefined} className={styles.accountRow} disabled={unavailable || busy}>
            {row}
          </button> : <div className={styles.accountRow}>{row}</div>}
        </li>;
      })}
    </ul> : null}
    {canManage && !loading && !unavailable ? <div className={styles.available}>
      <h3>Adicionar canal</h3>
      <ul>
        {available.map(connector => <li key={connector.type}>
          <button type="button" className={styles.connectRow} onClick={event => onOpen(connector.type, "", event.currentTarget)}
            aria-current={newType === connector.type ? "true" : undefined} disabled={busy}>
            <span aria-hidden="true"><BrandIcon id={connector.brand} size="sm" /></span>
            <span className={styles.identity}><strong>{connector.label}</strong><small>{connector.description}</small></span>
            <Plus size={16} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </div> : null}
  </section>;
}
