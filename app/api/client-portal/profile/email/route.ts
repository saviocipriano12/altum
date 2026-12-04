import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import { requireFirebaseUser, SelfServiceAuthError } from "@/lib/server/self-service-auth";

export async function POST(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    const account = await adminAuth.getUser(actor.uid);
    if (!account.email || !account.emailVerified || account.disabled || actor.email !== account.email) {
      return NextResponse.json({ error: "Entre com o e-mail confirmado para atualizar seus dados." }, { status: 409 });
    }
    const email = account.email;
    await adminDb.runTransaction(async (transaction) => {
      const userRef = adminDb.collection("users").doc(actor.uid);
      const legacyRef = adminDb.collection("client_portal_users").doc(actor.uid);
      const memberQuery = adminDb.collection("tenant_users").where("userId", "==", actor.uid);
      const [user, legacy, memberships] = await Promise.all([
        transaction.get(userRef), transaction.get(legacyRef), transaction.get(memberQuery),
      ]);
      const updatedAt = FieldValue.serverTimestamp();
      if (user.exists && user.get("email") !== email) transaction.update(user.ref, { email, updatedAt });
      if (legacy.exists && legacy.get("email") !== email) transaction.update(legacy.ref, { email, updatedAt });
      for (const member of memberships.docs) {
        if (member.get("status") !== "blocked" && member.get("email") !== email) {
          transaction.update(member.ref, { email, updatedAt });
        }
      }
    });
    return NextResponse.json({ email }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Falha ao sincronizar e-mail da conta:", error instanceof Error ? error.name : "erro inesperado");
    return NextResponse.json({ error: "Não foi possível atualizar os dados da equipe agora." }, { status: 500 });
  }
}
