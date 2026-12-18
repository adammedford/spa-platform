// Step 3 of #1882: the browser contract through front shape A, in each engine named on the command line.
import fs from "node:fs";
import path from "node:path";
import { control, reserved, startFront, launch, watch, cookieShapes, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, here } from "./lib.mjs";

const names = process.argv.slice(2).length ? process.argv.slice(2) : ["chromium", "firefox", "webkit"];
const info = await control("/info");
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const labelFile = path.join(here, "spa/src/label.js");
const out = {};

function navs(log, from) {
  return log.requests.slice(from).filter((request) => request.nav).map((request) =>
    `${request.method} ${request.url} -> ${request.status} site=${request.sent?.["sec-fetch-site"]} mode=${request.sent?.["sec-fetch-mode"]} dest=${request.sent?.["sec-fetch-dest"]} cookies=[${(request.cookies || []).join(",")}]`);
}

async function phase(record, name, run) {
  try {
    record[name] = await run();
  } catch (error) {
    record[name] = { failed: String(error.message).split("\n")[0].slice(0, 300) };
  }
  console.log(`--- ${name}\n${JSON.stringify(record[name], null, 1)}`);
}

for (const name of names) {
  console.log(`\n================ ${name}`);
  const record = (out[name] = {});
  const browser = await launch(name, proxy.port);
  record.version = browser.version();
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const log = watch(page);

    await phase(record, "cold", async () => {
      const mark = await cellMark();
      const response = await page.goto(APP + "/", { waitUntil: "load" });
      await settle(page, 1000);
      return {
        documentStatus: response.status(),
        documentServer: response.headers()["server"] || null,
        documentHeaderNames: Object.keys(response.headers()).sort(),
        url: page.url(),
        spaSawFirst: await page.evaluate(() => window.rigLog),
        cookies: await cookieShapes(context),
        cell: (await cellSince(mark)).map(brief),
        sockets: log.sockets.map((socket) => ({ ...socket })),
        console: log.console.filter((line) => line.type !== "debug"),
      };
    });

    await phase(record, "signIn", async () => {
      const mark = await cellMark();
      const from = log.requests.length;
      await Promise.all([
        page.waitForURL((url) => url.pathname === "/orders/42", { timeout: 30000 }),
        page.evaluate(() => window.rig.login("/orders/42?tab=notes#line-3")),
      ]);
      await settle(page, 1000);
      const at = new URL(page.url());
      return {
        landed: at.pathname + at.search + at.hash,
        spaSawFirst: await page.evaluate(() => window.rigLog),
        navigations: navs(log, from),
        cell: (await cellSince(mark)).map(brief),
        cookies: await cookieShapes(context),
      };
    });

    await phase(record, "calls", async () => {
      const mark = await cellMark();
      const session = await page.evaluate(() => window.rig.session());
      const get = await page.evaluate(() => window.rig.get("/api/orders/whoami"));
      const post = await page.evaluate(() => window.rig.send("/api/echo/anything", "POST"));
      const put = await page.evaluate(() => window.rig.send("/api/echo/anything", "PUT"));
      const noToken = await page.evaluate(() => window.rig.raw("/api/echo/anything", { method: "POST", body: "{}" }));
      const unknown = await page.evaluate(() => window.rig.get("/api/nothing/here"));
      return { session, get, post, put, postWithoutToken: noToken, unknownApi: unknown, cell: (await cellSince(mark)).map(brief), cookies: await cookieShapes(context) };
    });

    // A second sign-in while both cookies exist: what the Strict cookie does on the way back from the provider.
    await phase(record, "signInAgain", async () => {
      const mark = await cellMark();
      const from = log.requests.length;
      await Promise.all([
        page.waitForURL((url) => url.pathname === "/again", { timeout: 30000 }),
        page.evaluate(() => window.rig.login("/again?x=1")),
      ]);
      await settle(page, 1000);
      const first = await page.evaluate(() => window.rigLog);
      const post = await page.evaluate(() => window.rig.send("/api/echo/anything", "POST"));
      return { landed: new URL(page.url()).pathname + new URL(page.url()).search, spaSawFirst: first, postAfter: post, navigations: navs(log, from), cell: (await cellSince(mark)).map(brief) };
    });

    await phase(record, "hotUpdate", async () => {
      const mark = await cellMark();
      const boot = await page.evaluate(() => window.rig.boot());
      await page.fill("#draft", "typed before the update");
      const next = `label ${name} ${Date.now()}`;
      fs.writeFileSync(labelFile, `export const label = ${JSON.stringify(next)};\n`);
      await page.waitForFunction((text) => document.getElementById("label").textContent === text, next, { timeout: 10000 });
      return {
        labelUpdated: true,
        samePageInstance: boot === (await page.evaluate(() => window.rig.boot())),
        draftKept: (await page.inputValue("#draft")) === "typed before the update",
        sockets: log.sockets.map((socket) => ({ ...socket })),
        cellSawDuringUpdate: (await cellSince(mark)).map(brief),
      };
    });

    await phase(record, "logout", async () => {
      const mark = await cellMark();
      const lines = await lineMark();
      const from = log.requests.length;
      await page.evaluate(() => window.rig.logout());
      await sleep(3000);
      await settle(page, 1000);
      const at = new URL(page.url());
      return {
        landed: at.origin + at.pathname,
        spaSawFirst: await page.evaluate(() => window.rigLog).catch(() => null),
        navigations: navs(log, from),
        cell: (await cellSince(mark)).map(brief),
        cookiesAfter: await cookieShapes(context),
        sessionAfter: await page.evaluate(() => window.rig.session()).catch((error) => String(error.message).slice(0, 100)),
        requestLines: (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`),
      };
    });

    record.console = log.console.filter((line) => line.type !== "debug");
    record.pageErrors = log.errors;
    record.failedRequests = log.failed;
    console.log("--- console\n" + JSON.stringify({ console: record.console, errors: record.pageErrors, failed: record.failedRequests }, null, 1));
  } finally {
    await browser.close();
  }
}

fs.writeFileSync(labelFile, 'export const label = "label v1";\n');
fs.mkdirSync(path.join(here, "results"), { recursive: true });
fs.writeFileSync(path.join(here, `results/step3-${names.join("-")}.json`), JSON.stringify(out, null, 1));
await front.close();
process.exit(0);
