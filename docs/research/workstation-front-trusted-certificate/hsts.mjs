// hsts.mjs [engine...] (#1899, item 6): the Strict-Transport-Security entry the gateway's answers
// leave in an engine's profile when they arrive through the front under a trusted certificate,
// whether it is still there after the engine is closed and started again on the same profile
// directory, and what a replaced certificate then meets.
//
// Per engine, one profile directory P, and a plain-http listener of the rig's on another port of
// the app's host (7080) that records what reaches it:
//   A  before any https: plain http to 7080 and to the front's own port; then one cold load over
//      https (which answers carried the header); sign-in; plain http to both ports again
//   B  the engine closed and started again on P: the same two plain-http requests, and what is
//      left of the cookies
//   C  the front's leaf replaced by another under the same authority
//   D  the front's leaf replaced by one from an authority no store holds: P, and a fresh profile
//      that has no entry
//   E  that authority then added to the store the engine reads, and removed again afterwards
//   F  the front's leaf replaced by an expired one under the trusted authority: P, and a fresh profile
//   G  the first leaf again
// No certificate error is ignored: where a page does not load, that is the result.
import http from "node:http";
import fs from "node:fs";
import {
  APP, APP_HOST, WS_CERTS, startFront, newProfile, open, watch, cookieShapes, settle, nav, errorPage, verified,
  cellMark, cellSince, save, engineNames, point, pointedAt, scrub, shortUrl, sh, sleep,
} from "./lib.mjs";

point("127.0.0.1");
const hits = [];
const plain = http.createServer((request, response) => {
  if (request.url === "/favicon.ico") { response.statusCode = 404; response.end(); return; } // an engine's own late request, not a step's
  hits.push({ host: request.headers.host, path: (request.url || "").split("?")[0], cookies: (request.headers.cookie || "").split(";").map((pair) => pair.trim().split("=")[0].split(".")[0]).filter(Boolean) });
  response.setHeader("Content-Type", "text/html");
  response.end("<!doctype html><title>rig plain</title><p id=rig>plain</p>");
});
await new Promise((resolve) => plain.listen(7080, "127.0.0.1", resolve));

async function plainHttp(page, port) {
  const from = hits.length;
  const result = await nav(page, `http://${APP_HOST}:${port}/`);
  return { ...result, arrivedAtThePlainListener: hits.slice(from).map((hit) => `${hit.host} ${hit.path} cookies=[${hit.cookies.join(",")}]`) };
}

// The store each engine reads in this container (the earlier finding, section 2), for step E.
function trustOther(engine, profile, add) {
  const ca = `${WS_CERTS}/ca-other.crt`;
  if (engine === "chromium") return add ? sh("certutil", ["-d", `sql:${process.env.HOME}/.pki/nssdb`, "-A", "-t", "C,,", "-n", "rig-other", "-i", ca]) : sh("certutil", ["-d", `sql:${process.env.HOME}/.pki/nssdb`, "-D", "-n", "rig-other"]);
  if (engine === "firefox") return add ? sh("certutil", ["-d", `sql:${profile}`, "-A", "-t", "C,,", "-n", "rig-other", "-i", ca]) : sh("certutil", ["-d", `sql:${profile}`, "-D", "-n", "rig-other"]);
  if (add) fs.copyFileSync(ca, "/usr/local/share/ca-certificates/rig-other.crt"); else fs.rmSync("/usr/local/share/ca-certificates/rig-other.crt", { force: true });
  return sh("update-ca-certificates", add ? [] : ["--fresh"]);
}

