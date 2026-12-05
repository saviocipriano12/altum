"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Bot,
  BriefcaseBusiness,
  CheckCircle2,
  FileText,
  ImageIcon,
  Info,
  Loader2,
  Package,
  PlayCircle,
  Save,
  Sparkles,
  UploadCloud,
  Video,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { catalogFormPriceValue, parseCatalogFormPrice, parseCatalogFormStock } from "@/lib/client-catalog-input";
import { CatalogBatch } from "./catalog-batch";
import { catalogSkuKey } from "@/lib/client-catalog-batch";
import { catalogItemKind, catalogItemSource, catalogKindLabels } from "@/lib/client-catalog-display";
import { catalogBrowseContext, catalogDetailHref, catalogEditorReturn } from "@/lib/client-catalog-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";
import {
  CardTitle,
  ClientActionButton,
  EmptyState,
  PanelCard,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type CatalogKind = "produto" | "servico" | "plano" | "pacote" | "imovel";
type Availability = "active" | "seasonal" | "paused";
type MediaType = "image" | "video" | "document";
type MediaUsage = "auto" | "suggest" | "blocked";

type MediaItem = {
  mediaUrl: string;
  mediaType: MediaType;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  usage?: MediaUsage;
};

type CatalogDoc = {
  kind?: CatalogKind;
  id: string;
  type: "faq" | "catalog" | "policy";
  content: string;
  tags: string[];
  mediaUrl?: string | null;
  mediaType?: MediaType | null;
  mediaTitle?: string | null;
  mediaStoragePath?: string | null;
  mediaMimeType?: string | null;
  mediaSize?: number | null;
  mediaItems?: MediaItem[];
  serviceKey?: string | null;
  productName?: string | null;
  productCategory?: string | null;
  targetProfile?: string | null;
  priceFrom?: number | null;
  priceTo?: number | null;
  currency?: string | null;
  sku?: string | null;
  inventoryQuantity?: number | null;
  checkoutUrl?: string | null;
  upsellKeys?: string[];
  crossSellKeys?: string[];
  upsellOfferIds?: string[];
  crossSellOfferIds?: string[];
  downsellOfferIds?: string[];
  incompatibleOfferIds?: string[];
  nextOfferId?: string | null;
  priority?: number | null;
  availability?: Availability;
  description?: string | null;
  benefits?: string | null;
  commonQuestions?: string | null;
  objections?: string | null;
  whenRecommend?: string | null;
  whenNotRecommend?: string | null;
  whenHuman?: string | null;
  productSpecs?: string | null;
  stockDelivery?: string | null;
  warranty?: string | null;
  serviceScope?: string | null;
  duration?: string | null;
  schedulingRules?: string | null;
  deliverables?: string | null;
  proofAndCases?: string | null;
  demonstration?: string | null;
  paymentConditions?: string | null;
  supportAndSla?: string | null;
};

type FormState = {
  kind: CatalogKind;
  name: string;
  category: string;
  priceFrom: string;
  priceTo: string;
  currency: string;
  sku: string;
  inventoryQuantity: string;
  checkoutUrl: string;
  targetProfile: string;
  shortDescription: string;
  benefits: string;
  commonQuestions: string;
  objections: string;
  whenRecommend: string;
  whenNotRecommend: string;
  whenHuman: string;
  productSpecs: string;
  stockDelivery: string;
  warranty: string;
  serviceScope: string;
  duration: string;
  schedulingRules: string;
  deliverables: string;
  proofAndCases: string;
  demonstration: string;
  paymentConditions: string;
  supportAndSla: string;
  upsell: string;
  crossSell: string;
  upsellOfferIds: string[];
  crossSellOfferIds: string[];
  availability: Availability;
  source: string;
  extraTags: string;
  mediaUrl: string;
  mediaType: MediaType | "";
  mediaTitle: string;
  mediaStoragePath: string;
  mediaMimeType: string;
  mediaSize: number | null;
  mediaItems: MediaItem[];
};

const EMPTY_FORM: FormState = {
  kind: "produto",
  name: "",
  category: "",
  priceFrom: "",
  priceTo: "",
  currency: "BRL",
  sku: "",
  inventoryQuantity: "",
  checkoutUrl: "",
  targetProfile: "",
  shortDescription: "",
  benefits: "",
  commonQuestions: "",
  objections: "",
  whenRecommend: "",
  whenNotRecommend: "",
  whenHuman: "",
  productSpecs: "",
  stockDelivery: "",
  warranty: "",
  serviceScope: "",
  duration: "",
  schedulingRules: "",
  deliverables: "",
  proofAndCases: "",
  demonstration: "",
  paymentConditions: "",
  supportAndSla: "",
  upsell: "",
  crossSell: "",
  upsellOfferIds: [],
  crossSellOfferIds: [],
  availability: "active",
  source: "manual",
  extraTags: "",
  mediaUrl: "",
  mediaType: "",
  mediaTitle: "",
  mediaStoragePath: "",
  mediaMimeType: "",
  mediaSize: null,
  mediaItems: [],
};

function parseList(value: string) {
  return value
    .split(/,|\n|;|\|/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function unique(values: string[]) {
  return Array.from(new Set(values.map((item) => item.trim()).filter(Boolean)));
}

function tagValue(tags: string[], prefix: string) {
  const found = tags.find((tag) => tag.toLowerCase().startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : "";
}

function sourceFromDoc(item: CatalogDoc) {
  return tagValue(item.tags || [], "origem:") || "manual";
}

function formFromDoc(item: CatalogDoc): FormState {
  const mediaItems = Array.isArray(item.mediaItems) && item.mediaItems.length
    ? item.mediaItems
    : item.mediaUrl && item.mediaType
      ? [
          {
            mediaUrl: item.mediaUrl,
            mediaType: item.mediaType,
            mediaTitle: item.mediaTitle,
            mediaStoragePath: item.mediaStoragePath,
            mediaMimeType: item.mediaMimeType,
            mediaSize: item.mediaSize,
            usage: "suggest" as const,
          },
        ]
      : [];
  const mainMedia = mediaItems[0];

  return {
    ...EMPTY_FORM,
    kind: catalogItemKind(item),
    name: item.productName || "",
    category: item.productCategory || tagValue(item.tags || [], "categoria:"),
    priceFrom: catalogFormPriceValue(item.priceFrom),
    priceTo: catalogFormPriceValue(item.priceTo),
    currency: item.currency || "BRL",
    sku: item.sku || "",
    inventoryQuantity: typeof item.inventoryQuantity === "number" ? String(item.inventoryQuantity) : "",
    checkoutUrl: item.checkoutUrl || "",
    targetProfile: item.targetProfile || "",
    shortDescription: item.description || item.content || "",
    benefits: item.benefits || "",
    commonQuestions: item.commonQuestions || "",
    objections: item.objections || "",
    whenRecommend: item.whenRecommend || "",
    whenNotRecommend: item.whenNotRecommend || "",
    whenHuman: item.whenHuman || "",
    productSpecs: item.productSpecs || "",
    stockDelivery: item.stockDelivery || "",
    warranty: item.warranty || "",
    serviceScope: item.serviceScope || "",
    duration: item.duration || "",
    schedulingRules: item.schedulingRules || "",
    deliverables: item.deliverables || "",
    proofAndCases: item.proofAndCases || "",
    demonstration: item.demonstration || "",
    paymentConditions: item.paymentConditions || "",
    supportAndSla: item.supportAndSla || "",
    upsell: (item.upsellKeys || []).join(", "),
    crossSell: (item.crossSellKeys || []).join(", "),
    upsellOfferIds: item.upsellOfferIds || [],
    crossSellOfferIds: item.crossSellOfferIds || [],
    availability: item.availability || "active",
    source: sourceFromDoc(item),
    extraTags: (item.tags || [])
      .filter((tag) => !["catalogo"].includes(tag) && !tag.startsWith("tipo:") && !tag.startsWith("origem:") && !tag.startsWith("categoria:"))
      .join(", "),
    mediaUrl: mainMedia?.mediaUrl || item.mediaUrl || "",
    mediaType: mainMedia?.mediaType || item.mediaType || "",
    mediaTitle: mainMedia?.mediaTitle || item.mediaTitle || "",
    mediaStoragePath: mainMedia?.mediaStoragePath || item.mediaStoragePath || "",
    mediaMimeType: mainMedia?.mediaMimeType || item.mediaMimeType || "",
    mediaSize: typeof mainMedia?.mediaSize === "number" ? mainMedia.mediaSize : typeof item.mediaSize === "number" ? item.mediaSize : null,
    mediaItems,
  };
}

function tagsFromForm(form: FormState, integratedOrigin?: { label: string; markers: string[] }) {
  return unique([
    "catalogo",
    `tipo:${form.kind}`,
    ...(integratedOrigin ? integratedOrigin.markers : [`origem:${form.source || "manual"}`]),
    form.category ? `categoria:${form.category}` : "",
    form.mediaType ? `midia:${form.mediaType}` : "",
    ...parseList(form.extraTags).filter(tag => !integratedOrigin || !tag.toLocaleLowerCase("pt-BR").startsWith("origem:")),
  ]);
}

function buildContent(form: FormState) {
  const kindLabel = form.kind === "produto" ? "produto" : form.kind === "imovel" ? "imóvel" : "serviço";
  const productSections =
    form.kind === "produto"
      ? [
          ["Especificacoes", form.productSpecs],
          ["Estoque, entrega e envio", form.stockDelivery],
          ["Garantia e troca", form.warranty],
        ]
      : [
          ["Escopo do servico", form.serviceScope],
          ["Duracao ou prazo", form.duration],
          ["Agenda e regras de atendimento", form.schedulingRules],
          ["Entregaveis", form.deliverables],
        ];

  const sections = [
    ["Descricao para cliente", form.shortDescription],
    ["Principais beneficios", form.benefits],
    ...productSections,
    ["Duvidas frequentes", form.commonQuestions],
    ["Objecoes comuns", form.objections],
    ["Quando recomendar", form.whenRecommend],
    ["Quando nao recomendar", form.whenNotRecommend],
    ["Quando chamar humano", form.whenHuman],
    ["Provas e casos", form.proofAndCases],
    ["Como demonstrar", form.demonstration],
    ["Pagamento", form.paymentConditions],
    ["Suporte e SLA", form.supportAndSla],
    form.mediaItems.length
      ? ["Materiais para conversa", form.mediaItems.map((item) => `${item.mediaTitle || "Material"} (${mediaLabel(item.mediaType)} - ${usageLabel(item.usage || "suggest")})`).join("; ")]
      : form.mediaUrl
        ? ["Material para conversa", `${form.mediaTitle || "Midia cadastrada"} (${form.mediaType || "midia"})`]
        : ["Material para conversa", ""],
  ];

  return [
    `Nome: ${form.name}`,
    `Tipo: ${kindLabel}`,
    form.category ? `Categoria: ${form.category}` : "",
    form.targetProfile ? `Publico ideal: ${form.targetProfile}` : "",
    ...sections
      .filter(([, value]) => value.trim())
      .map(([label, value]) => `${label}: ${value.trim()}`),
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 1580);
}

function serviceKeyFromName(value: string) {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 80);
}

function legacyRelationIds(keys: string[] | undefined, offers: CatalogDoc[], currentOfferId: string) {
  const wanted = new Set((keys || []).map((value) => value.trim().toLocaleLowerCase("pt-BR")).filter(Boolean));
  if (!wanted.size) return [];
  return offers
    .filter((offer) => offer.id !== currentOfferId && offer.productName && wanted.has(offer.productName.trim().toLocaleLowerCase("pt-BR")))
    .map((offer) => offer.id)
    .slice(0, 12);
}

function mediaSizeLabel(value: number | null) {
  if (!value) return "";
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function mediaLabel(type: MediaType | "") {
  if (type === "image") return "Imagem";
  if (type === "video") return "Video";
  if (type === "document") return "Documento";
  return "Material";
}

function usageLabel(value: MediaUsage) {
  if (value === "auto") return "pode enviar";
  if (value === "blocked") return "somente interno";
  return "sugerir ao atendente";
}

function normalizeMediaItems(items: MediaItem[]) {
  return items
    .filter((item) => item.mediaUrl && item.mediaType)
    .slice(0, 12)
    .map((item) => ({
      mediaUrl: item.mediaUrl,
      mediaType: item.mediaType,
      mediaTitle: item.mediaTitle || null,
      mediaStoragePath: item.mediaStoragePath || null,
      mediaMimeType: item.mediaMimeType || null,
      mediaSize: typeof item.mediaSize === "number" ? item.mediaSize : null,
      usage: item.usage || "suggest",
    }));
}

export default function NovoProdutoServicoPage() {
  const params = useSearchParams();
  const { tenant } = useClienteTenant();
  return <CatalogOfferEditor key={JSON.stringify([tenant?.tenantId, tenant?.userId, params.get("docId")])} />;
}

function CatalogOfferEditor() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { tenant, hasCapability } = useClienteTenant();
  const docId = searchParams.get("docId") || "";
  const browse = catalogBrowseContext(searchParams);
  const initialKind = browse.kind === "all" ? "produto" : browse.kind;
  const { href: returnHref, fromDetail } = catalogEditorReturn(tenant?.tenantId, searchParams);
  const returnLabel = fromDetail ? "Voltar à ficha" : "Voltar ao catálogo";

  const [loading, setLoading] = useState(Boolean(docId));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [bulkCreating, setBulkCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => ({ ...EMPTY_FORM, kind: initialKind }));
  const [requestedKind, setRequestedKind] = useState<CatalogKind | null>(null);
  const [catalogOffers, setCatalogOffers] = useState<CatalogDoc[]>([]);
  const [integratedOrigin, setIntegratedOrigin] = useState<{ label: string; markers: string[] }>();
  const [cannotEdit, setCannotEdit] = useState(false);
  const editRequest = useRef<AbortController | null>(null);
  const originalSku = useRef("");
  const writePending = useRef(false);
  const workspaceActive = useRef(true);

  useEffect(() => {
    workspaceActive.current = true;
    return () => { workspaceActive.current = false; };
  }, []);

  const canManage = hasCapability("manage_ai");
  const isServiceMode = form.kind === "servico" || form.kind === "plano" || form.kind === "pacote" || form.kind === "imovel";
  const isProperty = form.kind === "imovel";

  const loadDoc = useCallback(async () => {
    const tenantId = tenant?.tenantId;
    if (!tenantId || !docId) return;
    editRequest.current?.abort();
    const controller = new AbortController();
    editRequest.current = controller;

    try {
      setLoading(true);
      setError(null);
      const { response, payload } = await fetchInboxJson<{ items?: CatalogDoc[]; tenantId?: string; error?: string }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/kb-docs`, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }), 15_000);
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload.items) || (payload.tenantId && payload.tenantId !== tenantId)) {
        throw new Error(payload.error || "Não foi possível carregar a oferta.");
      }
      const items = payload.items;
      const offers = items.filter((item) => item.type === "catalog");
      setCatalogOffers(offers);
      const found = items.find((item) => item.id === docId && item.type === "catalog");
      if (!found) throw new Error("A consulta atual do catálogo não encontrou esta oferta.");
      const nextForm = formFromDoc(found);
      const source = catalogItemSource(found);
      setIntegratedOrigin(source.fromStore ? {
        label: source.label,
        markers: (found.tags || []).filter(tag => {
          const key = tag.toLocaleLowerCase("pt-BR");
          return key === "ecommerce" || key === source.label.toLocaleLowerCase("pt-BR") || key.startsWith("origem:");
        }),
      } : undefined);
      setCannotEdit(false);
      originalSku.current = catalogSkuKey(nextForm.sku);
      setRequestedKind(null);
      setForm({
        ...nextForm,
        upsellOfferIds: nextForm.upsellOfferIds.length ? nextForm.upsellOfferIds : legacyRelationIds(found.upsellKeys, offers, found.id),
        crossSellOfferIds: nextForm.crossSellOfferIds.length ? nextForm.crossSellOfferIds : legacyRelationIds(found.crossSellKeys, offers, found.id),
      });
    } catch (loadError) {
      if (!controller.signal.aborted) {
        setCannotEdit(true);
        setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar a oferta.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [docId, tenant?.tenantId]);

  useEffect(() => {
    void loadDoc();
    return () => editRequest.current?.abort();
  }, [loadDoc]);

  useEffect(() => {
    if (!docId) setForm((current) => ({ ...current, kind: initialKind }));
  }, [docId, initialKind]);

  const completion = useMemo(() => {
    const checks = [
      Boolean(form.name.trim()),
      Boolean(form.category.trim()),
      Boolean(form.targetProfile.trim()),
      Boolean(form.shortDescription.trim()),
      Boolean(form.benefits.trim()),
      Boolean(form.whenRecommend.trim()),
      Boolean(form.mediaItems.length || form.mediaUrl),
      Boolean(form.upsellOfferIds.length || form.crossSellOfferIds.length),
    ];
    const done = checks.filter(Boolean).length;
    return Math.round((done / checks.length) * 100);
  }, [form]);

  function updateForm<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function chooseKind(kind: CatalogKind) {
    if (kind !== "produto" && form.kind === "produto" && form.inventoryQuantity.trim()) {
      setRequestedKind(kind);
      return;
    }
    updateForm("kind", kind);
    setRequestedKind(null);
  }

  function toggleOfferRelation(key: "upsellOfferIds" | "crossSellOfferIds", offerId: string) {
    setForm((current) => ({
      ...current,
      [key]: current[key].includes(offerId)
        ? current[key].filter((id) => id !== offerId)
        : [...current[key], offerId].slice(0, 12),
    }));
  }

  function selectedOfferNames(ids: string[]) {
    return ids
      .map((id) => catalogOffers.find((offer) => offer.id === id)?.productName)
      .filter((name): name is string => Boolean(name));
  }

  function removeMediaItem(mediaUrl: string) {
    setForm((current) => {
      const mediaItems = current.mediaItems.filter((item) => item.mediaUrl !== mediaUrl);
      const mainMedia = mediaItems[0];
      return {
        ...current,
        mediaItems,
        mediaUrl: mainMedia?.mediaUrl || "",
        mediaType: mainMedia?.mediaType || "",
        mediaTitle: mainMedia?.mediaTitle || "",
        mediaStoragePath: mainMedia?.mediaStoragePath || "",
        mediaMimeType: mainMedia?.mediaMimeType || "",
        mediaSize: typeof mainMedia?.mediaSize === "number" ? mainMedia.mediaSize : null,
      };
    });
  }

  function updateMediaUsage(mediaUrl: string, usage: MediaUsage) {
    setForm((current) => ({
      ...current,
      mediaItems: current.mediaItems.map((item) => (item.mediaUrl === mediaUrl ? { ...item, usage } : item)),
    }));
  }

  async function handleMediaUpload(file: File | null) {
    if (!tenant?.tenantId || !file || !canManage) return;

    setUploading(true);
    setError(null);
    setNotice(null);

    try {
      const uploadForm = new FormData();
      uploadForm.append("file", file);
      if (form.mediaTitle.trim()) uploadForm.append("title", form.mediaTitle.trim());

      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/kb-docs/media/upload`, {
        method: "POST",
        body: uploadForm,
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        media?: {
          mediaUrl?: string;
          mediaStoragePath?: string;
          mediaType?: MediaType;
          mediaMimeType?: string;
          mediaSize?: number;
          mediaTitle?: string;
        };
      };

      if (!res.ok || !payload.media?.mediaUrl) {
        setError(payload.error || "Falha ao subir midia.");
        return;
      }

      setForm((current) => ({
        ...current,
        mediaUrl: current.mediaUrl || payload.media?.mediaUrl || "",
        mediaStoragePath: current.mediaStoragePath || payload.media?.mediaStoragePath || "",
        mediaType: current.mediaType || payload.media?.mediaType || "",
        mediaMimeType: current.mediaMimeType || payload.media?.mediaMimeType || "",
        mediaSize: current.mediaSize ?? (typeof payload.media?.mediaSize === "number" ? payload.media.mediaSize : null),
        mediaTitle: current.mediaTitle || payload.media?.mediaTitle || file.name,
        mediaItems: [
          ...current.mediaItems,
          {
            mediaUrl: payload.media?.mediaUrl || "",
            mediaStoragePath: payload.media?.mediaStoragePath || "",
            mediaType: payload.media?.mediaType || "document",
            mediaMimeType: payload.media?.mediaMimeType || "",
            mediaSize: typeof payload.media?.mediaSize === "number" ? payload.media.mediaSize : null,
            mediaTitle: payload.media?.mediaTitle || file.name,
            usage: "suggest" as const,
          },
        ].slice(0, 12),
      }));
      setNotice("Material enviado e vinculado ao cadastro.");
    } catch {
      setError("Falha ao subir midia.");
    } finally {
      setUploading(false);
    }
  }

  async function submitCatalog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant?.tenantId || !canManage || writePending.current || requestedKind || cannotEdit) return;
    if (!form.name.trim()) {
      setError("Informe o nome do produto ou servico.");
      return;
    }
    const priceFrom = parseCatalogFormPrice(form.priceFrom);
    const priceTo = parseCatalogFormPrice(form.priceTo);
    const inventoryQuantity = form.kind === "produto" ? parseCatalogFormStock(form.inventoryQuantity) : null;
    if ((form.priceFrom.trim() && priceFrom === null) || (form.priceTo.trim() && priceTo === null)) {
      setError("Informe preços válidos, como R$ 1.234,56, ou deixe em branco para informar sob consulta.");
      return;
    }
    if (priceFrom !== null && priceTo !== null && priceTo < priceFrom) {
      setError("O preço final deve ser igual ou maior que o preço inicial.");
      return;
    }
    if (form.kind === "produto" && form.inventoryQuantity.trim() && inventoryQuantity === null) {
      setError("Informe o estoque em unidades inteiras ou deixe vazio para confirmar depois.");
      return;
    }
    if (!form.shortDescription.trim()) {
      setError("Adicione uma descricao comercial curta.");
      return;
    }

    writePending.current = true;
    try {
      setSaving(true);
      setError(null);
      setNotice(null);

      const sku = catalogSkuKey(form.sku);
      if (form.kind === "produto" && sku && (!docId || sku !== originalSku.current)) {
        const { response, payload } = await fetchInboxJson<{ items?: CatalogDoc[] }>(signal => authedFetch(
          `/api/tenant/${encodeURIComponent(tenant.tenantId)}/kb-docs`, { signal, cache: "no-store" }), 15_000);
        if (!response.ok || !Array.isArray(payload.items)) throw new Error("Não foi possível conferir o SKU. Tente salvar novamente.");
        if (payload.items.some(item => item.type === "catalog" && item.id !== docId && catalogSkuKey(item.sku) === sku)) {
          setError("Este SKU já está cadastrado. Informe um código diferente antes de salvar.");
          return;
        }
      }

      const endpoint = docId
        ? `/api/tenant/${tenant.tenantId}/kb-docs/${docId}`
        : `/api/tenant/${tenant.tenantId}/kb-docs`;
      const method = docId ? "PATCH" : "POST";

      const res = await authedFetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "catalog",
          content: buildContent(form),
          tags: tagsFromForm(form, integratedOrigin),
          mediaUrl: form.mediaUrl.trim() || null,
          mediaType: form.mediaType || null,
          mediaTitle: form.mediaTitle.trim() || null,
          mediaStoragePath: form.mediaStoragePath.trim() || null,
          mediaMimeType: form.mediaMimeType.trim() || null,
          mediaSize: form.mediaSize,
          mediaItems: normalizeMediaItems(form.mediaItems),
          serviceKey: serviceKeyFromName(form.name),
          productName: form.name.trim(),
          productCategory: form.category.trim() || null,
          targetProfile: form.targetProfile.trim() || null,
          priceFrom,
          priceTo,
          currency: form.currency.trim().toUpperCase() || "BRL",
          sku: form.sku.trim() || null,
          inventoryQuantity,
          checkoutUrl: form.checkoutUrl.trim() || null,
          kind: form.kind,
          // Keep display labels for legacy screens, but the runtime relies on validated offer ids below.
          upsellKeys: selectedOfferNames(form.upsellOfferIds),
          crossSellKeys: selectedOfferNames(form.crossSellOfferIds),
          upsellOfferIds: form.upsellOfferIds,
          crossSellOfferIds: form.crossSellOfferIds,
          availability: form.availability,
          useInAi: true,
          description: form.shortDescription.trim() || null,
          benefits: form.benefits.trim() || null,
          commonQuestions: form.commonQuestions.trim() || null,
          objections: form.objections.trim() || null,
          whenRecommend: form.whenRecommend.trim() || null,
          whenNotRecommend: form.whenNotRecommend.trim() || null,
          whenHuman: form.whenHuman.trim() || null,
          productSpecs: form.productSpecs.trim() || null,
          stockDelivery: form.stockDelivery.trim() || null,
          warranty: form.warranty.trim() || null,
          serviceScope: form.serviceScope.trim() || null,
          duration: form.duration.trim() || null,
          schedulingRules: form.schedulingRules.trim() || null,
          deliverables: form.deliverables.trim() || null,
          proofAndCases: form.proofAndCases.trim() || null,
          demonstration: form.demonstration.trim() || null,
          paymentConditions: form.paymentConditions.trim() || null,
          supportAndSla: form.supportAndSla.trim() || null,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as { error?: string; tenantId?: string; kbDocId?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao salvar item.");

      if (workspaceActive.current) {
        const savedHref = !docId && payload.tenantId === tenant.tenantId && payload.kbDocId
          ? catalogDetailHref(tenant.tenantId, payload.kbDocId, browse) : returnHref;
        router.replace(savedHref);
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Falha ao salvar item.");
    } finally {
      writePending.current = false;
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[45vh] items-center justify-center text-[var(--cliente-card-text-soft)]">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-accent)]" />
      </div>
    );
  }

  if (!canManage) {
    return (
      <div className="client-daily-page">
        <EmptyState title="Somente leitura" description="Sua conta pode consultar as ofertas do catálogo. A edição exige permissão de gestão."
          action={<Link href={returnHref} className="inline-flex min-h-11 items-center font-semibold underline">{returnLabel}</Link>} />
      </div>
    );
  }

  if (cannotEdit) {
    return <div className="client-daily-page"><EmptyState title="Não foi possível abrir a oferta" description={error || "Volte ao catálogo ou tente consultar a ficha novamente."}
      action={<div className="flex flex-wrap items-center gap-3">
        <Link href={returnHref} className="inline-flex min-h-11 items-center font-semibold underline">{returnLabel}</Link>
        <ClientActionButton type="button" onClick={() => void loadDoc()}>Tentar de novo</ClientActionButton>
      </div>} /></div>;
  }

  return (
    <div className="produtos-refined client-daily-page space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={returnHref}
          className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-4 py-2.5 text-sm font-bold text-[var(--cliente-card-text-muted)] transition hover:border-[color:color-mix(in_srgb,var(--cliente-primary)_28%,var(--cliente-border))] hover:bg-[var(--cliente-surface-hover)]"
        >
          <ArrowLeft className="h-4 w-4" />
          {returnLabel}
        </Link>
        <StateBadge label={docId ? "edicao" : "novo cadastro"} tone="info" />
      </div>

      {!docId && tenant?.tenantId && tenant?.userId ? <CatalogBatch browse={browse}
        key={JSON.stringify([tenant.tenantId, tenant.userId])} tenantId={tenant.tenantId} userId={tenant.userId}
        disabled={saving} writePending={writePending} onPublishing={setBulkCreating} /> : null}

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <form className="space-y-4" onSubmit={submitCatalog}>
          <PanelCard className="overflow-hidden">
            <div className="border-b border-[var(--cliente-border)] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_10%,var(--cliente-card)),var(--cliente-card)_58%,color-mix(in_srgb,var(--cliente-ai)_8%,var(--cliente-card)))] p-4 md:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <StateBadge label="Produtos & Servicos" tone="info" />
                    <StateBadge label={`${completion}% completo`} tone={completion > 70 ? "success" : "warning"} />
                  </div>
                  <h1 className="mt-3 text-2xl font-black leading-tight tracking-normal text-[var(--cliente-card-text)] md:text-3xl">
                    {docId ? "Editar oferta comercial" : "Cadastrar produto ou servico"}
                  </h1>
                  <p className="mt-3 max-w-2xl text-sm leading-6 text-[var(--cliente-card-text-muted)]">
                    Monte uma ficha que um vendedor entenderia em segundos e que a IA consiga usar para responder, recomendar e enviar material no atendimento.
                  </p>
                </div>
                <ClientActionButton type="submit" tone="primary" disabled={saving || bulkCreating || Boolean(requestedKind)} className="bg-[var(--cliente-primary)] hover:bg-[var(--cliente-primary-hover)]">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {docId ? "Atualizar" : "Salvar cadastro"}
                </ClientActionButton>
              </div>
            </div>

            <div className="space-y-5 p-4 md:p-5">
              {error ? (
                <p role="alert" className="rounded-2xl border border-rose-400/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-100">
                  {error}
                </p>
              ) : null}
              {notice ? (
                <p role="status" className="rounded-2xl border border-emerald-400/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-100">
                  {notice}
                </p>
              ) : null}

              <FormSection icon={Info} title="Ficha comercial" description="Preencha os dados que a equipe consulta durante a venda.">
                {integratedOrigin ? <p className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm">
                  Altere preço e estoque na {integratedOrigin.label} para atualizar os dados que chegam pela integração.
                </p> : null}
                <div className="grid gap-3 md:grid-cols-2">
                  <SelectField label="Tipo de oferta" value={form.kind} onChange={value => chooseKind(value as CatalogKind)}
                    options={Object.entries(catalogKindLabels).map(([value, label]) => ({ value, label }))} />
                  <Field label="Nome" value={form.name} onChange={(value) => updateForm("name", value)} placeholder={isProperty ? "Ex: Apartamento de dois quartos" : isServiceMode ? "Ex: Consultoria de implantação" : "Ex: Kit de atendimento"} />
                  {requestedKind ? <div className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 md:col-span-2">
                    <p role="alert" className="text-sm">Ao salvar como {catalogKindLabels[requestedKind].toLocaleLowerCase("pt-BR")}, a quantidade em estoque será removida da ficha.</p>
                    <div className="flex flex-wrap gap-2">
                      <ClientActionButton type="button" onClick={() => { updateForm("kind", requestedKind); setRequestedKind(null); }}>Alterar tipo</ClientActionButton>
                      <ClientActionButton type="button" onClick={() => setRequestedKind(null)}>Manter produto</ClientActionButton>
                    </div>
                  </div> : null}
                  <Field label="Categoria" value={form.category} onChange={(value) => updateForm("category", value)} placeholder={isServiceMode ? "Ex: Atendimento" : "Ex: Acessorios"} />
                  <Field label="Preço inicial" value={form.priceFrom} onChange={(value) => updateForm("priceFrom", value)} placeholder="Ex: 49,90" inputMode="decimal" />
                  <Field label="Preço final" value={form.priceTo} onChange={(value) => updateForm("priceTo", value)} placeholder="Opcional" inputMode="decimal" />
                  <Field label="Moeda" value={form.currency} onChange={(value) => updateForm("currency", value.toUpperCase().slice(0, 3))} placeholder="BRL" />
                  <Field label="Link para comprar ou contratar" value={form.checkoutUrl} onChange={(value) => updateForm("checkoutUrl", value)} placeholder="https://..." />
                  <SelectField
                    label="Status"
                    value={form.availability}
                    onChange={(value) => updateForm("availability", value as Availability)}
                    options={[
                      { value: "active", label: "Ativo" },
                      { value: "seasonal", label: "Sazonal" },
                      { value: "paused", label: "Pausado" },
                    ]}
                  />
                  <Field label="Publico ideal" value={form.targetProfile} onChange={(value) => updateForm("targetProfile", value)} placeholder="Ex: clientes que pedem resposta rapida no WhatsApp" />
                </div>
              </FormSection>

              <FormSection icon={Sparkles} title="Argumentos para venda" description="Conteudo que vira resposta, recomendacao e apoio para o atendente.">
                <TextArea label="Descricao comercial" value={form.shortDescription} onChange={(value) => updateForm("shortDescription", value)} rows={4} placeholder="Explique o que e, para quem serve e qual resultado entrega." />
                <div className="grid gap-3 md:grid-cols-2">
                  <TextArea label="Beneficios" value={form.benefits} onChange={(value) => updateForm("benefits", value)} rows={4} placeholder="Ganhos claros, transformacao, economia, prazo, seguranca." />
                  <TextArea label="Duvidas frequentes" value={form.commonQuestions} onChange={(value) => updateForm("commonQuestions", value)} rows={4} placeholder="Perguntas comuns antes da compra." />
                  <TextArea label="Objecoes comuns" value={form.objections} onChange={(value) => updateForm("objections", value)} rows={4} placeholder="Preco, prazo, garantia, comparacao, confianca." />
                  <TextArea label="Quando recomendar" value={form.whenRecommend} onChange={(value) => updateForm("whenRecommend", value)} rows={4} placeholder="Sinais da conversa que indicam fit." />
                </div>
                <TextArea label="Quando nao recomendar" value={form.whenNotRecommend} onChange={(value) => updateForm("whenNotRecommend", value)} rows={3} placeholder="Casos sem aderencia ou que precisam de outra solucao." />
                <TextArea label="Quando chamar humano" value={form.whenHuman} onChange={(value) => updateForm("whenHuman", value)} rows={3} placeholder="Negociacao sensivel, excecoes, reclamacoes ou pedido fora do padrao." />
              </FormSection>

              <FormSection icon={BriefcaseBusiness} title="Confianca e condicoes" description="Fatos que a IA pode usar para orientar sem prometer o que nao esta combinado.">
                <div className="grid gap-3 md:grid-cols-2">
                  <TextArea label="Provas e casos" value={form.proofAndCases} onChange={(value) => updateForm("proofAndCases", value)} rows={3} placeholder="Cases autorizados, numeros verificaveis, depoimentos ou certificacoes." />
                  <TextArea label="Condicoes de pagamento" value={form.paymentConditions} onChange={(value) => updateForm("paymentConditions", value)} rows={3} placeholder="Formas, parcelas, entrada e regras comerciais realmente praticadas." />
                  <TextArea label="Suporte e SLA" value={form.supportAndSla} onChange={(value) => updateForm("supportAndSla", value)} rows={3} placeholder="Canais, horario e prazo de atendimento ou suporte." />
                </div>
              </FormSection>

              <details className="rounded-xl border border-[var(--cliente-border)] p-4">
                <summary className="cursor-pointer text-sm font-semibold">{isProperty ? "Detalhes do imóvel" : isServiceMode ? "Detalhes da contratação" : "Detalhes do produto"}</summary>
                <div className="mt-4">
                {isServiceMode ? (
                  <div className="grid gap-3 md:grid-cols-2">
                    <TextArea label={isProperty ? "Características do imóvel" : "Escopo da contratação"} value={form.serviceScope} onChange={(value) => updateForm("serviceScope", value)} rows={4} placeholder={isProperty ? "Área, quartos, vagas e localização." : "O que está incluído na contratação."} />
                    <TextArea label={isProperty ? "Itens incluídos" : "Entregas previstas"} value={form.deliverables} onChange={(value) => updateForm("deliverables", value)} rows={4} placeholder="Itens entregues, etapas ou marcos." />
                    <TextArea label={isProperty ? "Como apresentar o imóvel" : "Como apresentar a oferta"} value={form.demonstration} onChange={(value) => updateForm("demonstration", value)} rows={4} />
                    <Field label={isProperty ? "Prazo de entrega" : "Duração ou prazo"} value={form.duration} onChange={(value) => updateForm("duration", value)} />
                    <Field label={isProperty ? "Agendamento de visita" : "Agendamento"} value={form.schedulingRules} onChange={(value) => updateForm("schedulingRules", value)} />
                  </div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2">
                    <Field label="SKU ou codigo" value={form.sku} onChange={(value) => updateForm("sku", value)} placeholder="Ex: KIT-PREMIUM-01" />
                    <Field label="Estoque atual" value={form.inventoryQuantity} onChange={(value) => updateForm("inventoryQuantity", value)} placeholder="Deixe vazio para confirmar antes de prometer" inputMode="numeric" />
                    <TextArea label="Especificacoes" value={form.productSpecs} onChange={(value) => updateForm("productSpecs", value)} rows={4} placeholder="Tamanho, modelo, cor, composicao, compatibilidade." />
                    <TextArea label="Estoque, entrega e envio" value={form.stockDelivery} onChange={(value) => updateForm("stockDelivery", value)} rows={4} placeholder="Disponibilidade, prazo, retirada, frete, rastreio." />
                    <TextArea label="Garantia e troca" value={form.warranty} onChange={(value) => updateForm("warranty", value)} rows={4} placeholder="Garantia, politica de troca, cuidados e restricoes." />
                    <TextArea label="Como demonstrar" value={form.demonstration} onChange={(value) => updateForm("demonstration", value)} rows={4} placeholder="Como a IA ou atendente pode apresentar este produto." />
                  </div>
                )}
                </div>
              </details>

              <FormSection icon={UploadCloud} title="Material para conversa" description="Suba imagem, video ou documento que a IA e o time podem usar como apoio comercial.">
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
                  <div className="rounded-[22px] border border-dashed border-[color:color-mix(in_srgb,var(--cliente-primary)_28%,var(--cliente-border))] bg-[var(--cliente-primary-soft)] p-5">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <p className="text-sm font-black text-[var(--cliente-card-text)]">Arquivo principal do cadastro</p>
                        <p className="mt-2 max-w-xl text-sm leading-6 text-[var(--cliente-card-text-muted)]">
                          Imagens ate 12 MB, videos ate 64 MB e documentos ate 24 MB. Use material que ajude a fechar a venda.
                        </p>
                      </div>
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-[16px] bg-[var(--cliente-primary)] px-4 py-2.5 text-sm font-bold text-white transition hover:-translate-y-0.5 hover:bg-[var(--cliente-primary-hover)]">
                        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
                        {uploading ? "Enviando" : "Escolher arquivos"}
                        <input
                          type="file"
                          multiple
                          accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,application/pdf,text/plain,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
                          className="hidden"
                          disabled={uploading}
                          onChange={(event) => {
                            const files = Array.from(event.target.files || []);
                            void files.reduce(
                              (promise, file) => promise.then(() => handleMediaUpload(file)),
                              Promise.resolve()
                            );
                            event.target.value = "";
                          }}
                        />
                      </label>
                    </div>

                    {form.mediaItems.length ? (
                      <div className="mt-4 space-y-2">
                        {form.mediaItems.map((item, index) => (
                          <div key={`${item.mediaUrl}_${index}`} className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                            <div className="flex min-w-0 items-center gap-3">
                              <MediaThumb type={item.mediaType} />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="truncate text-sm font-bold text-[var(--cliente-card-text)]">{item.mediaTitle || "Material vinculado"}</p>
                                  {index === 0 ? <StateBadge label="principal" tone="info" /> : null}
                                </div>
                                <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                                  {mediaLabel(item.mediaType)} {mediaSizeLabel(item.mediaSize || null) ? `| ${mediaSizeLabel(item.mediaSize || null)}` : ""}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <select
                                value={item.usage || "suggest"}
                                onChange={(event) => updateMediaUsage(item.mediaUrl, event.target.value as MediaUsage)}
                                className="client-input rounded-xl border px-2.5 py-2 text-xs font-bold outline-none"
                                aria-label="Uso do material pela IA"
                              >
                                <option value="suggest">Sugerir</option>
                                <option value="auto">Pode enviar</option>
                                <option value="blocked">Interno</option>
                              </select>
                              <button
                                type="button"
                                onClick={() => removeMediaItem(item.mediaUrl)}
                                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] text-[var(--cliente-card-text-muted)] transition hover:border-rose-400/30 hover:text-rose-600"
                                aria-label="Remover material"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-3">
                    <Field label="Titulo do material" value={form.mediaTitle} onChange={(value) => updateForm("mediaTitle", value)} placeholder="Ex: catalogo 2026" />
                    <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                      <p className="text-xs font-bold text-[var(--cliente-card-text)]">Como sera usado</p>
                      <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-muted)]">
                        Marque Pode enviar para materiais comerciais seguros. Use Sugerir quando o atendente deve aprovar antes, e Interno para apoio que nao deve ir ao cliente.
                      </p>
                    </div>
                  </div>
                </div>
              </FormSection>

              <FormSection icon={CheckCircle2} title="Venda adicional" description="Ajude a operacao a sugerir o proximo melhor item.">
                <div className="grid gap-3 md:grid-cols-2">
                  <OfferRelationSelector
                    label="Upsell"
                    description="Oferta acima desta, escolhida no catalogo real."
                    offers={catalogOffers}
                    currentOfferId={docId}
                    selectedIds={form.upsellOfferIds}
                    onToggle={(offerId) => toggleOfferRelation("upsellOfferIds", offerId)}
                  />
                  <OfferRelationSelector
                    label="Cross-sell"
                    description="Complemento que faz sentido junto com esta oferta."
                    offers={catalogOffers}
                    currentOfferId={docId}
                    selectedIds={form.crossSellOfferIds}
                    onToggle={(offerId) => toggleOfferRelation("crossSellOfferIds", offerId)}
                  />
                </div>
                <p className="text-xs leading-5 text-[var(--cliente-card-text-muted)]">
                  A Cyprian so sugere uma venda adicional que esteja vinculada a uma oferta real. Nao ha recomendacao automatica por proximidade de preco ou categoria.
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  {integratedOrigin ? <dl className="text-sm"><dt className="text-xs text-[var(--cliente-card-text-soft)]">Origem</dt><dd className="mt-1 font-semibold">{integratedOrigin.label}</dd></dl>
                    : <Field label="Origem" value={form.source} onChange={(value) => updateForm("source", value)} placeholder="Ex.: cadastro manual" />}
                  <Field label="Tags extras" value={form.extraTags} onChange={(value) => updateForm("extraTags", value)} placeholder="whatsapp, recorrencia, premium" />
                </div>
              </FormSection>

              <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--cliente-border)] pt-5">
                <Link
                  href={returnHref}
                  className="inline-flex items-center justify-center gap-2 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-4 py-2.5 text-sm font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  Cancelar
                </Link>
                <ClientActionButton type="submit" tone="primary" disabled={saving || bulkCreating || Boolean(requestedKind)} className="bg-[var(--cliente-primary)] hover:bg-[var(--cliente-primary-hover)]">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {docId ? "Atualizar" : "Salvar cadastro"}
                </ClientActionButton>
              </div>
            </div>
          </PanelCard>
        </form>

        <aside className="space-y-4 xl:sticky xl:top-24 xl:self-start">
          <PanelCard tone="ai" className="p-5">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]">
                <Bot className="h-5 w-5" />
              </span>
              <CardTitle title="Previa da IA" subtitle="Quanto mais objetiva a ficha, melhor a recomendacao nas conversas." />
            </div>
            <div className="mt-5 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
              <div className="flex items-center gap-3">
                <MediaThumb type={form.mediaType} />
                <div className="min-w-0">
                  <p className="truncate text-base font-black text-[var(--cliente-card-text)]">{form.name || "Nome do item"}</p>
                  <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">
                    {[form.category || "categoria", form.targetProfile || "publico ideal"].join(" | ")}
                  </p>
                </div>
              </div>
              <p className="mt-4 line-clamp-5 text-sm leading-6 text-[var(--cliente-card-text-muted)]">
                {form.shortDescription || "A descricao comercial aparece aqui. Ela deve deixar claro o que e, para quem serve e por que comprar."}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <StateBadge label={form.kind} tone={isServiceMode ? "ai" : "success"} />
                <StateBadge label={form.mediaItems.length ? `${form.mediaItems.length} material(is)` : "sem material"} tone={form.mediaItems.length ? "info" : "warning"} />
              </div>
            </div>
          </PanelCard>

          <PanelCard className="p-5">
            <CardTitle title="Checklist" subtitle="Priorize clareza de acao, nao texto demais." />
            <div className="mt-4 space-y-2">
              <ChecklistRow checked={Boolean(form.name.trim())} label="Nome facil de reconhecer" />
              <ChecklistRow checked={Boolean(form.targetProfile.trim())} label="Publico ideal definido" />
              <ChecklistRow checked={Boolean(form.shortDescription.trim())} label="Descricao comercial objetiva" />
              <ChecklistRow checked={Boolean(form.whenRecommend.trim())} label="Sinais para recomendar" />
              <ChecklistRow checked={Boolean(form.mediaItems.length || form.mediaUrl)} label="Material de apoio anexado" />
              <ChecklistRow checked={Boolean(form.upsellOfferIds.length || form.crossSellOfferIds.length)} label="Proxima oferta configurada" />
            </div>
          </PanelCard>
        </aside>
      </section>
    </div>
  );
}

function FormSection({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: typeof Package;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[26px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 shadow-[0_16px_42px_-38px_rgba(15,23,42,0.36)] md:p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[16px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_16%,var(--cliente-border))] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]">
          <Icon className="h-4.5 w-4.5" />
        </span>
        <div>
          <h2 className="text-base font-black tracking-normal text-[var(--cliente-card-text)]">{title}</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--cliente-card-text-muted)]">{description}</p>
        </div>
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  inputMode?: "decimal" | "numeric";
}) {
  return (
    <label className="block text-xs font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      {label}
      <input
        value={value}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="client-input mt-2 w-full rounded-[16px] border px-3 py-3 text-sm font-medium normal-case tracking-normal outline-none transition focus:border-[color:color-mix(in_srgb,var(--cliente-primary)_46%,var(--cliente-border))] placeholder:text-[var(--cliente-card-text-soft)]"
      />
    </label>
  );
}

