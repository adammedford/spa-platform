// Item 5 of #1900: the effect on hot reload, in both modes, with a signed-in page.
//   node q5-hot.mjs [scenario ...]
// Report-only over a dev server: a module edit and a stylesheet edit, whether each reached the page
// in place, whether a typed input and the session survived, and what the cell saw meanwhile.
// Enforced over a dev server is here as a contrast only. Enforced over a build has no socket: the
// bundler rebuilds in watch mode and the page changes when it is reloaded.
import fs from "node:fs";
import path from "node:path";
import { startRelay, routingProxy, launch, newContext, watch, settle, sleep, violations, probes, cellMark, cellSince, brief,
  startVite, startWebpack, startWatchBuild, stopAll, save, phase, signIn, APP, APP_HOST, ENGINE_NAMES, PORTS, FX } from "./lib.mjs";
import { startFront } from "./front.mjs";

const allowed = { RIG_ALLOWED: APP_HOST };
const socket = { ...allowed, RIG_WS_URL: "auto://0.0.0.0:0/ws" };
const SCENARIOS = {
  "vite-dev-report-only": { dev: () => startVite(allowed), port: PORTS.vite, mode: "report-only" },
  "webpack-dev-report-only, socket on the page's origin": { dev: () => startWebpack("dev-default", socket), port: PORTS.webpack, mode: "report-only" },
  "webpack-dev-report-only, socket on the page's origin, historyApiFallback": { dev: () => startWebpack("dev-default", { ...socket, RIG_HISTORY: "1" }), port: PORTS.webpack, mode: "report-only" },
  "webpack-dev-report-only, socket setting at its default": { dev: () => startWebpack("dev-default", allowed), port: PORTS.webpack, mode: "report-only" },
  "vite-dev-enforced (contrast)": { dev: () => startVite(allowed), port: PORTS.vite, mode: "enforce" },
  "webpack-dev-enforced, socket on the page's origin (contrast)": { dev: () => startWebpack("dev-default", socket), port: PORTS.webpack, mode: "enforce" },
  "vite-build-enforced, vite build --watch": { watch: () => startWatchBuild("vite", "dist-vite-watch"), root: "dist-vite-watch", rebuilt: /built in/g, mode: "enforce" },
  "webpack-build-enforced, webpack --watch": { watch: () => startWatchBuild("webpack", "dist-webpack-watch"), root: "dist-webpack-watch", rebuilt: /compiled (successfully|with)/g, mode: "enforce" },
};
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
const hotJs = path.join(FX, "src/hot.js");
const hotCss = path.join(FX, "src/hot.css");
const original = { js: fs.readFileSync(hotJs, "utf8"), css: fs.readFileSync(hotCss, "utf8") };
const restore = () => { fs.writeFileSync(hotJs, original.js); fs.writeFileSync(hotCss, original.css); };
process.on("exit", restore);

const read = (page) => page.evaluate(() => ({
  hotText: document.querySelector("#hot")?.textContent ?? null,
  hotCss: (() => { const el = document.querySelector("#p-hot-css"); return el ? getComputedStyle(el).color : null; })(),
  loadId: window.__rigLoadId ?? null,
  draft: document.querySelector("#draft")?.value ?? null,
})).catch(() => ({ unreadable: true }));
async function until(page, test, ms = 8000) {
  const end = Date.now() + ms;
  let state;
  do { state = await read(page); if (test(state)) return { state, held: true }; await sleep(200); } while (Date.now() < end);
  return { state, held: false };
}

