"use client";

import { type FormEvent, useState } from "react";
import Link from "next/link";
import { normalizeShopifyStore } from "@/lib/shopify-connection";
import controls from "../canais/channels.module.css";
import styles from "./stores.module.css";
import type { StoreConnection, StoreDirectory } from "./store-directory";

export const STORE_PLATFORMS = [
  { id: "shopify", label: "Shopify", brand: "shopify" },
  { id: "nuvemshop", label: "Nuvemshop", brand: "nuvemshop" },
  { id: "woocommerce", label: "WooCommerce", brand: "woocommerce" },
  { id: "vtex", label: "VTEX", brand: "vtex" },
  { id: "tray", label: "Tray", brand: "tray" },
  { id: "loja_integrada", label: "Loja Integrada", brand: "loja_integrada" },
  { id: "checkout_externo", label: "Checkout externo", brand: "generic" },
] as const;

export type CredentialsForm = {
  provider: string;
  displayName: string;
  storeUrl: string;
  storeId: string;
  status: "active";
  credentials: { accessToken: string; consumerKey: string; consumerSecret: string };
};

export function StoreSetup({ availability, existing, preset, disabled, onAuthorize, onSave }: {
  availability: StoreDirectory["managedConnection"];
  existing?: StoreConnection;
  preset: string;
  disabled: boolean;
  onAuthorize: (provider: "shopify" | "nuvemshop", domain?: string, connectionId?: string) => void;
  onSave: (form: CredentialsForm) => void;
}) {
  const [provider, setProvider] = useState(existing?.provider === "shopify" || preset ? "shopify" : "");
  const domain = normalizeShopifyStore(existing?.storeId) || normalizeShopifyStore(existing?.storeUrl) || preset;
  const [address, setAddress] = useState(domain);
  const oauthProvider = provider === "shopify" || provider === "nuvemshop" ? provider : null;
  const usableOAuth = Boolean(oauthProvider && availability?.[oauthProvider]);
  const label = STORE_PLATFORMS.find(item => item.id === provider)?.label || "";
  const invalidAddress = provider === "shopify" && Boolean(address.trim()) && !normalizeShopifyStore(address);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) || "").trim();
    if (!provider || disabled || existing) return;
    onSave({
      provider, displayName: field("name"), storeUrl: field("url"),
      storeId: field("id"), status: "active",
      credentials: { accessToken: field("token"), consumerKey: field("key"), consumerSecret: field("secret") },
    });
  }

  return <div>
    {!existing ? <div className={styles.form}>
      <div>
        <label htmlFor="store-platform">Plataforma da loja</label>
        <select id="store-platform" disabled={disabled} value={provider} onChange={event => { setProvider(event.target.value); setAddress(""); }}>
          <option value="">Escolha uma plataforma</option>
          {STORE_PLATFORMS.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
        </select>
      </div>
    </div> : null}
    {oauthProvider ? <div className={styles.form}>
      {oauthProvider === "shopify" ? <>
        <label>Endereço da loja na Shopify
          <input value={address} onChange={event => setAddress(event.target.value)} disabled={disabled}
            readOnly={Boolean(existing && domain)} placeholder="minha-loja.myshopify.com"
            aria-invalid={invalidAddress || undefined} aria-describedby="shopify-address-hint" autoCapitalize="none" />
        </label>
        <p id="shopify-address-hint" className={styles.muted}>
          Use o endereço .myshopify.com ou o link do painel da loja.
        </p>
      </> : null}
      {usableOAuth ? <>
        <p className={styles.muted}>A autorização abre na {label}. Ao voltar, confira o cadastro e a primeira sincronização.</p>
        <button type="button" className={controls.primary}
          disabled={disabled || (oauthProvider === "shopify" && !normalizeShopifyStore(address))}
          onClick={() => onAuthorize(oauthProvider, address, existing?.id)}>
          {existing?.hasApiCredentials ? "Reconectar Shopify" : `Autorizar na ${label}`}
        </button>
      </> : <p className={controls.notice}>A autorização automática da {label} está indisponível para esta empresa.
        {" "}<Link href="/contato" className="underline">Pedir ajuda</Link>
      </p>}
    </div> : null}
    {provider && !existing ? <details className={controls.advanced} key={provider} open={oauthProvider ? undefined : true}>
      <summary>{oauthProvider ? "Configuração manual" : `Dados da conexão ${label}`}</summary>
      <form className={styles.form} onSubmit={save}>
        <label>Nome da loja <input name="name" placeholder="Loja principal" disabled={disabled} maxLength={160} /></label>
        <label>Endereço público da loja <input name="url" type="url" placeholder="https://minhaloja.com.br"
          disabled={disabled} maxLength={400} required={provider === "woocommerce"} /></label>
        <label>Identificador da loja <input name="id" defaultValue={provider === "shopify" ? normalizeShopifyStore(address) : ""}
          placeholder={provider === "nuvemshop" ? "ID numérico da loja" : provider === "shopify" ? "minha-loja.myshopify.com" : "Opcional"}
          disabled={disabled} maxLength={180} /></label>
        {oauthProvider ? <label>Token de acesso, se fornecido pela plataforma
          <input name="token" type="password" autoComplete="new-password" disabled={disabled} />
        </label> : null}
        {provider === "woocommerce" ? <div className={styles.formGrid}>
          <label>Consumer key <input name="key" type="password" autoComplete="new-password" disabled={disabled} /></label>
          <label>Consumer secret <input name="secret" type="password" autoComplete="new-password" disabled={disabled} /></label>
        </div> : null}
        {!oauthProvider && provider !== "woocommerce" ? <p className={styles.muted}>
          Depois de cadastrar, configure a URL de eventos na plataforma para começar a receber dados.
        </p> : null}
        <button type="submit" className={controls.primary} disabled={disabled}>Salvar conexão manual</button>
      </form>
    </details> : null}
  </div>;
}