function TextArea({
  label,
  value,
  onChange,
  placeholder,
  rows = 3,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <label className="block text-xs font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      {label}
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={rows}
        placeholder={placeholder}
        className="client-input mt-2 w-full resize-y rounded-[16px] border px-3 py-3 text-sm font-medium normal-case leading-6 tracking-normal outline-none transition focus:border-[color:color-mix(in_srgb,var(--cliente-primary)_46%,var(--cliente-border))] placeholder:text-[var(--cliente-card-text-soft)]"
      />
    </label>
  );
}

function OfferRelationSelector({
  label,
  description,
  offers,
  currentOfferId,
  selectedIds,
  onToggle,
}: {
  label: string;
  description: string;
  offers: CatalogDoc[];
  currentOfferId: string;
  selectedIds: string[];
  onToggle: (offerId: string) => void;
}) {
  const candidates = offers.filter((offer) => offer.id !== currentOfferId && offer.productName && offer.availability !== "paused");
  return (
    <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-muted)]">{description}</p>
      {candidates.length ? (
        <div className="mt-3 max-h-44 space-y-1.5 overflow-y-auto pr-1">
          {candidates.map((offer) => {
            const selected = selectedIds.includes(offer.id);
            return (
              <label key={offer.id} className="flex cursor-pointer items-center gap-2 rounded-xl px-2 py-2 text-sm transition hover:bg-[var(--cliente-surface-hover)]">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => onToggle(offer.id)}
                  className="h-4 w-4 rounded border-[var(--cliente-border)] text-[var(--cliente-primary)]"
                />
                <span className="min-w-0 flex-1 truncate font-semibold text-[var(--cliente-card-text)]">{offer.productName}</span>
                {typeof offer.priceFrom === "number" ? <span className="text-[11px] text-[var(--cliente-card-text-soft)]">{offer.currency || "BRL"} {offer.priceFrom}</span> : null}
              </label>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-[var(--cliente-border)] px-3 py-2 text-xs leading-5 text-[var(--cliente-card-text-muted)]">
          Cadastre outra oferta ativa para criar um vinculo comercial real.
        </p>
      )}
    </div>
  );
}

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  const id = useId();
  return (
    <div className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="client-input mt-2 w-full rounded-[16px] border px-3 py-3 text-sm font-medium normal-case tracking-normal outline-none transition focus:border-[color:color-mix(in_srgb,var(--cliente-primary)_46%,var(--cliente-border))]"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function MediaThumb({ type }: { type: MediaType | "" }) {
  const Icon = type === "image" ? ImageIcon : type === "video" ? Video : type === "document" ? FileText : PlayCircle;
  return (
    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_16%,var(--cliente-border))] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]">
      <Icon className="h-5 w-5" />
    </span>
  );
}

function ChecklistRow({ checked, label }: { checked: boolean; label: string }) {
  return (
    <div className="flex items-center gap-3 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2.5">
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
          checked
            ? "border-[color:color-mix(in_srgb,var(--cliente-success)_28%,transparent)] bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]"
            : "border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-soft)]"
        }`}
      >
        <CheckCircle2 className="h-3.5 w-3.5" />
      </span>
      <p className="text-sm font-semibold text-[var(--cliente-card-text-muted)]">{label}</p>
    </div>
  );
}
