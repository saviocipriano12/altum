import test from "node:test";
import assert from "node:assert/strict";
import { InboxRecordingGate, acquireInboxRecordingStream, inboxMicrophoneError, releaseInboxRecorder,
  watchInboxRecordingInterruptions } from "../lib/inbox-recording.ts";

test("a pending permission or active recording excludes a second microphone request", () => {
  const gate = new InboxRecordingGate();
  const first = gate.begin()!;
  assert.equal(gate.begin(), null);
  gate.finish(first);
  assert.notEqual(gate.begin(), null);
});

test("cancel invalidates late callbacks even when no recorder exists yet", () => {
  const gate = new InboxRecordingGate();
  const first = gate.begin()!;
  gate.invalidate();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isLatest(first), false);
});

test("stale completion cannot unlock a newer microphone request", () => {
  const gate = new InboxRecordingGate();
  const first = gate.begin()!; gate.invalidate();
  const second = gate.begin()!;
  gate.finish(first);
  assert.equal(gate.isCurrent(second), true);
  assert.equal(gate.begin(), null);
});

test("late permission after cancel or unmount stops every returned track", async () => {
  const gate = new InboxRecordingGate();
  const token = gate.begin()!;
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => stopped++ }, { stop: () => stopped++ }] };
  let release!: (value: typeof stream) => void;
  const pending = acquireInboxRecordingStream(gate, token, () => new Promise<typeof stream>(resolve => { release = resolve; }));
  gate.invalidate();
  release(stream);
  assert.equal(await pending, null);
  assert.equal(stopped, 2);
});

test("current permission returns its stream without stopping live tracks", async () => {
  const gate = new InboxRecordingGate();
  const token = gate.begin()!;
  let stopped = false;
  const stream = { getTracks: () => [{ stop: () => { stopped = true; } }] };
  assert.equal(await acquireInboxRecordingStream(gate, token, async () => stream), stream);
  assert.equal(stopped, false);
});

test("permission failure is propagated without making the gate accept stale completion", async () => {
  const gate = new InboxRecordingGate();
  const token = gate.begin()!;
  await assert.rejects(acquireInboxRecordingStream(gate, token, async () => { throw new Error("permission denied"); }), /permission denied/);
  gate.finish(token);
  assert.equal(gate.isLatest(token), true);
  const next = gate.begin()!;
  assert.equal(gate.isLatest(token), false);
  assert.equal(gate.isCurrent(next), true);
});

test("finishing or abandoning a recorder clears callbacks and stops tracks even if stop fails", () => {
  let tracks = 0;
  const recorder = {
    state: "recording" as const,
    onstop: () => { throw new Error("unexpected stop callback"); },
    ondataavailable: () => { throw new Error("unexpected data callback"); },
    onerror: () => { throw new Error("unexpected error callback"); },
    stop: () => { throw new Error("recorder already stopping"); },
    stream: { getTracks: () => [{ stop: () => { tracks++; } }, { stop: () => { tracks++; } }] } as unknown as MediaStream,
  };
  releaseInboxRecorder(recorder);
  assert.equal(recorder.onstop, null);
  assert.equal(recorder.ondataavailable, null);
  assert.equal(recorder.onerror, null);
  assert.equal(tracks, 2);
});

test("microphone permission, missing hardware and busy devices give different recovery paths", () => {
  assert.match(inboxMicrophoneError(new DOMException("", "NotAllowedError")), /configurações do site/);
  assert.match(inboxMicrophoneError(new DOMException("", "NotFoundError")), /Conecte um microfone/);
  assert.match(inboxMicrophoneError(new DOMException("", "NotReadableError")), /outros aplicativos/);
});

test("leaving the page or losing microphone input stops the current recording with its own reason", () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const track = new EventTarget();
  const reasons: string[] = [];
  const cleanup = watchInboxRecordingInterruptions(page, [track], reason => reasons.push(reason));
  page.dispatchEvent(new Event("visibilitychange"));
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  track.dispatchEvent(new Event("mute"));
  track.dispatchEvent(new Event("ended"));
  cleanup();
  track.dispatchEvent(new Event("mute"));
  page.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(reasons, ["background", "microphone", "microphone"]);
});
