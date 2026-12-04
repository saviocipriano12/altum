import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import sharp from "sharp";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import {
  CLIENT_AVATAR_EDGE,
  CLIENT_AVATAR_UPLOAD_MAX,
  normalizePersonalName,
  type ClientPersonalProfile,
} from "@/lib/client-personal-profile";

export const runtime = "nodejs";
const MAX_BODY_BYTES = CLIENT_AVATAR_UPLOAD_MAX + 24 * 1024;
const HEADERS = { "Cache-Control": "private, no-store" };
const AVATAR_PREFIX = "data:image/webp;base64,";

class InvalidProfileError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function profileData(data: FirebaseFirestore.DocumentData | undefined, fallback: string): ClientPersonalProfile {
  return {
    name: normalizePersonalName(data?.name) || fallback,
    avatar: typeof data?.avatar === "string" && data.avatar.startsWith(AVATAR_PREFIX) ? data.avatar : null,
    revision: typeof data?.revision === "number" ? data.revision : 0,
  };
}

async function readBoundedForm(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data;")) {
    throw new InvalidProfileError("Formato de envio inválido.", 415);
  }
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY_BYTES) {
    throw new InvalidProfileError("A foto ficou grande demais.", 413);
  }
  if (!req.body) throw new InvalidProfileError("Os dados do perfil não foram enviados.");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new InvalidProfileError("A foto ficou grande demais.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
  } catch {
    throw new InvalidProfileError("Os dados do perfil não puderam ser lidos.");
  }
}

async function readAvatar(form: FormData): Promise<string | null | undefined> {
  const operation = form.get("photoOperation");
  const photo = form.get("photo");
  if (operation === "keep" && !photo) return undefined;
  if (operation === "remove" && !photo) return null;
  if (operation !== "replace" || !(photo instanceof File) || !photo.size || photo.size > CLIENT_AVATAR_UPLOAD_MAX) {
    throw new InvalidProfileError("Escolha uma foto válida.");
  }

  try {
    const image = sharp(Buffer.from(await photo.arrayBuffer()), { limitInputPixels: 1_048_576, failOn: "warning" });
    const { format, pages } = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(format || "") || (pages && pages > 1)) {
      throw new Error("Formato de imagem inválido");
    }
    const thumbnail = await image.autoOrient().resize(CLIENT_AVATAR_EDGE, CLIENT_AVATAR_EDGE, { fit: "cover" })
      .webp({ quality: 82 }).toBuffer();
    return AVATAR_PREFIX + thumbnail.toString("base64");
  } catch {
    throw new InvalidProfileError("Não conseguimos ler a imagem. Tente outra foto em JPG, PNG ou WebP.");
  }
}

function profileError(error: unknown) {
  if (error instanceof PortalAuthError || error instanceof InvalidProfileError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers: HEADERS });
  }
  console.error("Falha ao acessar perfil pessoal:", error instanceof Error ? error.name : "erro inesperado");
  return NextResponse.json({ error: "Não foi possível acessar seu perfil agora. Tente novamente." }, { status: 500, headers: HEADERS });
}

export async function GET(req: Request) {
  try {
    const tenantId = new URL(req.url).searchParams.get("tenantId") || undefined;
    const user = await requirePortalRequestUser(req, { tenantId });
    const profile = await adminDb.collection("client_personal_profiles").doc(user.uid).get();
    return NextResponse.json(profileData(profile.data(), user.name), { headers: HEADERS });
  } catch (error) {
    return profileError(error);
  }
}

export async function PATCH(req: Request) {
  try {
    const tenantId = new URL(req.url).searchParams.get("tenantId") || undefined;
    const user = await requirePortalRequestUser(req, { tenantId });
    const form = await readBoundedForm(req);
    const name = normalizePersonalName(form.get("name"));
    const rawRevision = form.get("revision");
    const revision = typeof rawRevision === "string" && /^\d+$/.test(rawRevision) ? Number(rawRevision) : NaN;
    if (!name) throw new InvalidProfileError("Informe um nome válido com até 100 caracteres.");
    if (!Number.isSafeInteger(revision)) throw new InvalidProfileError("Abra o perfil novamente para atualizar seus dados.");
    const avatar = await readAvatar(form);

    const profileRef = adminDb.collection("client_personal_profiles").doc(user.uid);
    const userRef = adminDb.collection("users").doc(user.uid);
    const legacyRef = adminDb.collection("client_portal_users").doc(user.uid);
    const membershipQuery = adminDb.collection("tenant_users").where("userId", "==", user.uid);

    const result = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(profileRef);
      const previous = profileData(snapshot.data(), user.name);
      const nextAvatar = avatar === undefined ? previous.avatar : avatar;
      if (name === previous.name && nextAvatar === previous.avatar) return { profile: previous, conflict: false };
      if (revision !== previous.revision) return { profile: previous, conflict: true };

      if (name !== previous.name) {
        const [globalUser, legacy, memberships] = await Promise.all([
          transaction.get(userRef),
          transaction.get(legacyRef),
          transaction.get(membershipQuery),
        ]);
        const updatedAt = FieldValue.serverTimestamp();
        if (globalUser.exists) transaction.update(userRef, { name, clientProfileName: name, updatedAt });
        if (legacy.exists) transaction.update(legacyRef, { name, updatedAt });
        for (const membership of memberships.docs) {
          if (membership.get("status") !== "blocked") transaction.update(membership.ref, { name, updatedAt });
        }
      }

      const profile = { name, avatar: nextAvatar, revision: revision + 1 };
      transaction.set(profileRef, { ...profile, updatedAt: FieldValue.serverTimestamp() });
      return { profile, conflict: false };
    });

    return result.conflict
      ? NextResponse.json({ error: "Seu perfil foi atualizado em outro lugar.", profile: result.profile }, { status: 409, headers: HEADERS })
      : NextResponse.json(result.profile, { headers: HEADERS });
  } catch (error) {
    return profileError(error);
  }
}
