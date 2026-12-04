import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import {
  requireFirebaseUser,
  SelfServiceAuthError,
} from "@/lib/server/self-service-auth";

export async function POST(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    if (!actor.email_verified) {
      return NextResponse.json(
        { error: "O e-mail ainda nao foi confirmado.", code: "email_not_verified" },
        { status: 409 }
      );
    }

    const user = adminDb.collection("users").doc(actor.uid);
    const email = actor.email || null;
    await adminDb.runTransaction(async transaction => {
      const profile = await transaction.get(user);
      if (profile.get("emailVerified") === true && profile.get("verifiedEmailAddress") === email) return;
      transaction.set(user, {
        emailVerified: true,
        verifiedEmailAddress: email,
        emailVerifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      transaction.set(adminDb.collection("audit_logs").doc(), {
        type: "self_service_email_verified",
        actorId: actor.uid,
        actorEmail: email,
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("Falha ao sincronizar verificacao de e-mail:", error);
    return NextResponse.json({ error: "Nao foi possivel confirmar o e-mail agora." }, { status: 500 });
  }
}
