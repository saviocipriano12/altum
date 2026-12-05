import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTenantSocialAutomationConfig } from "../lib/server/social/config.ts";
import { ambiguousCommentRules, canUseSocialChannel, mergeSocialPolicyEdits, needsCommentPriorityReview,
  newCommentOverlaps, overlappingCommentRules, socialDeliveryLabel, socialLogDate, socialLogState,
  type SocialCommentRule } from "../lib/social-response-policy.ts";

const first: SocialCommentRule = { id: "general", name: "Catálogo", enabled: true, mediaIds: [], keywords: ["preço"],
  message: "Envie o catálogo", privateReply: true };
const later: SocialCommentRule = { ...first, id: "specific", name: "Preço do vídeo", mediaIds: ["post-one"],
  keywords: ["qual o preco"], privateReply: false };

test("priority follows saved order even when the later rule is more specific", () => {
  assert.deepEqual(overlappingCommentRules([first, later]), [{ first, later, fullyCovered: true }]);
  const narrower: SocialCommentRule = { ...first, mediaIds: ["post-two"] };
  assert.deepEqual(overlappingCommentRules([narrower, later]), []);
  const differentText: SocialCommentRule = { ...later, keywords: ["catálogo"] };
  assert.deepEqual(overlappingCommentRules([first, differentText]), [{ first, later: differentText, fullyCovered: false }]);
});

test("activating a conflicting rule or a paused policy asks for review", () => {
  const baseline = normalizeTenantSocialAutomationConfig("test", { enabled: true, commentRules: [first] });
  const newPolicy = { ...baseline, commentRules: [...baseline.commentRules, later] };
  assert.equal(newCommentOverlaps(baseline, newPolicy).length, 1);
  assert.equal(newCommentOverlaps(newPolicy, { ...newPolicy, dmAutoReply: false }).length, 0);
  assert.equal(newCommentOverlaps({ ...newPolicy, enabled: false }, newPolicy).length, 1);
  assert.equal(needsCommentPriorityReview(newPolicy, { ...newPolicy, enabled: false }), false);
  assert.equal(ambiguousCommentRules([{ ...first, enabled: false }, { ...later, id: first.id }]), true);
  assert.equal(ambiguousCommentRules([first, later]), false);
});

test("saving policy edits preserves the current rule list and detects conflicts on changed fields", () => {
  const baseline = normalizeTenantSocialAutomationConfig("test", { enabled: true, commentRules: [first] });
  const latest = { ...baseline, commentRules: [...baseline.commentRules, later] };
  const edited = mergeSocialPolicyEdits(baseline, latest, { dmAutoReply: false });
  assert.deepEqual(edited?.commentRules, latest.commentRules);
  assert.equal(edited?.dmAutoReply, false);
  assert.equal(mergeSocialPolicyEdits(baseline, { ...latest, commentPrompt: "Outra edição" },
    { commentPrompt: "Minha edição" }), null);
});

test("visible delivery mode is sourced from the accepted action and intake has its own label", () => {
  assert.equal(socialDeliveryLabel({ id: "a", eventType: "comment", acceptedReply: { mode: "public_comment" } }), "Resposta pública");
  assert.equal(socialDeliveryLabel({ id: "b", eventType: "comment", acceptedReply: { mode: "private_comment" } }), "Resposta privada ao comentário");
  assert.equal(socialDeliveryLabel({ id: "c", eventType: "comment", status: "sent", responseText: "Entrega antiga" }), "");
  assert.equal(socialLogState({ id: "d", eventType: "dm", status: "processed" }).label, "Encaminhada à IA");
  assert.notEqual(socialLogDate({ _seconds: 1796400000, _nanoseconds: 0 }), "Horário indisponível");
  assert.equal(canUseSocialChannel({ id: "new", type: "instagram", status: "active", inboundReady: true, outboundReady: true }), false);
});
