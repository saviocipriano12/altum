import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processChatOutboundJobs } from "@/lib/server/chat-outbound";
import { processOutboundCampaignJobs } from "@/lib/server/outbound-campaigns";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "Agendador de mensagens indisponível." }, { status: 503 });

  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(req.headers.get("authorization") || "");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const [campaigns, messages] = await Promise.allSettled([
    processOutboundCampaignJobs({ limit: 3, dueOnly: true }),
    processChatOutboundJobs({ limit: 5 }),
  ]);
  if (campaigns.status === "rejected") console.error("Falha ao recuperar campanhas agendadas:",
    campaigns.reason instanceof Error ? campaigns.reason.name : "erro inesperado");
  if (messages.status === "rejected") console.error("Falha ao recuperar mensagens pendentes:",
    messages.reason instanceof Error ? messages.reason.name : "erro inesperado");

  const ok = campaigns.status === "fulfilled" && messages.status === "fulfilled";
  return NextResponse.json({ ok,
    campaignBatches: campaigns.status === "fulfilled" ? campaigns.value.processed : null,
    messages: messages.status === "fulfilled" ? messages.value.processed : null,
  }, { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } });
}
