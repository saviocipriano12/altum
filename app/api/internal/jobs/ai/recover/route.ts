import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runAiWorkerPass } from "@/lib/server/ai/worker-pass";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "Agendador de IA indisponível." }, { status: 503 });

  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(req.headers.get("authorization") || "");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    // The scheduler runs frequently; process one bounded batch even if a backlog builds up.
    return NextResponse.json(await runAiWorkerPass({ limit: 10 }));
  } catch (error) {
    console.error("Falha na recuperação agendada da fila de IA:", error instanceof Error ? error.name : "unknown_error");
    return NextResponse.json({ error: "Falha ao recuperar a fila de IA." }, { status: 500 });
  }
}
