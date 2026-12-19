// What the second reader of #1900 ran that q1 to q6 do not: four small parts, each named in the
// finding's section 9.
//   node second-reader.mjs [A] [B] [C] [D] [E]
// A. The front's own request as the cell recorded it: the request header names, so that "forges
//    nothing" is read at the cell and not from front.mjs.
// B. The six values laid, compared with the cell's as the bytes each side sent, with no loopback
//    port masked first. q2 compares after masking. Only true or false is kept.
// C. A cell that accepts a connection and never answers, where q3 has one that refuses: at start
//    with no copy, and after a copy is held.
// D. A copy held across a restart of the hermetic cell, whose provider origin in form-action is a
//    loopback port picked at each start: sign-in, then logout, under the stale copy. The script
//    waits while the cell is restarted by hand.
// E. What webpack-dev-server answers a deep link through the front, as a status, with
//    historyApiFallback at its default and switched on. q5 kept the page's text and no status.
// It keeps header names, statuses, codes, cookie names and console text, as the other scripts do.
import net from "node:net";
import { control, routingProxy, launch, newContext, watch, grouped, setOn, settle, sleep, cellMark, cellSince, brief,
  rawRequest, head, startVite, startWebpack, build, stopAll, save, phase, signIn, cookieShapes, probes, APP, APP_HOST, ENGINE_NAMES, PORTS, scrubPorts } from "./lib.mjs";
import { startFront, REPLAYED } from "./front.mjs";

const parts = process.argv.slice(2).length ? process.argv.slice(2) : ["A", "B", "E", "C", "D"];
const out = { node: process.version, engines: {} };
const tenths = (ms) => Math.round(ms / 100) / 10;

// A relay of this script's own on 5191: it passes, or accepts and never answers. Its target is read
// again from the cell's control listener when asked, because a restarted cell has other ports.
function startOwnRelay(port = 5191) {
  let mode = "pass"; let target = null; let server = null;
  const sockets = new Set();
  const drop = () => { for (const socket of sockets) socket.destroy(); sockets.clear(); };
  return {
    cell: { host: "127.0.0.1", port },
    retarget: async () => { const info = await control("/info"); const [host, to] = info.tls.split(":"); target = { host, port: Number(to) }; return info; },
    listen: () => new Promise((resolve, reject) => {
      server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {}); socket.on("close", () => sockets.delete(socket));
        if (mode === "hang") return;
        const to = net.connect(target.port, target.host);
        sockets.add(to);
        to.on("error", () => socket.destroy()); to.on("close", () => { sockets.delete(to); socket.destroy(); });
        socket.on("close", () => to.destroy());
        socket.pipe(to); to.pipe(socket);
      });
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    }),
    set: (next) => { mode = next; drop(); },
    close: () => new Promise((resolve) => { drop(); server.close(() => resolve()); }),
  };
}
const headersOf = (raw) => Object.fromEntries((raw.data || "").split("\r\n\r\n")[0].split("\r\n").slice(1).map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
const statusOf = (raw) => Number(((raw.data || "").split("\r\n")[0] || "").split(" ")[1]) || (raw.timeout ? "no answer in 5 s" : raw.error || "no answer");
const printed = (front, from = 0) => front.events.slice(from).map((event) => scrubPorts(event.line));

const relay = startOwnRelay();
await relay.retarget();
await relay.listen();
const dist = build("vite", "dist-vite");

if (parts.includes("A")) {
  const mark = await cellMark();
  const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root: dist }, mode: "enforce", quiet: true });
  await sleep(200);
  const [exchange] = await cellSince(mark);
  out.A_theFrontsOwnRequestAtTheCell = {
    request: `${exchange.method} ${exchange.path} -> ${exchange.status}`,
    requestHeaderNames: exchange.requestHeaderNames,
    host: exchange.sent.host, accept: exchange.sent.accept, connection: exchange.sent.connection,
    cookieHeader: exchange.cookieHeader, setCookie: exchange.setCookie.length,
    anySecFetchHeader: exchange.requestHeaderNames.some((name) => name.startsWith("sec-fetch-")),
    anyForwardedHeader: exchange.requestHeaderNames.some((name) => name.startsWith("x-forwarded-") || name === "forwarded"),
  };
  await front.close();
  console.log("A", JSON.stringify(out.A_theFrontsOwnRequestAtTheCell));
}

