// flow.mjs [engine...] (#1899, items 1 to 5 and 8): the joined run. In each engine, on a fresh
// profile with no certificate error ignored: a cold load with no session, sign-in, a safe and an
// unsafe call on /api, hot reload, logout, a second sign-in, the calls and hot reload again, and a
// last logout. The engine reaches https://app1.spa-poc.test:8443 by the container's hosts-file
// line, which is 127.0.0.1, where the dev server listens with a leaf the engine's store trusts; the
// dev server sends the reserved paths to the cell and verifies the cell's certificate.
//
//   RIG_POINT        how the engine is told where the app's host is:
//                      hosts (default)  the container's hosts-file line, 127.0.0.1
//                      proxy            no hosts-file line; a browser proxy setting, to a proxy
//                                       that sends the app's host to 127.0.0.1 (lib.mjs)
//                      rules            no hosts-file line; Chromium's --host-resolver-rules
//                                       (Chromium only)
//   RIG_LABEL        names the saved files (default "flow")
//   RIG_FRONT_DEBUG  a value for the dev server's DEBUG, e.g. "vite:*"; unset is its default logging
//
// After the engines, the logs the workstation side wrote are searched for every value the run saw
// that must not be in them (lib.mjs, Needles). The search reports found or not found.
import fs from "node:fs";
import crypto from "node:crypto";
import {
  APP, APP_HOST, LABEL_FILE, RUN, RESULTS, control, startFront, newProfile, open, watch, cookieShapes, settle, sleep, verified,
  cellMark, cellSince, sniMark, sniSince, lineMark, linesSince, brief, shape, shortUrl, scrub, save, engineNames, pointedAt, point, unpoint, startNameProxy, Needles,
} from "./lib.mjs";

const mode = process.env.RIG_POINT || "hosts";
const names = mode === "rules" ? engineNames().filter((name) => name === "chromium") : engineNames();
const label = process.env.RIG_LABEL || "flow";
const debug = process.env.RIG_FRONT_DEBUG || null;
const info = await control("/info");
let nameProxy = null;
if (mode === "hosts") point("127.0.0.1");
else unpoint();
if (mode === "proxy") nameProxy = await startNameProxy();
const launchOptions = mode === "proxy" ? { proxy: { server: nameProxy.server } }
  : mode === "rules" ? { args: [`--host-resolver-rules=MAP ${APP_HOST} 127.0.0.1`] } : {};
const needles = new Needles(info.provider);
const canary = "rigcanary" + crypto.randomBytes(8).toString("hex");
needles.control("a random query value the page sent on a reserved path (found means the file records the URLs sent on)", canary);
needles.control("the text 'hmr update' the dev server prints for a hot update (found means the search read the dev server's log)", "hmr update");
needles.control("the cookie name __Host-spa-session (found means the file names the cookie)", "__Host-spa-session");

for (const old of fs.readdirSync("/rig/profiles")) if (old.startsWith(`${label}-`)) fs.rmSync(`/rig/profiles/${old}`, { recursive: true, force: true });
const front = await startFront({ label, debug });
// Lines of the front leaf's private key, so the search also says whether a log holds the key.
// Lines from its later part: the first lines of an RSA key's body are its modulus, which the certificate carries too.
for (const line of [12, 16, 20]) needles.add("a line of the front leaf's private key (PEM body, past the modulus)", fs.readFileSync("/certs/ws/front-1.key", "utf8").split("\n")[line]);
const out = { label, front: front.settings, nameIsPointedBy: mode, hostsFileLine: pointedAt(), cell: { tls: info.tls, certificateSubject: info.certificateSubject, certificateIssuer: info.certificateIssuer }, engines: {} };

function navs(log, from) {
  return log.requests.slice(from).filter((request) => request.nav).map((request) =>
    `${request.method} ${request.url} -> ${request.status} site=${request.sent?.["sec-fetch-site"]} mode=${request.sent?.["sec-fetch-mode"]} dest=${request.sent?.["sec-fetch-dest"]} cookies=[${(request.cookies || []).join(",")}]`);
}

async function phase(record, name, run) {
  try {
    record[name] = await run();
  } catch (error) {
    record[name] = { failed: scrub(error.message) };
  }
  console.log(`  ${name}: ${record[name].failed ? "FAILED " + record[name].failed : "ran"}`);
}

// The same calls in the front arm and in the control arm (control.mjs), made by the page with
// fetch: a session read, a safe call, an unsafe call with the token, an unsafe call without it.
// The token is read and used inside the page and never returned.
export const probe = (page) => page.evaluate(async () => {
  const code = async (response) => { try { const body = await response.clone().json(); return typeof body.code === "string" ? body.code : null; } catch { return null; } };
  const session = await fetch("/bff/session", { credentials: "same-origin", headers: { Accept: "application/json" } });
  const token = session.status === 200 ? (await session.clone().json()).csrfToken : null;
  const get = await fetch("/api/orders/whoami", { headers: { Accept: "application/json" } });
  const post = await fetch("/api/echo/probe", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token || "" }, body: "{}" });
  const bare = await fetch("/api/echo/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  return { session: session.status, safe: get.status, unsafeWithToken: post.status, unsafeWithoutToken: bare.status, unsafeWithoutTokenCode: await code(bare) };
});

