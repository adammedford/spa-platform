// Item 2 of #1900: which headers the front replays, each by name, the value laid beside the value
// the cell sent, and what it must not replay on its own responses.
//   node q2-headers.mjs
// The cell's side is read at the cell (the stand-in's record) and by a raw request. The front's
// browser side is read by a raw socket, and again as each engine reports it.
import fs from "node:fs";
import path from "node:path";
import { control, startRelay, routingProxy, launch, newContext, watch, setOn, settle, sleep, cellMark, cellSince,
  rawRequest, parseRaw, head, startVite, startWebpack, build, stopAll, save, phase, signIn, APP, APP_HOST, APP_AUTHORITY, ENGINE_NAMES, PORTS, scrubPorts } from "./lib.mjs";
import { startFront, REPLAYED } from "./front.mjs";

const out = {};
const relay = await startRelay();
const proxyPort = await routingProxy();
const vite = await startVite({ RIG_ALLOWED: APP_HOST });
const webpack = await startWebpack("dev-default", { RIG_ALLOWED: APP_HOST });
const dist = build("vite", "dist-vite");
const asset = "/assets/" + fs.readdirSync(path.join(dist, "assets")).find((name) => /^index-.*\.js$/.test(name));

// 1. The cell's own answers, by kind, with the values of the set on each.
const probe = parseRaw(await rawRequest({ port: relay.port, head: head("HEAD", "/") }));
out.cellAnswerToOwnHead = { status: probe.status, names: probe.names, values: probe.values, setCookieNames: probe.setCookieNames };
const cellSet = Object.fromEntries(REPLAYED.map((name) => [name, probe.values[name]]));
{
  const front = await startFront({ cell: relay.cell, serve: { kind: "dev", port: PORTS.vite }, mode: "report-only", quiet: true });
  const browser = await launch("chromium", proxyPort);
  const mark = await cellMark();
  try {
    const context = await newContext(browser);
    const page = await context.newPage();
    watch(page);
    await page.goto(APP + "/", { waitUntil: "load" });
    await settle(page);
    await signIn(page, context, "/orders/42");
    await page.evaluate(() => window.rig.get("/api/orders/whoami"));
    await page.evaluate(() => window.rig.send("/api/echo/anything", "POST"));
    await page.evaluate(() => window.rig.raw("/api/echo/anything", { method: "POST", body: "{}" }));
    await page.evaluate(() => window.rig.get("/api/nothing/here"));
    await page.evaluate(() => window.rig.logout());
    await sleep(2500);
  } finally { await browser.close(); await front.close(); }
  const kinds = new Map();
  for (const exchange of await cellSince(mark)) {
    const kind = `${exchange.method} ${exchange.path} -> ${exchange.status}${exchange.code ? " " + exchange.code : ""}`;
    const laid = Object.fromEntries(Object.entries(exchange.laid).map(([name, value]) => [name, scrubPorts(value)]));
    kinds.set(kind, { sameSixAsTheOwnHead: REPLAYED.every((name) => laid[name] === cellSet[name]), alsoSent: Object.fromEntries(Object.entries(laid).filter(([name]) => !REPLAYED.includes(name))), setCookie: exchange.setCookie.map((cookie) => cookie.split("=")[0]), names: exchange.responseHeaderNames });
  }
  out.cellAnswersByKind = Object.fromEntries(kinds);
}

