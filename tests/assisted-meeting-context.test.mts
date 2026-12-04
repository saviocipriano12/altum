import assert from "node:assert/strict";
import test from "node:test";
import { assistedMeetingContext, validMeetingUrl } from "../lib/assisted-meeting-context";

const linked = { appointmentId: "agenda-b", leadId: "client-a", title: "", meetingUrl: null };
const appointment = {
  id: "agenda-b", leadId: "client-b", title: "Reunião de B", status: "confirmed", meetingUrl: "https://meet.jit.si/cyprian-b",
};

test("a linked appointment determines the customer, title and base call link", () => {
  const context = assistedMeetingContext(linked, appointment);
  assert.equal(context.leadId, "client-b");
  assert.equal(context.title, "Reunião de B");
  assert.equal(context.safeUrl, appointment.meetingUrl);
  assert.equal(context.canComplete, true);
});

test("missing and unlinked appointments cannot reuse a previous customer", () => {
  const missing = assistedMeetingContext(linked, { ...appointment, id: "agenda-a" });
  assert.equal(missing.unavailable, true);
  assert.equal(missing.leadId, null);
  assert.equal(missing.safeUrl, null);
  assert.equal(assistedMeetingContext(linked, { ...appointment, leadId: null }).leadId, null);
});

test("manual meetings support their selected customer and a cleared call link", () => {
  assert.equal(assistedMeetingContext({ ...linked, appointmentId: "" }, appointment).leadId, "client-a");
  assert.equal(assistedMeetingContext({ ...linked, meetingUrl: "" }, appointment).safeUrl, null);
});

test("cancelled and no-show commitments are excluded and completed ones cannot be completed again", () => {
  for (const status of ["canceled", "no_show"]) {
    const context = assistedMeetingContext(linked, { ...appointment, status });
    assert.equal(context.excluded, true);
    assert.equal(context.canComplete, false);
  }
  assert.equal(assistedMeetingContext(linked, { ...appointment, status: "completed" }).canComplete, false);
});

test("call links require an absolute HTTP(S) URL without credentials", () => {
  assert.equal(validMeetingUrl(" https://zoom.us/j/123?pwd=example "), "https://zoom.us/j/123?pwd=example");
  for (const value of ["", "zoom.us/j/123", "https:example.com", "ftp://meet.example", "https://jane:pass@example.com", "https://"] ) {
    assert.equal(validMeetingUrl(value), null);
  }
});
