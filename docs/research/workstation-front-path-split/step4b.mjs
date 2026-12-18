// Step 4 of #1882, Chromium only, added by the verifier: an unsafe call started in the same tick as
// the safe call whose 401 makes the reference client navigate. The session is removed first; the
// page starts both calls without waiting for either. What the page's own code learns of the unsafe
// call is recorded in sessionStorage, which the navigation keeps, by status and code only.
//   node step4b.mjs unsafe-first | safe-first
import fs from "node:fs";
import path from "node:path";
import { control, reserved, startFront, launch, watch, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, here } from "./lib.mjs";

const order = process.argv[2] || "unsafe-first";
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const record = { order };

const browser = await launch("chromium", proxy.port);
record.version = browser.version();
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const log = watch(page);
  await page.goto(APP + "/", { waitUntil: "load" });
  await settle(page, 500);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/orders/42", { timeout: 30000 }),
    page.evaluate(() => window.rig.login("/orders/42?tab=notes#line-3")),
  ]);
  await settle(page, 800);
  await page.evaluate(() => window.rig.send("/api/echo/warm", "POST")); // the client now holds a token

  await control("/expire?app=app1", "POST");
  const mark = await cellMark();
  const lines = await lineMark();
  const echo = (await control("/echo?from=1000000")).count;
  const from = log.requests.length;
  const boot = await page.evaluate(() => window.rig.boot());

  // Both calls start in one task; nothing is awaited, so the evaluate returns before either answer.
  await page.evaluate((first) => {
    const note = (name) => (result) => sessionStorage.setItem("rig-" + name, JSON.stringify(result));
    const fail = (name) => (error) => sessionStorage.setItem("rig-" + name, JSON.stringify({ rejected: String(error && error.name) }));
    const unsafe = () => window.rig.send("/api/echo/inflight", "POST").then(note("unsafe"), fail("unsafe"));
    const safe = () => window.rig.get("/api/orders/whoami").then(note("safe"), fail("safe"));
    if (first === "unsafe-first") { unsafe(); safe(); } else { safe(); unsafe(); }
  }, order);
  await sleep(3000);
  await settle(page, 1000);

  const at = new URL(page.url());
  record.pageIs = at.pathname + at.search + at.hash;
  record.samePageInstance = boot === (await page.evaluate(() => window.rig.boot()));
  record.whatThePageLearned = await page.evaluate(() => ({
    unsafe: JSON.parse(sessionStorage.getItem("rig-unsafe")),
    safe: JSON.parse(sessionStorage.getItem("rig-safe")),
  }));
  record.requests = log.requests.slice(from).filter((request) => request.type !== "script" && request.type !== "websocket" && request.type !== "document" || request.nav)
    .map((request) => `${request.method} ${request.url} -> ${request.status}${request.nav ? " (navigation)" : ""}`);
  record.failedRequests = log.failed.map((request) => `${request.method} ${request.url}: ${request.failure}`);
  record.cell = (await cellSince(mark)).map(brief);
  record.requestLines = (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule}`);
  record.reachedEchoUpstream = (await control(`/echo?from=${echo}`)).requests.map((request) => `${request.method} ${request.path}`);
  record.unsafeAfterTheReturn = await page.evaluate(() => window.rig.send("/api/echo/after", "POST"));
} finally {
  await browser.close();
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  fs.writeFileSync(path.join(here, `results/step4b-${order}.json`), JSON.stringify(record, null, 1));
  await front.close();
}
console.log(JSON.stringify(record, null, 1));
process.exit(0);
