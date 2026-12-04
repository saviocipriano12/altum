import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, runInContext } from "node:vm";

const trackerSource = readFileSync(new URL("../public/altum-tracker.js", import.meta.url), "utf8");

function installTracker(mode: "required" | "implicit" = "required") {
  const events: Array<{ collector: string; body: string }> = [];
  const clicks: Array<(event: { target: { closest(): unknown } }) => void> = [];
  const window: { Cyprian?: { consent(value: string): void; decorateCheckout(href: string): string }; Altum?: unknown } = {};
  const localStorage = new Map<string, string>();
  const sessionStorage = new Map<string, string>();
  const storage = (data: Map<string, string>) => ({
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const location = new URL("https://customer.invalid/shop?utm_source=newsletter");
  const currentScript = {
    src: "https://cyprian.invalid/cyprian-tracker.js",
    getAttribute: (key: string) => key === "data-key" ? "qa-public-12345678" : mode,
  };
  const context = createContext({
    URL, URLSearchParams, window, location, navigator: {},
    document: {
      currentScript,
      referrer: "",
      title: "Loja QA",
      addEventListener: (_: string, handler: typeof clicks[number]) => clicks.push(handler),
    },
    localStorage: storage(localStorage),
    sessionStorage: storage(sessionStorage),
    fetch: async (collector: string, { body }: { body: string }) => { events.push({ collector, body }); },
  });
  function install() {
    runInContext(trackerSource, context);
  }
  function click(input: Record<string, string>) {
    const attrs = new Map(Object.entries(input));
    const target = {
      textContent: "Checkout de teste",
      getAttribute: (key: string) => attrs.get(key),
      hasAttribute: (key: string) => attrs.has(key),
      setAttribute: (key: string, value: string) => attrs.set(key, value),
    };
    for (const handler of clicks) handler({ target: { closest: () => target } });
    return attrs.get("href")!;
  }
  return { window, install, click, currentScript, events, localStorage, clicks };
}

test("old and new snippets share a single tracker, page view and consent state", () => {
  const fixture = installTracker("implicit");
  fixture.currentScript.src = "https://cyprian.invalid/altum-tracker.js";
  fixture.install();
  fixture.currentScript.src = "https://cyprian.invalid/cyprian-tracker.js";
  fixture.install();
  assert.ok(fixture.window.Cyprian);
  assert.equal(fixture.window.Cyprian, fixture.window.Altum);
  assert.equal(fixture.clicks.length, 1);
  assert.equal(fixture.events.length, 1);
  assert.equal(fixture.events[0].collector, "https://cyprian.invalid/api/growth/collect");
  assert.equal(JSON.parse(fixture.events[0].body).event.name, "page_view");
});

test("both attribute names preserve attribution only after the required consent", () => {
  const fixture = installTracker();
  const href = "https://checkout.invalid/pay?currency=BRL";
  fixture.install();
  assert.equal(fixture.click({ href, "data-cyprian-checkout": "" }), href);
  assert.equal(fixture.window.Cyprian?.decorateCheckout(href), href);
  assert.equal(fixture.localStorage.size, 0);
  assert.equal(fixture.events.length, 0);
  fixture.window.Cyprian?.consent("granted");
  const oldCheckout = new URL(fixture.click({ href, "data-altum-checkout": "" }));
  const newCheckout = new URL(fixture.click({ href, "data-cyprian-checkout": "", "data-cyprian-event": "checkout_started" }));
  assert.ok(oldCheckout.searchParams.get("altum_vid"));
  assert.equal(oldCheckout.searchParams.get("altum_vid"), newCheckout.searchParams.get("altum_vid"));
  assert.equal(oldCheckout.searchParams.get("altum_sid"), newCheckout.searchParams.get("altum_sid"));
  assert.equal(newCheckout.searchParams.get("utm_source"), "newsletter");
  assert.equal(newCheckout.searchParams.get("currency"), "BRL");
  assert.deepEqual(fixture.events.map(({ body }) => JSON.parse(body).event.name), ["page_view", "checkout_started"]);
  fixture.window.Cyprian?.consent("denied");
  assert.equal(fixture.click({ href, "data-altum-checkout": "", "data-altum-event": "checkout_started" }), href);
  assert.equal(fixture.events.length, 2);
});
