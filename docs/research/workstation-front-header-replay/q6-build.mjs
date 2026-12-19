// Item 6 of #1900: the enforced build mode. The front serves a build output directory in place of the
// dev server, lays the replayed set with the policy enforced, and still sends the gateway's paths on
// to the cell. From the built document: a deep link, sign-in, API calls, logout. Then a relative base
// path failing, and one contrast: the same build under a policy the front computed without the
// identity provider's origin, which is the one source a team cannot compute.
//   node q6-build.mjs
import { startRelay, routingProxy, launch, newContext, watch, setOn, settle, sleep, grouped, violations, probes, cellMark, cellSince, brief,
  build, stopAll, save, phase, signIn, cookieShapes, APP, ENGINE_NAMES } from "./lib.mjs";
import { startFront } from "./front.mjs";

const relay = await startRelay();
const proxyPort = await routingProxy();
const out = { flow: {}, relativeBase: {}, computedWithoutProvider: {} };
const BUILDS = { vite: () => build("vite", "dist-vite"), webpack: () => build("webpack", "dist-webpack") };

for (const [bundler, make] of Object.entries(BUILDS)) {
  const root = make();
  out.flow[bundler] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.flow[bundler][engine] = {});
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root }, mode: "enforce", quiet: true });
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, "coldDeepLink", async () => {
        const mark = await cellMark();
        const got = await setOn(await page.goto(APP + "/orders/42?tab=notes", { waitUntil: "load" }));
        const results = await probes(page);
        await settle(page, 800);
        return {
          documentStatus: got.status, laid: Object.keys(got.set), url: new URL(page.url()).pathname + new URL(page.url()).search,
          spaSawFirst: await page.evaluate(() => window.rigLog),
          probesNotTrue: typeof results === "string" ? results : Object.fromEntries(Object.entries(results).filter(([, value]) => value !== true)),
          violationEvents: await violations(page),
          cellSaw: (await cellSince(mark)).map(brief),
          frontServed: front.seen.filter((entry) => entry.status !== 200 || entry.served === "index.html").map((entry) => `${entry.path} -> ${entry.status} ${entry.served}`),
        };
      });
      await phase(record, "pathsTheFrontAnswersItself", async () => ({
        missingWithExtension: await page.evaluate(() => window.rig.raw("/nope.js")),
        pathWithoutExtension: await page.evaluate(() => window.rig.raw("/orders/43", { headers: { Accept: "text/html" } })),
      }));
      await phase(record, "signIn", async () => {
        const mark = await cellMark();
        const landed = await signIn(page, context, "/orders/42?tab=notes#line-3");
        await probes(page);
        return { landed, spaSawFirst: await page.evaluate(() => window.rigLog), cookies: await cookieShapes(context), cellSaw: (await cellSince(mark)).map(brief) };
      });
      await phase(record, "calls", async () => {
        const mark = await cellMark();
        return {
          session: await page.evaluate(() => window.rig.session()),
          get: await page.evaluate(() => window.rig.get("/api/orders/whoami")),
          post: await page.evaluate(() => window.rig.send("/api/echo/anything", "POST")),
          postWithoutToken: await page.evaluate(() => window.rig.raw("/api/echo/anything", { method: "POST", body: "{}" })),
          unknownApi: await page.evaluate(() => window.rig.get("/api/nothing/here")),
          cellSaw: (await cellSince(mark)).map(brief),
        };
      });
      await phase(record, "logout", async () => {
        const mark = await cellMark();
        await page.evaluate(() => window.rig.logout());
        await sleep(3000);
        await settle(page, 800);
        const at = new URL(page.url());
        return { landed: at.host === "app1.spa-poc.test:8443" ? at.pathname : at.origin.replace(/:\d+$/, ":<port>") + at.pathname, cookiesAfter: (await cookieShapes(context)).map((cookie) => cookie.name), sessionAfter: await page.evaluate(() => window.rig.session()).catch((error) => String(error.message).slice(0, 80)), cellSaw: (await cellSince(mark)).map(brief) };
      });
      record.console = grouped(log.console);
      record.pageErrors = log.errors;
    } finally { await browser.close(); await front.close(); }
    console.log(`${bundler} / ${engine}: deep link ${record.coldDeepLink?.documentStatus}, sign-in landed ${record.signIn?.landed ?? JSON.stringify(record.signIn)}, get ${record.calls?.get?.status}, post ${record.calls?.post?.status}, logout landed ${record.logout?.landed ?? JSON.stringify(record.logout)}`);
  }
}

