// Item 1 of #1900: how the front obtains the header set before it serves the first document.
//   node q1-source.mjs
// Part A sends candidate requests of the front's own to the cell over a raw socket, each with the
// app's Host and no cookie, and records what each answer carries and what the gateway's request line
// says of it. One row, marked, sets Sec-Fetch-Site itself: it is the forged request the must-never
// list rules out, run once so that the difference can be read.
// Part B starts the front over a Vite dev server under each source and records what the first
// document gets in each engine.
import { control, startRelay, routingProxy, launch, newContext, watch, grouped, setOn, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief,
  rawRequest, parseRaw, head, startVite, stopAll, save, phase, APP, APP_HOST, ENGINE_NAMES, PORTS, scrubPorts, noteCookieSecrets, cookieShapes } from "./lib.mjs";
import { startFront } from "./front.mjs";

const out = { partA: [], partB: {} };
const relay = await startRelay();

const CANDIDATES = [
  ["own HEAD /", head("HEAD", "/")],
  ["own GET /", head("GET", "/")],
  ["own GET / with Accept: text/html", head("GET", "/", ["Accept: text/html"])],
  ["own GET /favicon.ico (a path with an extension)", head("GET", "/favicon.ico")],
  ["own GET /orders/42 (a deep link)", head("GET", "/orders/42")],
  ["own OPTIONS /", head("OPTIONS", "/")],
  ["own GET /bff/session, no Sec-Fetch-Site (the ticket's refusal)", head("GET", "/bff/session")],
  ["own GET /bff/login, no Sec-Fetch-*", head("GET", "/bff/login")],
  ["own GET /api/orders/whoami, no Sec-Fetch-Site", head("GET", "/api/orders/whoami")],
  ["own GET /signout-oidc", head("GET", "/signout-oidc")],
  ["own GET /healthz", head("GET", "/healthz")],
  ["own GET /readyz", head("GET", "/readyz")],
  ["own HEAD / for a host no entry names", head("HEAD", "/", [], "nobody.spa-poc.test:8443")],
  ["FORGED, for contrast: GET /bff/session with Sec-Fetch-Site: same-origin set by the sender", head("GET", "/bff/session", ["Sec-Fetch-Site: same-origin"])],
  ["FORGED, for contrast: GET / with Sec-Fetch-Mode: navigate and Sec-Fetch-Dest: document set by the sender", head("GET", "/", ["Sec-Fetch-Site: none", "Sec-Fetch-Mode: navigate", "Sec-Fetch-Dest: document"])],
];

for (const [name, request] of CANDIDATES) {
  const lines = await lineMark();
  const answer = parseRaw(await rawRequest({ port: relay.port, head: request }));
  await sleep(150);
  const line = (await linesSince(lines))[0];
  const row = {
    request: name,
    status: answer.status ?? answer.error,
    code: answer.code,
    carriesTheSet: answer.values ? ["content-security-policy", "x-content-type-options", "referrer-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "strict-transport-security"].filter((n) => answer.values[n] !== undefined).length + " of 6" : null,
    set: answer.values ? Object.fromEntries(Object.entries(answer.values).filter(([n]) => !["cache-control", "content-type", "www-authenticate", "allow", "vary", "location"].includes(n))) : null,
    otherHeaders: answer.values ? Object.fromEntries(Object.entries(answer.values).filter(([n]) => ["cache-control", "content-type", "www-authenticate", "allow", "vary", "location"].includes(n))) : null,
    headerNames: answer.names,
    setCookieNames: answer.setCookieNames,
    requestLine: line ? { route: line.route, rule: line.rule, status: line.status, app_id: line.app_id } : "no request line",
  };
  out.partA.push(row);
  console.log(`${name}\n   -> ${row.status} ${row.code ?? ""} set=${row.carriesTheSet} rule=${line?.rule ?? "-"} route=${line?.route ?? "-"} set-cookie=[${row.setCookieNames ?? ""}]`);
}
// Is the set the same string on every answer that carries one?
const sets = out.partA.filter((row) => row.carriesTheSet === "6 of 6").map((row) => JSON.stringify(row.set));
out.partASetsIdentical = { answersCarryingAllSix: sets.length, distinctValues: new Set(sets).size };
console.log("answers with all six:", sets.length, "distinct value sets:", new Set(sets).size);

// Part B: the first document, per source, per engine.
const vite = await startVite({ RIG_ALLOWED: APP_HOST });
const proxyPort = await routingProxy();
const SOURCES = {
  "own HEAD / at start": { source: "own", when: "start" },
  "own HEAD / at the first document": { source: "own", when: "first-document" },
  "ask first (the browser's own navigation sent on)": { source: "ask-first" },
  "passive (taken from the first cell answer that passes through)": { source: "passive" },
  "none": { source: "none" },
};
for (const [label, options] of Object.entries(SOURCES)) {
  out.partB[label] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.partB[label][engine] = {});
    const mark = await cellMark();
    const lines = await lineMark();
    const front = await startFront({ cell: relay.cell, serve: { kind: "dev", port: PORTS.vite }, mode: "report-only", quiet: true, ...options });
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, "firstDocument", async () => {
        const response = await page.goto(APP + "/", { waitUntil: "load" });
        await settle(page, 1200);
        return { ...(await setOn(response)), spaSawFirst: await page.evaluate(() => window.rigLog) };
      });
      await phase(record, "secondDocument", async () => {
        const response = await page.reload({ waitUntil: "load" });
        await settle(page, 800);
        return await setOn(response);
      });
      // With a session: what "ask first" is answered, and what it leaves behind.
      if (options.source === "ask-first") {
        await phase(record, "afterSignIn", async () => {
          await Promise.all([page.waitForURL((url) => url.pathname === "/orders/42", { timeout: 30000 }), page.evaluate(() => window.rig.login("/orders/42"))]);
          await settle(page, 800);
          await noteCookieSecrets(context);
          const response = await page.reload({ waitUntil: "load" });
          await settle(page, 800);
          return { ...(await setOn(response)), cookies: (await cookieShapes(context)).map((cookie) => cookie.name) };
        });
      }
      record.cookiesInTheBrowser = (await cookieShapes(context)).map((cookie) => cookie.name);
      record.console = grouped(log.console);
    } finally {
      await browser.close();
      record.frontEvents = front.events.map((event) => scrubPorts(event.line));
      record.cellSaw = (await cellSince(mark)).map(brief);
      record.requestLines = (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule}`);
      await front.close();
    }
    const first = record.firstDocument?.set ?? {};
    console.log(`${label} / ${engine}: first document ${record.firstDocument?.status} ${Object.keys(first).join(",") || "no header of the set"}; second ${Object.keys(record.secondDocument?.set ?? {}).length} of the set`);
  }
}

out.vite = vite.output.split("\n").filter((line) => line.trim()).slice(0, 6);
await stopAll();
await relay.down();
save("q1-source.json", out);
process.exit(0);
