"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Camera, ImagePlus } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientePersonalAvatar, useClientePersonalProfile } from "@/app/cliente/painel/components/cliente-personal-profile";
import {
  CLIENT_AVATAR_EDGE,
  CLIENT_AVATAR_SOURCE_MAX,
  CLIENT_PROFILE_NAME_MAX,
  normalizePersonalName,
  type ClientPersonalProfile,
} from "@/lib/client-personal-profile";
import styles from "./account.module.css";

type PhotoChoice = "keep" | "replace" | "remove";
type EditMode = "name" | "photo";
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold disabled:opacity-60";
const outlineClass = `${buttonClass} border border-[var(--cliente-border)] hover:bg-[var(--cliente-surface-hover)]`;
const rangeClass = "h-7 w-full accent-[var(--cliente-selection)]";
const roleLabels: Partial<Record<string, string>> = {
  client_owner: "Responsável pela empresa", client_admin: "Administrador",
  client_agent: "Atendente", client_viewer: "Somente leitura",
};

function renderCrop(canvas: HTMLCanvasElement, image: HTMLImageElement, zoom: number, horizontal: number, vertical: number) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const edge = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
  const x = (image.naturalWidth - edge) * horizontal / 100;
  const y = (image.naturalHeight - edge) * vertical / 100;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, CLIENT_AVATAR_EDGE, CLIENT_AVATAR_EDGE);
  context.drawImage(image, x, y, edge, edge, 0, 0, CLIENT_AVATAR_EDGE, CLIENT_AVATAR_EDGE);
}

function cropBlob(canvas: HTMLCanvasElement | null) {
  return new Promise<Blob>((resolve, reject) => {
    if (!canvas) return reject(new Error("Escolha a foto novamente."));
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Não foi possível preparar a foto."));
    }, "image/jpeg", 0.88);
  });
}

