import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { ROUTING_CHANNELS, ROUTING_SCENARIOS, type RoutingChannel, type RoutingDraft, type RoutingScenario } from "@/lib/inbox-routing-preview";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { previewInboundAssignment } from "@/lib/server/tenant-routing";

const noStore = { "Cache-Control": "no-store" };
const ruleFlags = ["autoAssignOnInbound", "prioritizeHighPriority", "preferOnlineAgents", "strictChannelRouting",
  "fallbackToAnyAgent", "businessHoursOnly"] as const;

function readDraft(value: unknown): RoutingDraft | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.assignmentMode !== "manual" && row.assignmentMode !== "round_robin" && row.assignmentMode !== "least_loaded") return null;
  if (typeof row.defaultTeam !== "string" || row.defaultTeam.length > 80 || ruleFlags.some(key => typeof row[key] !== "boolean")) return null;
  return {
    assignmentMode: row.assignmentMode, defaultTeam: row.defaultTeam,
    autoAssignOnInbound: row.autoAssignOnInbound === true,
    prioritizeHighPriority: row.prioritizeHighPriority === true,
    preferOnlineAgents: row.preferOnlineAgents === true,
    strictChannelRouting: row.strictChannelRouting === true,
    fallbackToAnyAgent: row.fallbackToAnyAgent === true,
    businessHoursOnly: row.businessHoursOnly === true,
  };
}

export async function POST(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const [user, { tenantId }] = await Promise.all([requireRequestUser(req), context.params]);
    const membership = await assertTenantAccess(user.uid, tenantId);
    assertTenantCapability(membership, "manage_settings");
    await assertTenantModule(tenantId, "inbox");
    const body = await req.json().catch(() => null);
    const draft = readDraft(body?.draft);
    if (!draft || typeof body.channel !== "string" || !Object.hasOwn(ROUTING_CHANNELS, body.channel) ||
        typeof body.scenario !== "string" || !Object.hasOwn(ROUTING_SCENARIOS, body.scenario)) {
      return NextResponse.json({ error: "Revise a regra e selecione um cenário para simular." }, { status: 400, headers: noStore });
    }
    const preview = await previewInboundAssignment(tenantId, draft, body.channel as RoutingChannel, body.scenario as RoutingScenario);
    return NextResponse.json(preview, { headers: noStore });
  } catch (error) {
    if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code },
        { status: error instanceof RouteAuthError ? error.status : 403, headers: noStore });
    }
    console.error("Erro ao simular distribuição de conversas:", error);
    return NextResponse.json({ error: "Não foi possível calcular a distribuição. Tente novamente." }, { status: 500, headers: noStore });
  }
}
