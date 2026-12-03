import "server-only";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";

export class CurrentUserAuthorityError extends Error {
  constructor() { super("Acesso do usuario indisponivel."); }
}

/** Membership cannot override the current global profile or Auth account. */
export async function assertCurrentUserAuthority(userId: string) {
  if (!userId || userId !== userId.trim() || userId.includes("/")) throw new CurrentUserAuthorityError();
  const profile = await adminDb.collection("users").doc(userId).get();
  if (!profile.exists || profile.data()?.status === "blocked") throw new CurrentUserAuthorityError();
  try {
    const account = await adminAuth.getUser(userId);
    if (account.disabled) throw new CurrentUserAuthorityError();
  } catch (error) {
    if (error instanceof CurrentUserAuthorityError ||
      (typeof error === "object" && error && "code" in error && error.code === "auth/user-not-found")) {
      throw new CurrentUserAuthorityError();
    }
    throw error;
  }
  return profile;
}