const out = { nameAt: pointedAt(), engines: {} };
for (const engine of engineNames()) {
  console.log(`== ${engine}`);
  const record = (out.engines[engine] = {});
  const profile = newProfile(engine, "hsts");
  let front = null;
  let opened = null;
  const swap = async (leaf) => {
    if (front) await front.stop();
    front = await startFront({ label: `hsts-${engine}-${leaf}`, leaf });
  };
  const step = async (name, run) => {
    try { record[name] = await run(); } catch (error) { record[name] = { failed: scrub(error.message) }; }
    console.log(`  ${name}: ${JSON.stringify(record[name]).slice(0, 420)}`);
  };
  // One visit: the engine started on a profile, one navigation to the app, what it met, closed.
  const visit = async (dir) => {
    const session = await open(engine, dir);
    try {
      const result = await nav(session.page, APP + "/");
      if (!result.ok) result.errorPage = await errorPage(session.page, engine);
      return result;
    } finally {
      await session.context.close().catch(() => {});
    }
  };

  try {
    await swap("front-1");
    opened = await open(engine, profile);
    record.version = opened.version;
    let { context, page } = opened;
    await step("A1 before any https: plain http, another port of the name (7080)", () => plainHttp(page, 7080));
    await step("A2 before any https: plain http, the front's own port (8443)", () => plainHttp(page, 8443));
    await step("A3 one cold load over https, no session", async () => {
      const answers = [];
      const listen = (response) => {
        let at;
        try { at = new URL(response.url()); } catch { return; }
        if (at.hostname === APP_HOST) answers.push(`${response.status()} ${at.pathname.replace(/^\/@fs\/.*/, "/@fs/...")} strict-transport-security=${response.headers()["strict-transport-security"] ?? "absent"}`);
      };
      page.on("response", listen);
      const mark = await cellMark();
      const response = await page.goto(APP + "/", { waitUntil: "load" });
      await settle(page, 1200);
      page.off("response", listen);
      return { documentStatus: response.status(), certificateTheEngineVerified: await verified(response), answersTheEngineReceived: answers, atTheCell: (await cellSince(mark)).map((exchange) => `${exchange.method} ${exchange.path} -> ${exchange.status} strict-transport-security=${exchange.hsts ?? "absent"}`) };
    });
    await step("A4 after that load: plain http, another port of the name (7080)", () => plainHttp(page, 7080));
    await step("A5 after that load: plain http, the front's own port (8443)", () => plainHttp(page, 8443));
    await step("A6 sign-in, so the profile holds the session and antiforgery cookies", async () => {
      await page.goto(APP + "/", { waitUntil: "load" });
      await settle(page, 800);
      await Promise.all([page.waitForURL((url) => url.pathname === "/kept", { timeout: 30000 }), page.evaluate(() => window.rig.login("/kept"))]);
      await settle(page, 1200);
      return { landed: shortUrl(page.url()), cookies: (await cookieShapes(context)).map((cookie) => `${cookie.name} session=${cookie.session}`) };
    });
    await context.close();
    opened = null;

    opened = await open(engine, profile);
    ({ context, page } = opened);
    await step("B1 the engine closed and started again on the same profile: cookies it still holds", async () => (await cookieShapes(context)).map((cookie) => cookie.name));
    await step("B2 after the restart: plain http, another port of the name (7080)", () => plainHttp(page, 7080));
    await step("B3 after the restart: plain http, the front's own port (8443)", () => plainHttp(page, 8443));
    await step("B4 after the restart: the app over https, and what its first session read answered", async () => {
      const result = await nav(page, APP + "/");
      await settle(page, 1000);
      return { ...result, spaSawFirst: await page.evaluate(() => window.rigLog).catch(() => null) };
    });
    await context.close();
    opened = null;

    await swap("front-2");
    await step("C the leaf replaced by another under the same authority: the kept profile", () => visit(profile));

    await swap("front-other");
    await step("D1 the leaf replaced by one from an authority no store holds: the kept profile (entry present)", () => visit(profile));
    await step("D2 the same certificate, a fresh profile (no entry)", () => visit(newProfile(engine, "hsts-fresh")));

    await step("E1 that authority added to the store this engine reads: the kept profile", async () => {
      const added = trustOther(engine, profile, true);
      return { added, ...(await visit(profile)) };
    });
    await step("E2 the authority removed from the store again", async () => ({ removed: trustOther(engine, profile, false), ...(await visit(profile)) }));

    await swap("front-expired");
    await step("F1 the leaf replaced by an expired one under the trusted authority: the kept profile (entry present)", () => visit(profile));
    await step("F2 the same certificate, a fresh profile (no entry)", () => visit(newProfile(engine, "hsts-fresh")));

    await swap("front-1");
    await step("G the first leaf again: the kept profile", () => visit(profile));
  } catch (error) {
    record.failed = scrub(error.message);
    console.log(`  FAILED ${record.failed}`);
  } finally {
    if (opened) await opened.context.close().catch(() => {});
    if (front) await front.stop();
    await sleep(200);
  }
  record.failedSteps = Object.entries(record).filter(([, value]) => value && value.failed).map(([name]) => name);
}
plain.close();
save("hsts.json", out);
process.exit(0);
