import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { deliverSubscriptionReceipts } from "@/lib/server/subscription-notifications";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "Agendamento indisponível." }, { status: 503 });
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(req.headers.get("authorization") || "");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }
  try {
    return NextResponse.json(await deliverSubscriptionReceipts(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Falha ao processar comprovantes da assinatura:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json({ error: "Falha ao processar comprovantes." }, { status: 500 });
  }
}