async function hot(page, log, engine, round) {
  const mark = await cellMark();
  const boot = await page.evaluate(() => window.rig.boot());
  await page.fill("#draft", "typed before the update");
  const next = `label ${engine} ${round} ${Date.now()}`;
  fs.writeFileSync(LABEL_FILE, `export const label = ${JSON.stringify(next)};\n`);
  await page.waitForFunction((text) => document.getElementById("label").textContent === text, next, { timeout: 10000 });
  return {
    labelUpdated: true,
    samePageInstance: boot === (await page.evaluate(() => window.rig.boot())),
    draftKept: (await page.inputValue("#draft")) === "typed before the update",
    sockets: log.sockets.map((socket) => ({ ...socket })),
    cellSawDuringUpdate: (await cellSince(mark)).map(brief),
  };
}

async function calls(page, context) {
  const mark = await cellMark();
  const session = await page.evaluate(() => window.rig.session());
  const get = await page.evaluate(() => window.rig.get("/api/orders/whoami"));
  const post = await page.evaluate(() => window.rig.send("/api/echo/anything", "POST"));
  const put = await page.evaluate(() => window.rig.send("/api/echo/anything", "PUT"));
  const noToken = await page.evaluate(() => window.rig.raw("/api/echo/anything", { method: "POST", body: "{}" }));
  const throughClient = { session, safe: get, unsafePost: post, unsafePut: put, unsafeWithoutToken: noToken, cell: (await cellSince(mark)).map(brief) };
  const probeMark = await cellMark();
  const sameCalls = await probe(page);
  return { throughClient, sameCallsAsTheControl: sameCalls, sameCallsAtTheCell: (await cellSince(probeMark)).map(shape), cookies: await cookieShapes(context) };
}