// A relative base: Vite's base './' and webpack's publicPath 'auto' (webpack's own default).
const RELATIVE = { "vite base ./": () => build("vite", "dist-vite-rel", { RIG_BASE: "./" }), "webpack publicPath auto": () => build("webpack", "dist-webpack-rel", { RIG_BASE: "auto" }) };
for (const [label, make] of Object.entries(RELATIVE)) {
  const root = make();
  out.relativeBase[label] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.relativeBase[label][engine] = {});
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root }, mode: "enforce", quiet: true });
    const browser = await launch(engine, proxyPort);
    try {
      for (const [name, target] of [["atTheRoot", "/"], ["atADeepLink", "/orders/42"]]) {
        const context = await newContext(browser);
        const page = await context.newPage();
        const log = watch(page);
        await phase(record, name, async () => {
          const seenFrom = front.seen.length;
          const response = await page.goto(APP + target, { waitUntil: "load" });
          const results = await probes(page, 6000);
          await settle(page, 500);
          return {
            documentStatus: response.status(),
            fixtureRan: typeof results !== "string",
            referenceClientOnThePage: await page.evaluate(() => typeof window.BffClient === "object"),
            frontAnswered: [...new Set(front.seen.slice(seenFrom).map((entry) => `${entry.path.replace(/-[A-Za-z0-9_-]{8}\./, "-<hash>.").replace(/\.[a-f0-9]{16,20}\./, ".<hash>.")} -> ${entry.status}`))],
            console: grouped(log.console).slice(0, 8),
          };
        });
        await context.close();
      }
    } finally { await browser.close(); await front.close(); }
    console.log(`${label} / ${engine}: root ran=${record.atTheRoot?.fixtureRan} deep link ran=${record.atADeepLink?.fixtureRan}`);
  }
}

// The contrast: a computed policy with no provider origin in form-action, enforced, at logout.
{
  const root = build("vite", "dist-vite");
  for (const engine of ENGINE_NAMES) {
    const record = (out.computedWithoutProvider[engine] = {});
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root }, mode: "enforce", source: "computed", quiet: true });
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, "signInThenLogout", async () => {
        const got = await setOn(await page.goto(APP + "/", { waitUntil: "load" }));
        await probes(page);
        const landedIn = await signIn(page, context, "/orders/42");
        await probes(page);
        const from = log.console.length;
        const mark = await cellMark();
        await page.evaluate(() => window.rig.logout());
        await sleep(3500);
        const at = new URL(page.url());
        return {
          laid: got.set, signInLanded: landedIn,
          afterLogoutTheBrowserRestsOn: at.host === "app1.spa-poc.test:8443" ? at.pathname : at.origin.replace(/:\d+$/, ":<port>") + at.pathname,
          cookiesAfter: (await cookieShapes(context)).map((cookie) => cookie.name),
          cellSaw: (await cellSince(mark)).map(brief),
          consoleAtLogout: grouped(log.console.slice(from)),
          failedRequests: log.failed.slice(-4),
        };
      });
    } finally { await browser.close(); await front.close(); }
    console.log(`computed, no provider origin / ${engine}: ${JSON.stringify(record.signInThenLogout?.afterLogoutTheBrowserRestsOn ?? record.signInThenLogout)} cookies after: ${record.signInThenLogout?.cookiesAfter}`);
  }
}

await stopAll();
await relay.down();
save("q6-build.json", out);
process.exit(0);
