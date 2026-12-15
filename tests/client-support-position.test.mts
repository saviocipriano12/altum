import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { chromium, type Browser } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

let browser: Browser;
let helperSource: string;
before(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const bundle = await build({ absWorkingDir: root, stdin: { resolveDir: root, contents: 'import {observeSupportLauncherPosition} from "./lib/client-support-position";window.__startHelpPosition=observeSupportLauncherPosition;' }, bundle: true, write: false, format: "iife" });
  helperSource = bundle.outputFiles[0].text;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); });

for (const viewport of [{ width: 1366, height: 738 }, { width: 390, height: 844 }]) {
  test("help stays outside a changing inbox composer at width " + viewport.width, async () => {
    const page = await browser.newPage({ viewport });
    try {
      const css = (await readFile(new URL("../app/cliente/components/cliente-support-widget.module.css", import.meta.url), "utf8"))
        .replaceAll(":global(body:has(textarea:focus,input:focus))", "body:has(textarea:focus,input:focus)");
      const composer = '<form class="inbox-chat-composer"><textarea aria-label="Mensagem"></textarea><button id="send">Enviar mensagem</button></form>';
      const fixtureCss = [
        "body { margin: 0; }",
        ".inbox-workspace { position: fixed; inset: 0; }",
        ".inbox-chat-composer { position: absolute; left: 40%; right: 16px; bottom: 0; height: 150px; margin: 0; }",
        "#send { position: absolute; right: 0; bottom: 16px; width: 100px; height: 48px; }",
        "@media(max-width:700px) { .inbox-chat-composer { left: 0; } }",
      ].join("\n");
      await page.setContent("<style>" + css + fixtureCss + '</style><div class="inbox-workspace">' + composer +
        '</div><button class="launcher" data-help-launcher><span>Ajuda</span></button>');
      const initiallyOverlaps = await page.evaluate(() => {
        const help = document.querySelector("[data-help-launcher]")!.getBoundingClientRect();
        const send = document.querySelector("#send")!.getBoundingClientRect();
        return help.left < send.right && help.right > send.left && help.top < send.bottom && help.bottom > send.top;
      });
      if (viewport.width >= 1024) assert.equal(initiallyOverlaps, true, "fixture reproduces the desktop collision");

      await page.addScriptTag({ content: helperSource });
      await page.evaluate("window.__stopHelpPosition = window.__startHelpPosition(document.querySelector('[data-help-launcher]'))");
      const waitUntilClear = async () => {
        try {
          await page.waitForFunction(() => {
            const help = document.querySelector("[data-help-launcher]")!.getBoundingClientRect();
            const composer = document.querySelector(".inbox-chat-composer")!.getBoundingClientRect();
            return help.bottom <= composer.top - 8 && help.top >= 0;
          }, undefined, { timeout: 10000 });
        } catch (error) {
          const bounds = await page.evaluate(() => {
            const help = document.querySelector<HTMLElement>("[data-help-launcher]")!;
            const composer = document.querySelector(".inbox-chat-composer")!;
            return { help: help.getBoundingClientRect().toJSON(), composer: composer.getBoundingClientRect().toJSON(),
              offset: help.style.getPropertyValue("--support-composer-offset"), bottom: getComputedStyle(help).bottom };
          });
          throw new Error("Help overlaps the composer: " + JSON.stringify(bounds), { cause: error });
        }
      };
      await waitUntilClear();
      assert.equal(await page.locator("[data-help-launcher]").isVisible(), true);

      await page.locator(".inbox-chat-composer").evaluate(element => { (element as HTMLElement).style.height = "300px"; });
      await waitUntilClear();
      await page.setViewportSize({ width: viewport.width, height: 560 });
      await waitUntilClear();

      await page.locator(".inbox-chat-composer").evaluate(element => element.remove());
      await page.waitForFunction(() => !document.querySelector<HTMLElement>("[data-help-launcher]")!.style.getPropertyValue("--support-composer-offset"));
      await page.locator(".inbox-workspace").evaluate((element, markup) => { element.innerHTML = markup; }, composer);
      await waitUntilClear();

      await page.evaluate("window.__stopHelpPosition()");
      assert.equal(await page.locator("[data-help-launcher]").evaluate(element =>
        (element as HTMLElement).style.getPropertyValue("--support-composer-offset")), "");
    } finally {
      await page.close();
    }
  });
}
