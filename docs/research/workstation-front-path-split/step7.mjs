// Step 7 of #1882, once, Chromium: the copied-cookie variant. A page on the dev server's own plain
// http origin, the dev-server proxy sending /bff and /api to the cell with the cookie pair lifted
// from a session signed in elsewhere. The pair is read from the source context into this process's
// memory, handed to the dev server in memory, never printed and never written.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { control, reserved, startFront, launch, watch, cookieShapes, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, APP_HOST, here } from "./lib.mjs";

const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const COPY_PORT = Number(process.env.RIG_COPY_PORT || 5293);
const PAGE = `http://localhost:${COPY_PORT}`;
const info = await control("/info");
const target = `https://${info.tls}`;
const record = { pageOrigin: "http://localhost:<port>" };

// The source: a browser signed in through the front that answers as the app's host.
const front = await startFront({ port: FRONT_PORT, proxy: reserved(target) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const source = await launch("chromium", proxy.port);
const sourceContext = await source.newContext({ ignoreHTTPSErrors: true });
const sourcePage = await sourceContext.newPage();
await sourcePage.goto(APP + "/", { waitUntil: "load" });
await settle(sourcePage, 500);
await Promise.all([
  sourcePage.waitForURL((url) => url.pathname === "/source", { timeout: 30000 }),
  sourcePage.evaluate(() => window.rig.login("/source")),
]);
await settle(sourcePage, 800);
await sourcePage.evaluate(() => window.rig.session());
let pair = (await sourceContext.cookies(APP)).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
record.lifted = (await cookieShapes(sourceContext)).map((cookie) => cookie.name);

const stages = {
  "1 target only": {},
  "2 Host set to the app's": { headers: { host: `${APP_HOST}:8443` } },
  "3 and the cookie pair set": { headers: { host: `${APP_HOST}:8443`, cookie: pair } },
  "4 and Origin set to the app's": { headers: { host: `${APP_HOST}:8443`, cookie: pair, origin: APP } },
};
const table = (options) => ({ "^/bff(/|$|\\?)": { target, secure: false, ...options }, "^/api/": { target, secure: false, ...options } });

// The copied page's browser takes no proxy: the routing proxy forwards one plain-http request per
// connection, which a page's module loads outrun. The app's host is mapped as the suite's own
// Chromium maps it, so a redirect to it still arrives at the front.
const copy = await chromium.launch({ headless: true, args: ["--no-proxy-server", `--host-resolver-rules=MAP *.spa-poc.test 127.0.0.1:${FRONT_PORT}`] });
const context = await copy.newContext({ ignoreHTTPSErrors: true });
const page = await context.newPage();
const log = watch(page);
const read = (expression, argument) => page.evaluate(expression, argument).catch((error) => ({ evaluateFailed: String(error.message).split("\n")[0].slice(0, 200) }));

record.stages = {};
let dev;
for (const [name, options] of Object.entries(stages)) {
  dev = await startFront({ port: COPY_PORT, https: false, allowedHosts: [], proxy: table(options) });
  const mark = await cellMark();
  const lines = await lineMark();
  await page.goto(PAGE + "/", { waitUntil: "load" });
  await settle(page, 800);
  record.stages[name] = {
    spaSawFirst: await read(() => window.rigLog),
    session: await read(() => window.rig.raw("/bff/session", { headers: { Accept: "application/json" } })),
    get: await read(() => window.rig.raw("/api/orders/whoami")),
    unsafe: await read(() => window.rig.send("/api/echo/copied", "POST").catch((error) => ({ error: String(error.message) }))),
    cell: (await cellSince(mark)).map(brief),
    requestLines: (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`),
    pageCookies: (await cookieShapes(context, PAGE)).map((cookie) => `${cookie.name} secure=${cookie.secure} sameSite=${cookie.sameSite}`),
  };
  if (name !== "4 and Origin set to the app's") await dev.close();
}

// With the last stage still up: what the copied page can and cannot do, and what the source's logout does to it.
{
  const mark = await cellMark();
  const from = log.requests.length;
  await read(() => window.rig.login("/copied"));
  await sleep(3000);
  await settle(page, 800);
  const at = new URL(page.url());
  record.signInFromTheCopiedPage = {
    restedOn: at.origin.replace(String(COPY_PORT), "<port>") + at.pathname,
    title: await page.title().catch(() => null),
    navigations: log.requests.slice(from).filter((request) => request.nav).map((request) => `${request.method} ${request.url.replace(String(COPY_PORT), "<port>")} -> ${request.status}`),
    cell: (await cellSince(mark)).map(brief),
  };
  await page.goto(PAGE + "/", { waitUntil: "load" });
  await settle(page, 800);
  record.afterThatAttempt = {
    copied: await read(() => window.rig.raw("/api/orders/whoami")),
    source: await sourcePage.evaluate(() => window.rig.raw("/api/orders/whoami")),
  };
}
if (record.afterThatAttempt.source.status !== 200) {
  // The attempt above ended the source's session (/bff/login discards a live one): sign the source in again and lift again.
  await Promise.all([
    sourcePage.waitForURL((url) => url.pathname === "/source-again", { timeout: 30000 }),
    sourcePage.evaluate(() => window.rig.login("/source-again")),
  ]);
  await settle(sourcePage, 800);
  await sourcePage.evaluate(() => window.rig.session());
  pair = (await sourceContext.cookies(APP)).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  await dev.close();
  dev = await startFront({ port: COPY_PORT, https: false, allowedHosts: [], proxy: table({ headers: { host: `${APP_HOST}:8443`, cookie: pair, origin: APP } }) });
  await page.goto(PAGE + "/", { waitUntil: "load" });
  await settle(page, 800);
  record.liftedAgain = { copied: await read(() => window.rig.raw("/api/orders/whoami")) };
}
{
  const mark = await cellMark();
  const lines = await lineMark();
  await sourcePage.evaluate(() => window.rig.logout());
  await sleep(2500);
  await settle(sourcePage, 800);
  record.afterTheSourceLoggedOut = {
    sourceRestedOn: new URL(sourcePage.url()).pathname,
    copiedGet: await read(() => window.rig.raw("/api/orders/whoami")),
    copiedUnsafe: await read(() => window.rig.raw("/api/echo/copied", { method: "POST", body: "{}" })),
    copiedSession: await read(() => window.rig.raw("/bff/session")),
    requestLines: (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`),
    cell: (await cellSince(mark)).slice(-3).map(brief),
  };
}
pair = "";
record.console = log.console.filter((line) => line.type !== "debug").map((line) => line.text.slice(0, 200).replace(String(COPY_PORT), "<port>"));

await copy.close();
await source.close();
await dev.close();
await front.close();
console.log(JSON.stringify(record, null, 1));
fs.mkdirSync(path.join(here, "results"), { recursive: true });
fs.writeFileSync(path.join(here, "results/step7.json"), JSON.stringify(record, null, 1));
process.exit(0);