if (parts.includes("B")) {
  const atCell = headersOf(await rawRequest({ port: relay.cell.port, head: head("HEAD", "/") }));
  const record = (out.B_valuesComparedUnmasked = { theCellsPolicyNamesALoopbackPort: /127\.0\.0\.1:\d+/.test(atCell["content-security-policy"] ?? "") });
  const vite = await startVite({ RIG_ALLOWED: APP_HOST });
  for (const [label, options, policyName] of [
    ["over the Vite dev server, report-only", { serve: { kind: "dev", port: PORTS.vite }, mode: "report-only" }, "content-security-policy-report-only"],
    ["over the build directory, enforced", { serve: { kind: "dir", root: dist }, mode: "enforce" }, "content-security-policy"],
  ]) {
    const front = await startFront({ cell: relay.cell, quiet: true, ...options });
    const laid = headersOf(await rawRequest({ port: PORTS.front, head: head("GET", "/", ["Accept: text/html"]) }));
    record[label] = Object.fromEntries(REPLAYED.map((name) => [name, (name === "content-security-policy" ? laid[policyName] : laid[name]) === atCell[name]]));
    await front.close();
  }
  await stopAll();
  console.log("B", JSON.stringify(record));
}

if (parts.includes("E")) {
  const record = (out.E_webpackDevServerAndADeepLink = {});
  for (const [label, env] of [["historyApiFallback at its default", {}], ["historyApiFallback: true", { RIG_HISTORY: "1" }]]) {
    await startWebpack("dev-default", { RIG_ALLOWED: APP_HOST, ...env });
    const front = await startFront({ cell: relay.cell, serve: { kind: "dev", port: PORTS.webpack }, mode: "report-only", quiet: true });
    const raw = await rawRequest({ port: PORTS.front, head: head("GET", "/work?tab=1", ["Accept: text/html"]) });
    const got = headersOf(raw);
    record[label] = { request: "GET /work?tab=1, Accept: text/html", status: statusOf(raw), contentType: got["content-type"], firstWordsOfTheBody: (raw.data || "").split("\r\n\r\n").slice(1).join(" ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) };
    await front.close();
    await stopAll();
  }
  console.log("E", JSON.stringify(record));
}

if (parts.includes("C")) {
  const record = (out.C_aCellThatAcceptsAndNeverAnswers = { atStartWithNoCopy: {}, afterACopyIsHeld: {} });
  const proxyPort = await routingProxy();
  // C1. No copy, the cell hangs.
  relay.set("hang");
  {
    const began = Date.now();
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root: dist }, mode: "enforce", onMissing: "refuse", quiet: true });
    record.atStartWithNoCopy.secondsBeforeTheFrontListened = tenths(Date.now() - began);
    const asked = Date.now();
    const raw = await rawRequest({ port: PORTS.front, head: head("GET", "/", ["Accept: text/html"]) });
    record.atStartWithNoCopy.rawDocumentRequest = { status: statusOf(raw), afterSeconds: tenths(Date.now() - asked) };
    for (const engine of ENGINE_NAMES) {
      const browser = await launch(engine, proxyPort);
      try {
        const page = await (await newContext(browser)).newPage();
        const log = watch(page);
        await phase(record.atStartWithNoCopy, engine, async () => {
          const from = Date.now();
          const got = await setOn(await page.goto(APP + "/", { waitUntil: "load", timeout: 30000 }));
          return { documentStatus: got.status, afterSeconds: tenths(Date.now() - from), laid: Object.keys(got.set), title: await page.title(), console: grouped(log.console) };
        });
      } finally { await browser.close(); }
    }
    record.atStartWithNoCopy.frontPrinted = [...new Set(printed(front))];
    await front.close();
  }
  // C2. A copy is held, then the cell hangs.
  relay.set("pass");
  {
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root: dist }, mode: "enforce", quiet: true });
    relay.set("hang");
    const from = front.events.length;
    const asked = Date.now();
    const raw = await rawRequest({ port: PORTS.front, head: head("GET", "/bff/session", ["Sec-Fetch-Site: same-origin"]) });
    record.afterACopyIsHeld.rawGatewayPath = { status: statusOf(raw), afterSeconds: tenths(Date.now() - asked) };
    for (const engine of ENGINE_NAMES) {
      const browser = await launch(engine, proxyPort);
      try {
        const page = await (await newContext(browser)).newPage();
        const log = watch(page);
        await phase(record.afterACopyIsHeld, engine, async () => {
          const got = await setOn(await page.goto(APP + "/", { waitUntil: "load", timeout: 30000 }));
          await probes(page, 8000);
          await sleep(8000);
          const shown = await page.evaluate(() => ({ state: document.getElementById("state")?.textContent ?? null, spaSawFirst: window.rigLog }));
          const pendingFor = await page.evaluate(() => { const entry = performance.getEntriesByType("resource").find((item) => item.name.endsWith("/bff/session")); return entry ? "ended" : "no entry: still pending"; });
          return { documentStatus: got.status, laid: Object.keys(got.set), eightSecondsAfterLoad: shown, theSessionRead: pendingFor, console: grouped(log.console).filter((line) => !/Content Security Policy|Content-Security-Policy|font/.test(line.text)) };
        });
      } finally { await browser.close(); }
    }
    record.afterACopyIsHeld.frontPrinted = [...new Set(printed(front, from))];
    relay.set("pass");
    await front.close();
  }
  console.log("C", JSON.stringify(record, null, 1));
}