const relay = await startRelay();
const proxyPort = await routingProxy();
const out = {};
for (const name of names) {
  const scenario = SCENARIOS[name];
  out[name] = {};
  restore();
  const server = scenario.dev ? await scenario.dev() : await scenario.watch();
  const serve = scenario.dev ? { kind: "dev", port: scenario.port } : { kind: "dir", root: path.join(FX, scenario.root) };
  for (const engine of ENGINE_NAMES) {
    const record = (out[name][engine] = {});
    restore();
    await sleep(scenario.dev ? 1200 : 2500);
    const front = await startFront({ cell: relay.cell, serve, mode: scenario.mode, quiet: true });
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, "load", async () => {
        const response = await page.goto(APP + "/", { waitUntil: "load" });
        const results = await probes(page, 8000);
        return { documentStatus: response.status(), fixtureRan: typeof results !== "string", cssApplied: typeof results === "string" ? null : results.cssImport };
      });
      if (record.load?.fixtureRan) {
        await phase(record, "signIn", async () => {
          const landed = await signIn(page, context, "/work?tab=1");
          const ranAgain = typeof (await probes(page, 8000)) !== "string";
          if (ranAgain) return { landed, theDeepLinkLoadedTheApp: true };
          // The dev server did not answer the deep link with the app: say what it answered, and go on from the root.
          const shown = await page.evaluate(() => document.body.innerText.trim().slice(0, 60));
          const response = await page.goto(APP + "/", { waitUntil: "load" });
          await probes(page, 8000);
          return { landed, theDeepLinkLoadedTheApp: false, theDeepLinkShowed: shown, wentOnFromTheRoot: response.status() };
        });
      }
      const before = await read(page);
      await page.fill("#draft", "typed before the edit").catch(() => {});
      const mark = await cellMark();
      const seenFrom = front.seen.length;
      if (scenario.dev) {
        await phase(record, "moduleEdit", async () => {
          fs.writeFileSync(hotJs, original.js.replace("hot-v1", "hot-v2"));
          const got = await until(page, (state) => state.hotText === "hot-v2");
          return !got.held ? "did not reach the page" : got.state.loadId === before.loadId ? "applied in place" : "applied by a full reload";
        });
        const mid = await read(page);
        await phase(record, "styleEdit", async () => {
          fs.writeFileSync(hotCss, original.css.replace("20, 20, 20", "21, 21, 21"));
          const got = await until(page, (state) => state.hotCss === "rgb(21, 21, 21)");
          return !got.held ? "did not reach the page" : got.state.loadId === mid.loadId ? "applied in place" : "applied by a full reload";
        });
      } else {
        await phase(record, "moduleEdit", async () => {
          const builds = (server.output.match(scenario.rebuilt) ?? []).length;
          const started = Date.now();
          fs.writeFileSync(hotJs, original.js.replace("hot-v1", "hot-v2"));
          while ((server.output.match(scenario.rebuilt) ?? []).length === builds && Date.now() - started < 30000) await sleep(100);
          const rebuiltAfterMs = Date.now() - started;
          await sleep(1500);
          const untouched = await read(page);
          const response = await page.reload({ waitUntil: "load" });
          await probes(page, 8000);
          const after = await read(page);
          return {
            rebuiltWithinMs: Math.ceil(rebuiltAfterMs / 100) * 100,
            beforeAReload: untouched.hotText === "hot-v1" ? "the page still shows the old module" : "the page changed without a reload",
            afterAReload: after.hotText === "hot-v2" ? "the page shows the new module" : `the page shows ${after.hotText}`,
            reloadStatus: response.status(),
            aNewPageInstance: after.loadId !== before.loadId,
          };
        });
      }
      const after = await read(page);
      record.after = {
        typedInputKept: after.draft === "typed before the edit",
        stillSignedIn: await page.evaluate(() => window.rig.session()).then((user) => Boolean(user && user.members), () => "unreadable"),
        cellSawDuringTheEdits: (await cellSince(mark)).filter((exchange) => exchange.path !== "/bff/session").map(brief),
        sessionReadsDuringTheEdits: (await cellSince(mark)).filter((exchange) => exchange.path === "/bff/session").length,
        whatTheFrontServedForTheEdits: [...new Set(front.seen.slice(seenFrom).map((entry) => `${entry.path.replace(/[A-Za-z0-9_-]{8,}\.hot-update/, "<hash>.hot-update").replace(/-[A-Za-z0-9_-]{8}\./, "-<hash>.").replace(/\.[a-f0-9]{16,20}\./, ".<hash>.").replace(/^\/[a-f0-9]{16,20}\./, "/<hash>.")} -> ${entry.status}`))].slice(0, 12),
      };
      record.sockets = log.sockets.map((entry) => ({ ...entry }));
      record.upgradesAtTheFront = front.upgrades.map((upgrade) => ({ path: upgrade.path, queryKeys: upgrade.queryKeys, host: upgrade.host, cookieNames: upgrade.cookieNames, answer: upgrade.answer }));
      record.violationKinds = await violations(page);
      record.pageErrors = log.errors.slice(0, 4);
      record.consoleLines = log.console.length;
    } finally { await browser.close(); await front.close(); }
    console.log(`${name} / ${engine}: load ran=${record.load?.fixtureRan} css=${record.load?.cssApplied}; module ${JSON.stringify(record.moduleEdit)}; style ${JSON.stringify(record.styleEdit ?? "-")}; input kept=${record.after?.typedInputKept} signed in=${record.after?.stillSignedIn}; cell saw ${record.after?.cellSawDuringTheEdits.length} other requests`);
  }
  restore();
  await stopAll();
}
await relay.down();
save(`q5-hot${process.argv.slice(2).length ? "-partial" : ""}.json`, out);
process.exit(0);
