import test from "node:test";
import assert from "node:assert/strict";
import { collectInboxNewMessageIds, inboxUnreadCount, updateInboxNewMessageNotice } from "../lib/inbox-new-messages.ts";

test("newer pages count unique additions without counting status edits or repeated pages", () => {
  const pending = collectInboxNewMessageIds(["a", "b"], ["b", "c", "c", "d"], [], false);
  assert.deepEqual(pending, ["c", "d"]);
  assert.deepEqual(collectInboxNewMessageIds(["a", "b", "c", "d"], ["c", "d"], pending, false), pending);
});

test("bursts accumulate while reading history and empty polls preserve the notice", () => {
  const pending = collectInboxNewMessageIds(["a"], ["b"], [], false);
  assert.deepEqual(collectInboxNewMessageIds(["a", "b"], ["c"], pending, false), ["b", "c"]);
  assert.deepEqual(collectInboxNewMessageIds(["a", "b"], [], pending, false), ["b"]);
});

test("following the latest messages clears pending arrivals instead of showing a redundant notice", () => {
  assert.deepEqual(collectInboxNewMessageIds(["a"], ["b"], ["previous"], true), []);
});

test("an empty baseline does not count existing messages or invalid IDs as new", () => {
  assert.deepEqual(collectInboxNewMessageIds(["same-id"], ["same-id"], [], false), []);
  assert.deepEqual(collectInboxNewMessageIds(["a"], ["", "b"], [], false), ["b"]);
});

test("queue shows only valid unread message counts", () => {
  for (const value of [undefined, null, "", "3", -1, 0.5, Infinity, NaN]) assert.equal(inboxUnreadCount(value), 0);
  assert.equal(inboxUnreadCount(0), 0);
  assert.equal(inboxUnreadCount(1), 1);
  assert.equal(inboxUnreadCount(100), 100);
});

test("arrivals do not carry counts across conversations, count history, or resurrect removed messages", () => {
  const old = { scope: "A", ids: ["a1", "a2"] };
  const baseline = [{ id: "b1", createdAt: 100 }];
  const incoming = [{ id: "history", createdAt: 80 }, { id: "b1", createdAt: 100 },
    { id: "b2", createdAt: 150 }, { id: "b3", createdAt: 160 }];
  const notice = updateInboxNewMessageNotice(old, {
    scope: "B", baseline, incoming, removed: new Set(["b3"]), followingLatest: false,
  });
  assert.deepEqual(notice, { scope: "B", ids: ["b2"] });
  assert.deepEqual(updateInboxNewMessageNotice(notice, {
    scope: "B", baseline: [...baseline, incoming[2]], incoming: [], removed: new Set(["b2"]), followingLatest: false,
  }).ids, []);
  assert.deepEqual(updateInboxNewMessageNotice(old, {
    scope: "B", baseline: [], incoming, removed: new Set(), followingLatest: false,
  }).ids, []);
});
