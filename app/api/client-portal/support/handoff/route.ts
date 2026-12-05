import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import { redactSupportText, SUPPORT_HANDOFF_LIMIT, type SupportHandoffReceipt } from "@/lib/client-support";
import { readSupportJson } from "@/lib/server/client-support-request";
import { assertPublicRateLimit, PublicRateLimitError } from "@/lib/server/public-abuse";

export const runtime = "nodejs";
const HEADERS = { "Cache-Control": "private, no-store" };

export async function POST(req: Request) {
  try {
    const tenantId = new URL(req.url).searchParams.get("tenantId")?.trim();
    if (!tenantId) return NextResponse.json({ error: "Selecione a empresa para continuar." }, { status: 400, headers: HEADERS });
    const user = await requirePortalRequestUser(req, { tenantId });
    const input = await readSupportJson(req, 8_192) as { summary?: unknown } | null;
    const summary = typeof input?.summary === "string" ? redactSupportText(input.summary.trim()) : "";
    if (!summary || summary.length > SUPPORT_HANDOFF_LIMIT) {
      return NextResponse.json({ error: "Escreva um resumo de até 1.200 caracteres." }, { status: 400, headers: HEADERS });
    }
    const id = createHash("sha256").update(JSON.stringify([user.tenantId, user.uid, summary])).digest("hex");
    const document = adminDb.collection("client_support_requests").doc(id);
    const previous = await document.get();
    const saved = previous.data()?.receipt as SupportHandoffReceipt | undefined;
    // The same prepared summary can be reopened or retried without creating another request.
    if (saved) return NextResponse.json(saved, { headers: HEADERS });
    await assertPublicRateLimit(req, { scope: "client-support-handoff", subject: user.uid, limit: 10, windowMs: 300_000 });

    const reference = "CY-" + id.slice(0, 12).toUpperCase();
    const receipt: SupportHandoffReceipt = {
      reference,
      message: `Olá, preciso de ajuda com a Cyprian.\nProtocolo ${reference}\nEmpresa: ${user.tenantName}\n\n${summary}`,
    };
    const result = await adminDb.runTransaction(async (transaction) => {
      const existing = (await transaction.get(document)).data()?.receipt as SupportHandoffReceipt | undefined;
      if (existing) return existing;
      transaction.create(document, {
        tenantId: user.tenantId, userId: user.uid, reference, receipt,
        status: "prepared", createdAt: FieldValue.serverTimestamp(),
      });
      return receipt;
    });
    return NextResponse.json(result, { headers: HEADERS });
  } catch (error) {
    if (error instanceof PortalAuthError || error instanceof PublicRateLimitError) {
      const status = error instanceof PortalAuthError ? error.status : 429;
      const headers = error instanceof PublicRateLimitError ? { ...HEADERS, "Retry-After": String(error.retryAfterSeconds) } : HEADERS;
      return NextResponse.json({ error: error.message }, { status, headers });
    }
    console.error("Falha ao preparar atendimento da Cyprian:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json({ error: "Não foi possível preparar o atendimento agora." }, { status: 500, headers: HEADERS });
  }
}
