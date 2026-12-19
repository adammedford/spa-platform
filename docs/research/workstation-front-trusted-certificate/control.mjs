// control.mjs [engine...] (#1899, item 7): the control with no front. The container's hosts-file
// line for the app's host is moved from 127.0.0.1 (the front) to 127.0.0.2 (the cell's
// load-balancer stand-in, on the same port), no dev server runs, and each engine, on a fresh
// profile under the same stores, goes through the same steps against what the gateway serves: the
// fixture SPA of app1's release. A cold load with no session, which the gateway itself turns into a
// sign-in; a safe and an unsafe call; logout, which with no front does not rest signed out: the
// return to "/" has no session, so the gateway sends it to the provider again and the test provider
// approves at once (the second sign-in); then a deep link with the session, and the calls again.
//
// The page is another page (the release's, not the dev server's), so the steps it takes by itself
// differ. The calls compared with the front arm are the ones both arms make the same way: probe(),
// a fetch of the session, a safe call, and an unsafe call with and without the token.
import {
  APP, control, frontListening, newProfile, open, watch, cookieShapes, settle, sleep, verified, nav,
  cellMark, cellSince, sniMark, sniSince, brief, shape, shortUrl, scrub, save, engineNames, point, pointedAt, Needles,
} from "./lib.mjs";

const probe = (page) => page.evaluate(async () => {
  const code = async (response) => { try { const body = await response.clone().json(); return typeof body.code === "string" ? body.code : null; } catch { return null; } };
  const session = await fetch("/bff/session", { credentials: "same-origin", headers: { Accept: "application/json" } });
  const token = session.status === 200 ? (await session.clone().json()).csrfToken : null;
  const get = await fetch("/api/orders/whoami", { headers: { Accept: "application/json" } });
  const post = await fetch("/api/echo/probe", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token || "" }, body: "{}" });
  const bare = await fetch("/api/echo/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  return { session: session.status, safe: get.status, unsafeWithToken: post.status, unsafeWithoutToken: bare.status, unsafeWithoutTokenCode: await code(bare) };
});

if (await frontListening()) throw new Error("a dev server is listening on 127.0.0.1:8443: the control runs with none");
const info = await control("/info");
point("127.0.0.2");
const out = { nameAt: pointedAt(), devServerListening: await frontListening(), cell: { tls: info.tls, certificateSubject: info.certificateSubject, certificateIssuer: info.certificateIssuer }, engines: {} };

function navs(log, from) {
  return log.requests.slice(from).filter((request) => request.nav).map((request) =>
    `${request.method} ${request.url} -> ${request.status} site=${request.sent?.["sec-fetch-site"]} mode=${request.sent?.["sec-fetch-mode"]} dest=${request.sent?.["sec-fetch-dest"]} cookies=[${(request.cookies || []).join(",")}]`);
}
async function phase(record, name, run) {
  try { record[name] = await run(); } catch (error) { record[name] = { failed: scrub(error.message) }; }
  console.log(`  ${name}: ${record[name].failed ? "FAILED " + record[name].failed : "ran"}`);
}

try {
  for (const engine of engineNames()) {
    console.log(`== ${engine}`);
    const record = (out.engines[engine] = {});
    let opened;
    try {
      opened = await open(engine, newProfile(engine, "control"));
      const { context, page } = opened;
      record.version = opened.version;
      const log = watch(page);

      // With no session a navigation is sent to the provider by the gateway itself (the shell gate);
      // with one, the same navigation is answered with the release's document.
      const signIn = (target, pathname) => async () => {
        const mark = await cellMark();
        const offered = await sniMark();
        const from = log.requests.length;
        const response = await page.goto(APP + target, { waitUntil: "load" });
        await page.waitForFunction(() => document.getElementById("session-state")?.textContent === "signed in", null, { timeout: 15000 });
        await settle(page, 800);
        const at = new URL(page.url());
        return {
          landed: at.pathname + (at.search ? " ?[" + [...at.searchParams.keys()].join(",") + "]" : "") + (at.hash ? " " + at.hash : ""),
          documentStatus: response.status(),
          documentHeaderNames: Object.keys(response.headers()).sort(),
          certificateTheEngineVerified: await verified(response),
          navigations: navs(log, from),
          cell: (await cellSince(mark)).map(brief),
          cellShapes: (await cellSince(mark)).map(shape),
          cellServerNamesOffered: [...new Set(await sniSince(offered))],
          cookies: await cookieShapes(context),
        };
      };
      const calls = async () => {
        const mark = await cellMark();
        await page.click("#call-api");
        await page.waitForFunction(() => document.getElementById("api-result").textContent.length > 0, null, { timeout: 10000 });
        await page.click("#post-api");
        await page.waitForFunction(() => document.getElementById("post-result").textContent.length > 0, null, { timeout: 10000 });
        const pageButtons = { safe: Number((await page.textContent("#api-result")).slice(0, 3)), unsafe: Number((await page.textContent("#post-result")).slice(0, 3)), cell: (await cellSince(mark)).map(brief) };
        const probeMark = await cellMark();
        const sameCalls = await probe(page);
        return { pageButtons, sameCallsAsTheFrontArm: sameCalls, sameCallsAtTheCell: (await cellSince(probeMark)).map(shape), cookies: await cookieShapes(context) };
      };

      await phase(record, "coldAndSignIn", signIn("/orders/42?tab=notes#line-3", "/orders/42"));
      await phase(record, "calls", calls);
      await phase(record, "logoutAndTheSignInThatFollows", async () => {
        const mark = await cellMark();
        const from = log.requests.length;
        await page.click("form[action='/bff/logout'] button");
        await sleep(3000);
        await settle(page, 1000);
        const exchanges = await cellSince(mark);
        return { restedSignedOut: !exchanges.some((exchange) => exchange.path === "/signin-oidc"), landed: shortUrl(page.url()), navigations: navs(log, from), cell: (await cellSince(mark)).map(brief), cellShapes: (await cellSince(mark)).map(shape), cookiesAfter: await cookieShapes(context) };
      });
      await phase(record, "deepLinkWithTheSession", signIn("/again?x=1", "/again"));
      await phase(record, "callsAgain", calls);

      await sleep(300);
      record.console = log.console.filter((line) => line.type !== "debug");
      record.pageErrors = log.errors;
      record.failedRequests = log.failed;
      record.sockets = log.sockets;
      record.failedPhases = Object.entries(record).filter(([, value]) => value && value.failed).map(([name]) => name);
    } catch (error) {
      record.failed = scrub(error.message);
      console.log(`  FAILED ${record.failed}`);
    } finally {
      if (opened) await opened.context.close().catch(() => {});
    }
  }
} finally {
  point("127.0.0.1");
}
out.nameAtAfterwards = pointedAt();
save("control.json", out);
const failures = Object.entries(out.engines).flatMap(([engine, record]) => (record.failed ? [`${engine}: ${record.failed}`] : (record.failedPhases || []).map((name) => `${engine}: ${name}`)));
console.log(failures.length ? `FAILED PHASES: ${failures.join("; ")}` : "no phase failed");
process.exit(0);