// 2. The front's browser side, by raw socket: what it serves itself, and what passes from the cell.
async function frontSide(label, frontOptions, requests) {
  const front = await startFront({ cell: relay.cell, quiet: true, ...frontOptions });
  const rows = {};
  for (const [name, request] of requests) {
    const answer = parseRaw(await rawRequest({ port: PORTS.front, head: request }));
    rows[name] = {
      status: answer.status ?? answer.error,
      names: answer.names,
      values: answer.values,
      laidEqualsCell: answer.values ? Object.fromEntries(REPLAYED.map((header) => {
        const laid = header === "content-security-policy" ? (answer.values["content-security-policy"] ?? answer.values["content-security-policy-report-only"]) : answer.values[header];
        return [header, laid === undefined ? "not laid" : laid === cellSet[header]];
      })) : null,
      setCookieNames: answer.setCookieNames,
    };
  }
  out[label] = { rows, whatTheDevServerSentOfItsOwn: summarise(front.seen), upgrades: front.upgrades.map((upgrade) => ({ path: upgrade.path, answer: upgrade.answer, answerHeaderNames: upgrade.answerHeaderNames })) };
  await front.close();
}
function summarise(seen) {
  const names = new Set(); const own = new Map();
  for (const entry of seen) {
    for (const name of entry.devServerHeaderNames ?? []) names.add(name);
    for (const [name, value] of Object.entries(entry.devServerOwn ?? {})) own.set(`${name}: ${scrubPorts(value)}`, (own.get(`${name}: ${scrubPorts(value)}`) ?? 0) + 1);
  }
  return { headerNames: [...names].sort(), ofInterest: Object.fromEntries(own) };
}
const upgrade = (target, protocol) => head("GET", target, ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", `Sec-WebSocket-Protocol: ${protocol}`, `Origin: ${APP}`]).replace("Connection: close\r\n", "");

await frontSide("frontOverViteDev_reportOnly", { serve: { kind: "dev", port: PORTS.vite }, mode: "report-only" }, [
  ["document GET /", head("GET", "/", ["Accept: text/html"])],
  ["module GET /src/main.vite.js", head("GET", "/src/main.vite.js")],
  ["GET /@vite/client", head("GET", "/@vite/client")],
  ["module GET /src/hot.js with a loopback Origin", head("GET", "/src/hot.js", ["Origin: http://localhost:5173"])],
  ["missing GET /nope.png", head("GET", "/nope.png")],
  ["gateway path GET /bff/session (Sec-Fetch-Site written by this test client, as a browser would)", head("GET", "/bff/session", ["Sec-Fetch-Site: same-origin"])],
  ["gateway path GET /healthz", head("GET", "/healthz")],
]);
await frontSide("frontOverWebpackDevServer_reportOnly", { serve: { kind: "dev", port: PORTS.webpack }, mode: "report-only" }, [
  ["document GET /", head("GET", "/", ["Accept: text/html"])],
  ["script GET /main.js", head("GET", "/main.js")],
  ["script GET /main.js with a loopback Origin", head("GET", "/main.js", ["Origin: http://localhost:5174"])],
  ["missing GET /nope.png", head("GET", "/nope.png")],
]);
await frontSide("frontOverBuildDirectory_enforced", { serve: { kind: "dir", root: dist }, mode: "enforce" }, [
  ["document GET /", head("GET", "/", ["Accept: text/html"])],
  ["document fallback GET /orders/42", head("GET", "/orders/42", ["Accept: text/html"])],
  ["asset GET " + asset.replace(/-[A-Za-z0-9_-]{8}\./, "-<hash>."), head("GET", asset)],
  ["missing GET /nope.png", head("GET", "/nope.png")],
  ["gateway path GET /bff/session (Sec-Fetch-Site written by this test client, as a browser would)", head("GET", "/bff/session", ["Sec-Fetch-Site: same-origin"])],
]);
// The upgrade answers: nothing is laid on a 101.
{
  const front = await startFront({ cell: relay.cell, serve: { kind: "dev", port: PORTS.vite }, mode: "report-only", quiet: true });
  const raw = await rawRequest({ port: PORTS.front, head: upgrade("/?token=not-the-token", "vite-hmr") });
  out.upgradeThroughTheFront_vite = { firstLine: (raw.data || "").split("\r\n")[0], names: parseRaw(raw).names };
  await front.close();
}
// The dev servers asked directly, for what they send of their own.
out.viteDirect_loopbackOrigin = parseRaw(await rawRequest({ port: PORTS.vite, secure: false, head: head("GET", "/src/hot.js", ["Origin: http://localhost:5173"], "localhost:5173") }));
out.webpackDirect = parseRaw(await rawRequest({ port: PORTS.webpack, secure: false, head: head("GET", "/main.js", [], "localhost:5174") }));

// 3. As each engine reports the headers on what the front served.
out.engines = {};
for (const [label, frontOptions] of [["viteDev_reportOnly", { serve: { kind: "dev", port: PORTS.vite }, mode: "report-only" }], ["buildDirectory_enforced", { serve: { kind: "dir", root: dist }, mode: "enforce" }]]) {
  out.engines[label] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.engines[label][engine] = {});
    const front = await startFront({ cell: relay.cell, quiet: true, ...frontOptions });
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      watch(page);
      const sub = [];
      page.on("response", (response) => { if (/\.(js|css)(\?|$)/.test(response.url()) && sub.length < 3) sub.push(response); });
      await phase(record, "document", async () => {
        const got = await setOn(await page.goto(APP + "/", { waitUntil: "load" }));
        return { ...got, equalsCell: Object.fromEntries(REPLAYED.map((header) => [header, (header === "content-security-policy" ? (got.set["content-security-policy"] ?? got.set["content-security-policy-report-only"]) : got.set[header]) === cellSet[header]])) };
      });
      await settle(page, 800);
      await phase(record, "subresources", async () => Promise.all(sub.map(async (response) => {
        const got = await setOn(response);
        return { path: new URL(response.url()).pathname.replace(/-[A-Za-z0-9_-]{8}\./, "-<hash>."), laid: Object.keys(got.set), allEqualCell: REPLAYED.every((header) => (header === "content-security-policy" ? (got.set["content-security-policy"] ?? got.set["content-security-policy-report-only"]) : got.set[header]) === cellSet[header]) };
      })));
      await phase(record, "gatewayAnswerSeenByThePage", async () => {
        const [response] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/bff/session"), page.evaluate(() => window.rig.session())]);
        const got = await setOn(response);
        return { status: got.status, names: got.names, enforcedPolicyHeader: got.set["content-security-policy"] !== undefined, reportOnlyHeader: got.set["content-security-policy-report-only"] !== undefined, allEqualCell: REPLAYED.every((header) => got.set[header] === cellSet[header]) };
      });
    } finally { await browser.close(); await front.close(); }
    console.log(label, engine, JSON.stringify(record.document?.equalsCell ?? record.document));
  }
}

out.cellSet = cellSet;
await stopAll();
await relay.down();
save("q2-headers.json", out);
console.log(JSON.stringify({ cellAnswerToOwnHead: out.cellAnswerToOwnHead.names, kinds: Object.fromEntries(Object.entries(out.cellAnswersByKind).map(([kind, value]) => [kind, [value.sameSixAsTheOwnHead, value.alsoSent]])) }, null, 1));
process.exit(0);
