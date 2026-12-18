// Step 4 of #1882, Chromium only: a session that ends while hot reload is live.
//   node step4.mjs removed        the session removed from the store
//   node step4.mjs lifetime       an entry at lifetimeMinutes 5, waited out
import fs from "node:fs";
import path from "node:path";
import { control, reserved, startFront, launch, watch, cookieShapes, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, here } from "./lib.mjs";

const mode = process.argv[2] || "removed";
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5173);
const info = await control("/info");
const front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const labelFile = path.join(here, `spa/src/label.js`);
const record = { mode };

function navs(log, from) {
  return log.requests.slice(from).filter((request) => request.nav).map((request) =>
    `${request.method} ${request.url} -> ${request.status} site=${request.sent?.["sec-fetch-site"]} cookies=[${(request.cookies || []).join(",")}]`);
}

async function hot(page, text) {
  fs.writeFileSync(labelFile, `export const label = ${JSON.stringify(text)};\n`);
  await page.waitForFunction((want) => document.getElementById("label").textContent === want, text, { timeout: 10000 });
  return true;
}

async function signIn(page, returnUrl) {
  await page.goto(APP + "/", { waitUntil: "load" });
  await settle(page, 500);
  const target = new URL(returnUrl, APP);
  await Promise.all([
    page.waitForURL((url) => url.pathname === target.pathname, { timeout: 30000 }),
    page.evaluate((to) => window.rig.login(to), returnUrl),
  ]);
  await settle(page, 800);
}

// What the page does once its session is gone: a safe call through the reference client.
async function afterEnd(page, context, log, name, call) {
  const mark = await cellMark();
  const lines = await lineMark();
  const echo = (await control("/echo?from=1000000")).count;
  const from = log.requests.length;
  const boot = await page.evaluate(() => window.rig.boot());
  await page.fill("#draft", "typed before the session ended");
  const before = new URL(page.url());
  const cookiesBefore = await cookieShapes(context);

  // The call resolves with the response and the client then navigates; read the answer first.
  const answer = await page.evaluate(call).catch((error) => ({ evaluateFailed: String(error.message).split("\n")[0].slice(0, 160) }));
  await sleep(2500);
  await settle(page, 1000);
  const at = new URL(page.url());
  const result = {
    answer,
    pageWas: before.pathname + before.search + before.hash,
    pageIs: at.pathname + at.search + at.hash,
    samePageInstance: boot === (await page.evaluate(() => window.rig.boot())),
    draftKept: (await page.inputValue("#draft")) === "typed before the session ended",
    spaSawFirstAfter: await page.evaluate(() => window.rigLog),
    navigations: navs(log, from),
    cell: (await cellSince(mark)).map(brief),
    requestLines: (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule}`),
    reachedEchoUpstream: (await control(`/echo?from=${echo}`)).requests.map((request) => `${request.method} ${request.path}`),
    cookiesBefore: cookiesBefore.map((cookie) => cookie.name),
    cookiesAfter: (await cookieShapes(context)).map((cookie) => cookie.name),
    sockets: log.sockets.map((socket) => ({ ...socket })),
    hotAfter: await hot(page, `label after ${name} ${Date.now()}`).catch((error) => String(error.message).split("\n")[0]),
    postAfter: await page.evaluate(() => window.rig.send("/api/echo/after", "POST")),
  };
  record[name] = result;
  console.log(`--- ${name}\n${JSON.stringify(result, null, 1)}`);
}

const browser = await launch("chromium", proxy.port);
record.version = browser.version();
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const log = watch(page);

  if (mode === "removed") {
    await signIn(page, "/orders/42?tab=notes#line-3");
    await page.evaluate(() => window.rig.send("/api/echo/warm", "POST")); // the client now holds a token
    await hot(page, `label before ${Date.now()}`);
    record.removed1 = await control("/expire?app=app1", "POST");
    await afterEnd(page, context, log, "safeCallAfterRemoval", () => window.rig.get("/api/orders/whoami"));

    await page.evaluate(() => window.rig.send("/api/echo/warm", "POST"));
    await control("/expire?app=app1", "POST");
    await afterEnd(page, context, log, "unsafeCallAfterRemoval", () => window.rig.send("/api/echo/unsafe", "POST"));

    await control("/expire?app=app1", "POST");
    await afterEnd(page, context, log, "sessionReadAfterRemoval", () => window.rig.session());

    await control("/expire?app=app1", "POST");
    await afterEnd(page, context, log, "rawUnsafeFetchAfterRemoval", () => window.rig.raw("/api/echo/raw", { method: "POST", body: "{}" }));

    // A reload with the session gone: the document comes from the dev server whatever the session is.
    await control("/expire?app=app1", "POST");
    const mark = await cellMark();
    const response = await page.reload({ waitUntil: "load" });
    await settle(page, 800);
    record.reloadAfterRemoval = { documentStatus: response.status(), spaSawFirst: await page.evaluate(() => window.rigLog), cell: (await cellSince(mark)).map(brief) };
    console.log("--- reloadAfterRemoval\n" + JSON.stringify(record.reloadAfterRemoval, null, 1));
  } else {
    record.entryBefore = await control("/entry?app=app1");
    record.lifetime = await control("/lifetime?app=app1&minutes=5", "POST");
    record.entryAfter = await control("/entry?app=app1");
    await signIn(page, "/orders/42?tab=notes#line-3");
    await page.evaluate(() => window.rig.send("/api/echo/warm", "POST"));
    record.secondsToExpiry = await page.evaluate(async () => {
      const response = await fetch("/bff/session", { headers: { Accept: "application/json" } });
      const body = await response.json();
      return Math.round((new Date(body.expiresAt).getTime() - Date.now()) / 1000);
    });
    console.log("seconds to expiry:", record.secondsToExpiry);
    const wait = (record.secondsToExpiry + 4) * 1000;
    await sleep(Math.min(120000, wait / 2));
    record.hotMidway = await hot(page, `label midway ${Date.now()}`);
    record.getMidway = await page.evaluate(() => window.rig.get("/api/orders/whoami"));
    await sleep(wait - Math.min(120000, wait / 2));
    record.socketsAtExpiry = log.sockets.map((socket) => ({ ...socket }));
    record.pageAtExpiry = { url: new URL(page.url()).pathname, consoleSinceStart: log.console.filter((line) => line.type !== "debug") };
    await afterEnd(page, context, log, "unsafeCallAfterLifetime", () => window.rig.send("/api/echo/unsafe", "POST"));
    record.secondsToExpiryAfter = await page.evaluate(async () => {
      const response = await fetch("/bff/session", { headers: { Accept: "application/json" } });
      const body = await response.json();
      return Math.round((new Date(body.expiresAt).getTime() - Date.now()) / 1000);
    });
    record.restore = await control("/lifetime?app=app1&minutes=480", "POST");
  }

  record.console = log.console.filter((line) => line.type !== "debug");
  record.pageErrors = log.errors;
  record.failedRequests = log.failed;
  console.log("--- console\n" + JSON.stringify({ console: record.console, errors: record.pageErrors, failed: record.failedRequests }, null, 1));
} finally {
  await browser.close();
  fs.writeFileSync(labelFile, 'export const label = "label v1";\n');
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  fs.writeFileSync(path.join(here, `results/step4-${mode}.json`), JSON.stringify(record, null, 1));
  await front.close();
}
process.exit(0);
