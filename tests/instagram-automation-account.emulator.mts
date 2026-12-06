import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb } = await import("../app/lib/server/firebase-admin");
const { listInstagramAutomationMedia, saveTenantSocialAutomationConfig, handleMetaSocialEvent, SocialRuleAccountError } = await import("../lib/server/social/service");

test("Instagram rules cannot move to another account or acquire media from a fallback profile", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = "qa_instagram_rule_" + suffix;
  const ref = adminDb.collection("social_automations").doc(tenantId);
  const a = { channelId: "alpha_" + suffix, accountId: "profile_a" };
  const b = { channelId: "beta_" + suffix, accountId: "profile_b" };
  const outsider = { channelId: "outside_" + suffix, accountId: "profile_c" };
  const channel = (id: string) => adminDb.collection("tenant_channels").doc(id);
  const legacy = { id: "legacy", name: "Regra antiga", enabled: true, mediaIds: [], keywords: ["antiga"], message: "Corpo existente", privateReply: false };
  const rule = { ...legacy, id: "scoped", name: "Preço", mediaIds: ["post-loja"], keywords: ["preço"],
    privateReply: true, instagramAccount: b };
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "graph.facebook.com") {
      assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
      return originalFetch(input, init);
    }
    assert.ok(url.pathname.endsWith("/profile_b/media"));
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer token-profile_b");
    calls.push(url.pathname);
    return Response.json({ data: [{ id: "post-loja", caption: "Publicação da Loja" }] });
  };
  const save = (commentRules: unknown[]) => saveTenantSocialAutomationConfig({
    tenantId, actorId: "qa", actorName: "Teste", body: {
      enabled: true, commentAutoReply: false, activeHours: { timezone: "UTC", start: "00:00", end: "00:00" }, commentRules,
    },
  });

  try {
    await Promise.all([a, b, outsider].map(account => channel(account.channelId).set({
      tenantId: account === outsider ? "outside_" + suffix : tenantId,
      type: "instagram", provider: "instagram", status: "active", connectionStatus: "ready",
      accessToken: "token-" + account.accountId, externalAccountId: account.accountId,
    })));
    await save([legacy, rule]);
    assert.deepEqual((await ref.get()).get("commentRules")[1].instagramAccount, b);
    const alpha = { id: a.channelId, tenantId, type: "instagram" as const, provider: "instagram",
      accessToken: "token-profile_a", externalAccountId: a.accountId };
    const ignored = await handleMetaSocialEvent({
      tenantId, channel: alpha, event: {
        eventId: suffix + "_comment_a", eventType: "comment", channelType: "instagram", entryId: a.accountId,
        actorId: suffix + "_buyer", actorName: "Cliente", actorUsername: "", text: "Quero saber o preço",
        commentId: suffix + "_comment_a", postId: "post-loja", timestamp: null, field: "comments",
      },
    });
    assert.equal(ignored.status, "processed");
    assert.equal((await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).get()).size, 0);

    await assert.rejects(save([legacy, { ...rule, instagramAccount: undefined }]), SocialRuleAccountError);
    await assert.rejects(save([legacy, { ...rule, instagramAccount: a }]), SocialRuleAccountError);
    await assert.rejects(save([legacy, rule, { ...rule, id: "foreign", instagramAccount: outsider }]), SocialRuleAccountError);
    assert.equal((await listInstagramAutomationMedia(tenantId, b.channelId, b.accountId))[0].id, "post-loja");
    await assert.rejects(listInstagramAutomationMedia(tenantId, b.channelId, a.accountId), SocialRuleAccountError);
    await assert.rejects(listInstagramAutomationMedia(tenantId, outsider.channelId), SocialRuleAccountError);
    await channel(b.channelId).update({ connectionStatus: "revoked" });
    await assert.rejects(listInstagramAutomationMedia(tenantId, b.channelId, b.accountId), SocialRuleAccountError);
    await assert.rejects(save([legacy, rule, { ...rule, id: "second" }]), SocialRuleAccountError);
    await save([legacy, { ...rule, enabled: false }]);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await Promise.allSettled([ref.delete(), ...[a, b, outsider].map(account => channel(account.channelId).delete())]);
    for (const collection of ["leads", "chats", "messages", "social_automation_logs", "social_automation_contacts",
      "contact_profiles", "lead_identities", "contact_identity_aliases", "jobs", "audit_logs", "tenant_usage_monthly"]) {
      const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
      await Promise.all(rows.docs.map(row => adminDb.recursiveDelete(row.ref)));
    }
    await adminDb.terminate();
  }
});