function ProfileForm({ initialProfile, mode, onSaved, onCancel }: {
  initialProfile: ClientPersonalProfile;
  mode: EditMode;
  onSaved: (profile: ClientPersonalProfile, reloaded?: boolean) => void;
  onCancel: () => void;
}) {
  const { endpoint } = useClientePersonalProfile();
  const [base] = useState(initialProfile);
  const [name, setName] = useState(base.name);
  const [photoChoice, setPhotoChoice] = useState<PhotoChoice>("keep");
  const [source, setSource] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [horizontal, setHorizontal] = useState(50);
  const [vertical, setVertical] = useState(50);
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [checkedProfile, setCheckedProfile] = useState<ClientPersonalProfile | null>(null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<ClientPersonalProfile | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inFlight = useRef(false);
  const selected = useRef(0);
  const profileCheck = useRef<AbortController | null>(null);
  const cleanName = normalizePersonalName(name);
  const editingPhoto = mode === "photo";
  const dirty = editingPhoto ? photoChoice !== "keep" : cleanName !== base.name;
  const title = editingPhoto ? "Foto de perfil" : "Editar nome";

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    (editingPhoto ? chooseButton.current : nameInput.current)?.focus();
    return () => element?.close();
  }, [editingPhoto]);

  useEffect(() => {
    if (canvas.current && source && photoChoice === "replace") renderCrop(canvas.current, source, zoom, horizontal, vertical);
  }, [horizontal, photoChoice, source, vertical, zoom]);

  useEffect(() => () => { selected.current += 1; profileCheck.current?.abort(); }, []);

  useEffect(() => {
    if (!dirty && !unconfirmed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, unconfirmed]);

  async function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const selection = ++selected.current;
    setError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > CLIENT_AVATAR_SOURCE_MAX || !file.size) {
      setPreparing(false);
      setError("Escolha uma foto JPG, PNG ou WebP de até 12 MB.");
      return;
    }
    setPreparing(true);
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (selected.current !== selection) return;
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 60_000_000) {
        setError("Escolha uma imagem com até 60 megapixels.");
        return;
      }
      setSource(image);
      setZoom(1);
      setHorizontal(50);
      setVertical(50);
      setPhotoChoice("replace");
    } catch {
      if (selected.current === selection) setError("Não foi possível abrir a foto escolhida.");
    } finally {
      URL.revokeObjectURL(url);
      if (selected.current === selection) setPreparing(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || preparing || !dirty || conflict) return;
    if (!cleanName) { setError("Informe um nome válido."); return; }
    inFlight.current = true;
    setSaving(true);
    setError("");
    setCheckedProfile(null);
    try {
      const form = new FormData();
      form.set("name", cleanName);
      form.set("revision", String(base.revision));
      form.set("photoOperation", photoChoice);
      if (photoChoice === "replace") form.set("photo", await cropBlob(canvas.current), "perfil.jpg");
      const response = await authedFetch(endpoint, { method: "PATCH", body: form, signal: AbortSignal.timeout(20_000) });
      const result = await response.json();
      if (response.status === 409 && result.profile) {
        setConflict(result.profile);
        setCheckedProfile(result.profile);
        setUnconfirmed(false);
        setError("Seu perfil mudou em outra aba ou aparelho. Confira a versão atual antes de salvar de novo.");
        return;
      }
      if (!response.ok) {
        if (response.status >= 500 || response.status === 408) setUnconfirmed(true);
        setError(result.error || "Não foi possível salvar seu perfil.");
        return;
      }
      onSaved(result as ClientPersonalProfile);
    } catch {
      setUnconfirmed(true);
      setError("Não conseguimos confirmar o salvamento. Suas alterações continuam aqui. Confira o perfil salvo antes de continuar.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function checkSavedProfile() {
    if (inFlight.current) return;
    const controller = new AbortController();
    profileCheck.current = controller; inFlight.current = true;
    setChecking(true); setError("");
    try {
      const response = await authedFetch(endpoint, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
      if (!response.ok) throw new Error("Perfil indisponível");
      const current = await response.json() as ClientPersonalProfile;
      if (controller.signal.aborted) return;
      if (normalizePersonalName(current.name) !== current.name || !Number.isSafeInteger(current.revision) || current.revision < base.revision ||
          current.avatar !== null && (typeof current.avatar !== "string" || !current.avatar.startsWith("data:image/webp;base64,"))) throw new Error("Perfil inválido");
      // Confirm the desired state only when it can be compared exactly. A new
      // photo is normalized on the server and must be reviewed visually.
      if (current.revision > base.revision && (!editingPhoto && current.name === cleanName || editingPhoto && photoChoice === "remove" && current.avatar === null)) {
        onSaved(current, true); return;
      }
      setCheckedProfile(current);
      if (current.revision !== base.revision) {
        setConflict(current); setUnconfirmed(false);
        setError("O perfil salvo é diferente da versão que você abriu. Confira os dados abaixo antes de continuar.");
      }
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível conferir o perfil salvo. Suas alterações continuam aqui. Tente conferir novamente.");
    } finally {
      if (profileCheck.current === controller) { profileCheck.current = null; inFlight.current = false; }
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  function cancelEdit() {
    if (inFlight.current && !profileCheck.current) return;
    const question = unconfirmed ? "O salvamento está sem confirmação. A alteração pode já ter sido salva. Fechar a edição?" : "Descartar as alterações no perfil?";
    if ((!dirty && !unconfirmed) || window.confirm(question)) { profileCheck.current?.abort(); onCancel(); }
  }

  return <dialog ref={dialog} aria-labelledby="profile-editor-title" onCancel={(event) => { event.preventDefault(); cancelEdit(); }}
    className="m-auto max-h-[100dvh] w-full max-w-xl overflow-y-auto border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] text-[var(--cliente-text)] shadow-xl backdrop:bg-slate-950/50 max-sm:h-[100dvh] sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:rounded-2xl sm:p-6">
    <h3 id="profile-editor-title" className="text-lg font-semibold">{title}</h3>
    <form className="mt-4 grid gap-4" onSubmit={save}>
    {!editingPhoto && <label className="grid gap-1 text-sm font-medium">
      Nome
      <input ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" maxLength={CLIENT_PROFILE_NAME_MAX}
        required disabled={saving || checking} className="min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base" />
    </label>}
    {editingPhoto && <fieldset aria-labelledby="profile-editor-title" disabled={saving || checking} className="grid gap-3">
      {photoChoice === "replace" ? (
        <div className="grid items-center gap-4 rounded-xl bg-[var(--cliente-panel-soft)] p-3 sm:grid-cols-[minmax(0,10rem)_1fr]">
          <canvas ref={canvas} width={CLIENT_AVATAR_EDGE} height={CLIENT_AVATAR_EDGE}
            role="img" aria-label="Prévia do recorte da sua foto" className="mx-auto aspect-square w-36 rounded-full border border-[var(--cliente-border)] sm:mx-0" />
          <div className="grid gap-2">
            <label className="grid text-sm">Zoom da foto<input className={rangeClass} type="range" min="1" max="3" step="0.05" value={zoom} onChange={(event) => setZoom(Number(event.target.value))} /></label>
            <label className="grid text-sm">Posição horizontal<input className={rangeClass} type="range" min="0" max="100" value={horizontal} onChange={(event) => setHorizontal(Number(event.target.value))} /></label>
            <label className="grid text-sm">Posição vertical<input className={rangeClass} type="range" min="0" max="100" value={vertical} onChange={(event) => setVertical(Number(event.target.value))} /></label>
          </div>
        </div>
      ) : (
        <ClientePersonalAvatar name={base.name} image={photoChoice === "remove" ? null : base.avatar} size="large" />
      )}
      <input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void choosePhoto(event)} />
      <input ref={cameraInput} type="file" accept="image/jpeg,image/png,image/webp" capture="user" hidden onChange={(event) => void choosePhoto(event)} />
      {preparing && <p role="status" className="text-sm">Preparando prévia…</p>}
      <div className="flex flex-wrap gap-2">
        <button ref={chooseButton} type="button" className={outlineClass} onClick={() => photoInput.current?.click()}>
          <ImagePlus size={16} aria-hidden="true" /> {photoChoice === "replace" ? "Escolher outra foto" : "Escolher foto"}
        </button>
        <button type="button" className={`${outlineClass} sm:hidden`} onClick={() => cameraInput.current?.click()}>
          <Camera size={16} aria-hidden="true" /> Tirar foto
        </button>
        {base.avatar && photoChoice === "keep" && <button type="button" className={outlineClass} onClick={() => setPhotoChoice("remove")} disabled={preparing}>Remover foto</button>}
        {photoChoice !== "keep" && <button type="button" className={outlineClass} onClick={() => setPhotoChoice("keep")} disabled={preparing}>Desfazer alteração da foto</button>}
      </div>
    </fieldset>}
    {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
    {unconfirmed && !conflict && <button type="button" disabled={saving || checking} className={`${outlineClass} justify-self-start`} onClick={() => void checkSavedProfile()}>
      {checking ? "Conferindo perfil…" : "Conferir perfil salvo"}
    </button>}
    {checkedProfile && <section aria-labelledby="profile-saved-title" className="grid gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3">
      <h4 id="profile-saved-title" className="text-sm font-semibold">Perfil salvo na conta</h4>
      <div className="flex min-w-0 items-center gap-3"><ClientePersonalAvatar name={checkedProfile.name} image={checkedProfile.avatar} size="large" />
        <p className="min-w-0 break-words text-sm">{checkedProfile.name}</p></div>
      <p className="text-sm text-[var(--cliente-text-muted)]">{conflict ? "Confira esta versão antes de carregar os dados."
        : "Este é o perfil salvo no momento. Suas alterações continuam no formulário."}</p>
    </section>}
    {conflict && <button type="button" className={`${outlineClass} justify-self-start`} onClick={() => {
      if (window.confirm("Carregar o perfil atualizado e descartar as alterações desta edição?")) onSaved(conflict, true);
    }}>Carregar perfil atualizado</button>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={!dirty || !cleanName || saving || checking || preparing || Boolean(conflict)} className={`${buttonClass} bg-[var(--cliente-primary)] text-[var(--cliente-on-primary)] hover:bg-[var(--cliente-primary-hover)]`}>
        {saving ? "Salvando…" : editingPhoto ? "Salvar foto" : "Salvar nome"}
      </button>
      <button type="button" disabled={saving} onClick={cancelEdit} className={outlineClass}>Cancelar edição</button>
    </div>
    </form>
  </dialog>;
}

export function EditProfile() {
  const { tenant } = useClienteTenant();
  const { profile, error, retry, setProfile } = useClientePersonalProfile();
  const [editing, setEditing] = useState<EditMode | null>(null);
  const [result, setResult] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const workspace = tenant?.tenantName || tenant?.clientName;
  const role = tenant?.tenantRole ? roleLabels[tenant.tenantRole] : undefined;
  const name = profile?.name || tenant?.userName || "Usuário";

  useLayoutEffect(() => {
    if (editing || !editButton.current) return;
    const button = editButton.current;
    editButton.current = null;
    button.focus({ preventScroll: true });
  }, [editing]);

  function closeEditor() {
    setEditing(null);
  }

  function edit(mode: EditMode, button: HTMLButtonElement) {
    editButton.current = button;
    setResult("");
    setEditing(mode);
  }

  return <div className={styles.profile}>
      <div className={styles.profileIdentity}>
        <ClientePersonalAvatar name={name} image={profile?.avatar ?? null} size="large" />
        <p className={styles.profileName}>{name}</p>
      </div>
      {workspace || role ? <dl className={styles.fields}>
        {workspace ? <div><dt>Empresa</dt><dd>{workspace}</dd></div> : null}
        {role ? <div><dt>Seu acesso</dt><dd>{role}</dd></div> : null}
      </dl> : null}
      {profile ? <div className={styles.actions}>
        <button type="button" aria-haspopup="dialog" className={outlineClass} onClick={event => edit("name", event.currentTarget)}>Editar nome</button>
        <button type="button" aria-haspopup="dialog" className={outlineClass} onClick={event => edit("photo", event.currentTarget)}>Trocar foto</button>
      </div> : error ? <div className="text-sm"><p role="status">Não foi possível abrir a edição do perfil.</p>
          <button type="button" onClick={retry} className={`${outlineClass} mt-2`}>Tentar novamente</button>
        </div> : <p role="status" className="text-sm">Carregando opções do perfil…</p>}
      {result && <p role="status" className="text-sm">{result}</p>}
    {editing && profile && (
      <ProfileForm initialProfile={profile} mode={editing} onCancel={closeEditor} onSaved={(updated, reloaded) => {
        setResult(reloaded ? "Dados do perfil recarregados." : "Perfil atualizado.");
        setProfile(updated);
        closeEditor();
      }} />
    )}
  </div>;
}
