import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { BUSINESS_ASK_PATH } from "../lib/client-business-chat.ts";
import { getTenantModuleForClientPath } from "../lib/tenant-entitlements.ts";

const require = createRequire(import.meta.url);
const { default: nextConfig } = require("../next.config.ts") as typeof import("../next.config.ts");

const origin = "https://cyprian.invalid";

test("old business chat links keep the selected workspace and filters on the Cyprian route", async () => {
  const query = "?tenantId=empresa-a&filtro=abertas";
  const response = await unstable_getResponseFromNextConfig({
    url: `${origin}/cliente/painel/perguntar-altum${query}`,
    nextConfig,
  });
  assert.equal(response.status, 308);
  const location = new URL(response.headers.get("location")!, origin);
  assert.equal(location.pathname, BUSINESS_ASK_PATH);
  assert.equal(location.search, query);
  assert.equal(getTenantModuleForClientPath(location.pathname), "ai");
  assert.equal(getTenantModuleForClientPath("/cliente/painel/perguntar-altum"), "ai");
});

test("older shared card URLs resolve to the current Cyprian artwork", async () => {
  const response = await unstable_getResponseFromNextConfig({ url: `${origin}/images/altum-social-card.png`, nextConfig });
  assert.equal(new URL(response.headers.get("x-middleware-rewrite")!, origin).pathname, "/images/cyprian-social-card.png");
  const image = readFileSync(new URL("../public/images/cyprian-social-card.png", import.meta.url));
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
});

test("installable icons load at their declared sizes and keep the same application ID", () => {
  const root = new URL("../public/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("site.webmanifest", root), "utf8"));
  assert.equal(manifest.short_name, "Cyprian");
  assert.equal(manifest.id, "/cliente/painel");
  assert.equal(manifest.theme_color, "#f7f6f4");
  for (const icon of manifest.icons as Array<{ src: string; sizes: string }>) {
    const [width, height] = icon.sizes.split("x").map(Number);
    const png = readFileSync(new URL(icon.src.slice(1), root));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
  }
  const ico = readFileSync(new URL("../app/favicon.ico", import.meta.url));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) > 0);
});
