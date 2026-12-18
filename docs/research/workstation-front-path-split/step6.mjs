// Steps 5 (TLS re-origination) and 6 (the upgrade sent to the cell) of #1882.
//   1. The server name and Host the dev-server proxy sends when it re-originates TLS to an address.
//   2. A WebSocket upgrade on a path that is not an API route, sent to the gateway's own listener
//      as the load balancer would forward it, with no session and with a session.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { control, reserved, startFront, launch, settle, rawRequest, statusOf, headerNames, APP, APP_HOST, here } from "./lib.mjs";

const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const record = {};

// 1. Server name and Host.
const probe = `https://127.0.0.1:${info.sniProbe}`;
const shapes = {
  "target by address, Host kept": { target: probe, secure: false },
  "target by address, changeOrigin": { target: probe, secure: false, changeOrigin: true },
  "target by the name localhost, Host kept": { target: `https://localhost:${info.sniProbe}`, secure: false },
};
record.serverName = {};
for (const [name, entry] of Object.entries(shapes)) {
  const before = (await control("/sni")).length;
  const front = await startFront({ port: FRONT_PORT, proxy: { "^/__probe": entry } });
  const answer = await rawRequest({
    host: "127.0.0.1", port: FRONT_PORT, secure: true, servername: APP_HOST,
    head: `GET /__probe HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nConnection: close\r\n\r\n`,
  });
  await front.close();
  const seen = (await control("/sni")).slice(before);
  record.serverName[name] = { frontAnswered: statusOf(answer), cellSaw: seen };
}
console.log("--- serverName\n" + JSON.stringify(record.serverName, null, 1));

// 2. The upgrade at the gateway. A session's cookie pair is read from a signed-in context and kept
//    in this process's memory only: it is never printed and never written.
const front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const browser = await launch("chromium", proxy.port);
let cookieHeader = "";
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(APP + "/", { waitUntil: "load" });
  await settle(page, 500);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/signed-in", { timeout: 30000 }),
    page.evaluate(() => window.rig.login("/signed-in")),
  ]);
  await settle(page, 800);
  cookieHeader = (await context.cookies(APP)).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
} finally {
  await browser.close();
  await front.close();
}

const [gatewayHost, gatewayPort] = info.gateway.split(":");
function upgrade(target, withSession, extra = "") {
  return `GET ${target} HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n`
    + `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}\r\nSec-WebSocket-Protocol: vite-hmr\r\n`
    + `Origin: https://${APP_HOST}:8443\r\nSec-Fetch-Site: same-origin\r\nSec-Fetch-Mode: websocket\r\nSec-Fetch-Dest: websocket\r\n`
    + `X-Forwarded-Proto: https\r\nX-Forwarded-Port: 8443\r\nX-Forwarded-For: 198.51.100.7\r\n`
    + (withSession ? `Cookie: ${cookieHeader}\r\n` : "") + extra + "\r\n";
}

record.upgrade = {};
for (const target of ["/?token=rig", "/@vite/client", "/hmr", "/assets/app.43eda712.js"]) {
  for (const withSession of [false, true]) {
    const lines = (await control("/lines?from=1000000")).count;
    const answer = await rawRequest({ host: gatewayHost, port: Number(gatewayPort), head: upgrade(target, withSession) });
    const names = headerNames(answer);
    const body = (answer.data || "").split("\r\n\r\n").slice(1).join("\r\n\r\n");
    let code = null;
    try { code = JSON.parse(body.replace(/^[0-9a-f]+\r\n/i, "").replace(/\r\n0\r\n\r\n$/, "")).code ?? null; } catch { /* not JSON */ }
    const contentType = ((answer.data || "").match(/\r\ncontent-type: ([^\r]*)/i) || [])[1] || null;
    const line = (await control(`/lines?from=${lines}`)).lines[0];
    record.upgrade[`${target} ${withSession ? "with a session" : "no session"}`] = {
      status: statusOf(answer),
      switchedProtocols: /^HTTP\/1\.1 101/.test(answer.data || ""),
      upgradeHeaderInAnswer: names.includes("upgrade"),
      contentType,
      code,
      bodyIsTheFixtureDocument: body.includes("Fixture SPA app1"),
      requestLine: line ? `${line.route} ${line.status} rule=${line.rule}` : null,
      timedOut: answer.timeout === true,
    };
  }
}
cookieHeader = "";
console.log("--- upgrade\n" + JSON.stringify(record.upgrade, null, 1));

fs.mkdirSync(path.join(here, "results"), { recursive: true });
fs.writeFileSync(path.join(here, "results/step6.json"), JSON.stringify(record, null, 1));
process.exit(0);
