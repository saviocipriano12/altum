import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { prepareAppointmentNotice } from "@/lib/server/crm/appointment-notice";
import { TenantAccessError } from "@/lib/server/tenant";

export async function GET(req: Request, { params }: { params: Promise<{ tenantId: string; appointmentId: string }> }) {
  try {
    const [user, { tenantId, appointmentId }] = await Promise.all([requireRequestUser(req), params]);
    const query = new URL(req.url).searchParams;
    const chatId = commercialRecordId(query.get("chatId"));
    if (!chatId || !commercialRecordId(appointmentId) || !commercialRecordId(tenantId)) {
      return NextResponse.json({ error: "O compromisso ou a conversa é inválido." }, { status: 400 });
    }

    const current = await prepareAppointmentNotice({tenantId, chatId, appointmentId, userId: user.uid,
      reviewedCustomerRevision: query.get("reviewedCustomerRevision")});
    const headers = { "Cache-Control": "private, no-store" };
    if (!current) return NextResponse.json({ error: "O aviso não está disponível nesta conversa. Confira o compromisso na Agenda." }, { status: 409, headers });
    if (current.customerReview) return NextResponse.json({ error: "Confira as novas respostas antes de preparar o aviso.",
      customerReview: current.customerReview, appointmentId, chatId, noticeKind: current.noticeKind }, { status: 409, headers });
    return NextResponse.json({ chatId, appointmentId, draft: current.draft, proof: current.proof, noticeKind: current.noticeKind }, { headers });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("Erro ao preparar confirmação de reunião:", error);
    return NextResponse.json({ error: "Não foi possível preparar o aviso agora." }, { status: 500 });
  }
}