if (parts.includes("D")) {
  const record = (out.D_aCopyHeldAcrossARestartOfTheCell = {});
  relay.set("pass");
  const before = await relay.retarget();
  const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root: dist }, mode: "enforce", refresh: "hold", quiet: true });
  const held = front.copy.headers["content-security-policy"];
  console.log("D: RESTART THE CELL NOW (waiting up to 5 minutes)");
  const until = Date.now() + 300000;
  let after = null;
  while (Date.now() < until) {
    await sleep(1000);
    try { const info = await control("/info"); if (info.provider !== before.provider || info.tls !== before.tls) { after = info; break; } } catch { /* the cell is down */ }
  }
  if (!after) throw new Error("the cell was not restarted");
  await sleep(1500);
  await relay.retarget();
  relay.set("pass");
  const now = headersOf(await rawRequest({ port: relay.cell.port, head: head("HEAD", "/") }));
  const directives = (policy) => Object.fromEntries(policy.split(";").map((part) => part.trim()).filter(Boolean).map((part) => [part.split(" ")[0], part]));
  const [was, is] = [directives(held), directives(now["content-security-policy"] ?? "")];
  record.theCell = {
    providerPortChanged: before.provider !== after.provider,
    policyTheCellNowSendsEqualsTheCopyHeld: now["content-security-policy"] === held,
    directivesThatDiffer: Object.keys(is).filter((name) => is[name] !== was[name]),
    theOtherFiveEqual: REPLAYED.filter((name) => name !== "content-security-policy").every((name) => now[name] === front.copy.headers[name]),
  };
  const proxyPort = await routingProxy();
  for (const engine of ENGINE_NAMES) {
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, engine, async () => {
        const response = await page.goto(APP + "/", { waitUntil: "load" });
        const got = await setOn(response);
        const documentPolicy = (await response.allHeaders())["content-security-policy"];
        await probes(page);
        const landed = await signIn(page, context, "/orders/42");
        await probes(page);
        const from = log.console.length;
        const mark = await cellMark();
        await page.evaluate(() => window.rig.logout());
        await sleep(3500);
        const at = new URL(page.url());
        return {
          formActionOnTheDocument: scrubPorts(/form-action ([^;]*)/.exec(got.set["content-security-policy"] ?? "")?.[1] ?? ""),
          documentPolicyIsTheCopyHeld: documentPolicy === held,
          documentPolicyIsWhatTheCellNowSends: documentPolicy === now["content-security-policy"],
          signInLanded: landed,
          afterLogoutTheBrowserRestsOn: at.host === "app1.spa-poc.test:8443" ? at.pathname : at.origin.replace(/:\d+$/, ":<port>") + at.pathname,
          cookiesAfter: (await cookieShapes(context)).map((cookie) => cookie.name),
          cellSaw: (await cellSince(mark)).map(brief),
          consoleAtLogout: grouped(log.console.slice(from)),
        };
      });
    } finally { await browser.close(); }
    console.log("D", engine, JSON.stringify(record[engine]));
  }
  record.frontPrinted = [...new Set(printed(front))];
  await front.close();
}

{
  const proxyPort = await routingProxy();
  for (const engine of ENGINE_NAMES) { const browser = await launch(engine, proxyPort); out.engines[engine] = browser.version(); await browser.close(); }
}
await stopAll();
await relay.close();
save("second-reader.json", out);
process.exit(0);