for (const engine of names) {
  console.log(`== ${engine}`);
  const record = (out.engines[engine] = {});
  let opened;
  try {
    const profile = newProfile(engine, label);
    opened = await open(engine, profile, launchOptions);
    const { context, page } = opened;
    record.version = opened.version;
    needles.tag = engine;
    const log = watch(page, needles);

    await phase(record, "cold", async () => {
      const mark = await cellMark();
      const offered = await sniMark();
      const seen = front.seenMark();
      const response = await page.goto(APP + "/", { waitUntil: "load" });
      await settle(page, 1200);
      return {
        documentStatus: response.status(),
        documentHeaderNames: Object.keys(response.headers()).sort(),
        certificateTheEngineVerified: await verified(response),
        url: shortUrl(page.url()),
        spaSawFirst: await page.evaluate(() => window.rigLog),
        cookies: await cookieShapes(context),
        devServerReceived: front.seenSince(seen).map((entry) => `${entry.method} ${entry.path} cookies=[${entry.cookies.join(",")}]`),
        cell: (await cellSince(mark)).map(brief),
        cellServerNamesOffered: [...new Set(await sniSince(offered))],
        sockets: log.sockets.map((socket) => ({ ...socket })),
      };
    });

    const signIn = (returnUrl, pathname) => async () => {
      const mark = await cellMark();
      const from = log.requests.length;
      await Promise.all([
        page.waitForURL((url) => url.pathname === pathname, { timeout: 30000 }),
        page.evaluate((to) => window.rig.login(to), returnUrl),
      ]);
      await settle(page, 1200);
      await needles.fromContext(context);
      const at = new URL(page.url());
      return {
        landed: at.pathname + (at.search ? " ?[" + [...at.searchParams.keys()].join(",") + "]" : "") + (at.hash ? " " + at.hash : ""),
        spaSawFirst: await page.evaluate(() => window.rigLog),
        navigations: navs(log, from),
        cell: (await cellSince(mark)).map(brief),
        cellShapes: (await cellSince(mark)).map(shape),
        cookies: await cookieShapes(context),
      };
    };

    await phase(record, "signIn", signIn("/orders/42?tab=notes#line-3", "/orders/42"));
    await phase(record, "calls", async () => {
      const result = await calls(page, context);
      await needles.fromContext(context);
      return result;
    });
    await phase(record, "canary", async () => ({ status: (await page.evaluate((mark) => window.rig.raw("/api/orders/whoami?rigcanary=" + mark), canary)).status }));
    await phase(record, "devServerReceivedOnReload", async () => {
      const seen = front.seenMark();
      await page.reload({ waitUntil: "load" });
      await settle(page, 1000);
      return front.seenSince(seen).filter((entry) => !/^\/(bff|api|signin-oidc|signout)/.test(entry.path)).map((entry) => `${entry.method} ${entry.path.replace(/^\/@fs\/.*/, "/@fs/...")} cookies=[${entry.cookies.join(",")}]`);
    });
    await phase(record, "hotUpdate", () => hot(page, log, engine, 1));

    const logout = async () => {
      const mark = await cellMark();
      const lines = await lineMark();
      const from = log.requests.length;
      await page.evaluate(() => window.rig.logout());
      await sleep(3000);
      await settle(page, 1000);
      return {
        landed: shortUrl(page.url()),
        spaSawFirst: await page.evaluate(() => window.rigLog).catch(() => null),
        navigations: navs(log, from),
        cell: (await cellSince(mark)).map(brief),
        cellShapes: (await cellSince(mark)).map(shape),
        cookiesAfter: await cookieShapes(context),
        sessionAfter: await page.evaluate(() => window.rig.session()).catch((error) => scrub(error.message)),
        requestLines: (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`),
      };
    };

    await phase(record, "logout", logout);
    await phase(record, "signInAgain", signIn("/again?x=1", "/again"));
    await phase(record, "callsAgain", async () => {
      const result = await calls(page, context);
      await needles.fromContext(context);
      return result;
    });
    await phase(record, "hotUpdateAgain", () => hot(page, log, engine, 2));
    await phase(record, "logoutAgain", logout);

    await sleep(300);
    record.console = log.console.filter((line) => line.type !== "debug");
    record.pageErrors = log.errors;
    record.failedRequests = log.failed;
    record.sockets = log.sockets.map((socket) => ({ ...socket }));
    record.failedPhases = Object.entries(record).filter(([, value]) => value && value.failed).map(([name]) => name);
  } catch (error) {
    record.failed = scrub(error.message);
    console.log(`  FAILED ${record.failed}`);
  } finally {
    if (opened) await opened.context.close().catch(() => {});
  }
}

fs.writeFileSync(LABEL_FILE, 'export const label = "label v1";\n');
await sleep(500);
await front.stop();
if (nameProxy) nameProxy.close();
point("127.0.0.1");
save(`${label}.json`, out);

// Item 8. Everything is written by now; the values are still in this process.
const searched = needles.search([
  { label: "the dev server's log (its standard output and error)", root: front.log, lines: true },
  { label: "the rig's own record at the dev server (paths and cookie names)", root: front.seen },
  { label: "the dev server's working files: its root, its public folder and its cache", root: "/rig/spa" },
  { label: "the dev server's cache beside the packages", root: "/rig/node_modules/.vite" },
  { label: "the dev server's temporary files beside the packages", root: "/rig/node_modules/.vite-temp" },
  { label: "this rig's saved results, the file this run just wrote among them", root: RESULTS },
  { label: "npm's logs", root: `${process.env.HOME}/.npm/_logs` },
  { label: "the rest of the container user's home directory, outside the package caches (.npm, .nuget, .dotnet, .local): an engine's crash-report settings, shader and font caches, the NSS database, the cell's data-protection key ring", root: process.env.HOME, skip: new RegExp(`^${process.env.HOME}/\\.(npm|nuget|dotnet|local)$`) },
  { label: "the container's temporary directory", root: "/tmp" },
  { label: "the cell's own standard output (the gateway's log lines; not the workstation side)", root: `${RUN}/cell.log` },
  ...names.map((engine) => ({ label: `${engine}'s profile directory of this run (a browser's own store, not a log)`, root: "/rig/profiles", skip: new RegExp(`/rig/profiles/(?!${label}-${engine}-)`), profile: true })),
]);
const search = { label, devServerLogging: debug ? `DEBUG=${debug}` : "the dev server's default (info)", whatWasLookedFor: needles.summary(), controls: [...needles.controls.keys()], searched };
for (const entry of searched) {
  if (/profile directory/.test(entry.label)) entry.found = Object.fromEntries(Object.entries(entry.found).map(([kind, files]) => [kind, [...new Set(files.map((file) => file.replace(/^[^/]+\//, "")))]]));
  console.log(`search: ${entry.label}: ${entry.files} file(s), ${entry.bytes} bytes, kinds found: ${entry.kindsFound}${entry.kindsFound ? " " + JSON.stringify(entry.found) : ""}; controls found: ${Object.keys(entry.controlsFound).length}`);
}
save(`${label}-logsearch.json`, search);
const failures = Object.entries(out.engines).flatMap(([engine, record]) => (record.failed ? [`${engine}: ${record.failed}`] : (record.failedPhases || []).map((name) => `${engine}: ${name}`)));
console.log(failures.length ? `FAILED PHASES: ${failures.join("; ")}` : "no phase failed");
process.exit(0);
