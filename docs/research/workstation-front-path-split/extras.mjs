// Small checks for the rig list of #1882: the dev server's host check, and the protocol the front speaks.
import { control, reserved, startFront, launch, settle, rawRequest, statusOf, APP, APP_HOST } from "./lib.mjs";
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const out = {};
// 1. No allowedHosts: what the dev server answers a request that names the app host.
let front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`), allowedHosts: [] });
let answer = await rawRequest({ host: "127.0.0.1", port: FRONT_PORT, secure: true, servername: APP_HOST, head: `GET / HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nAccept: text/html\r\nConnection: close\r\n\r\n` });
out.noAllowedHosts = { document: statusOf(answer), body: (answer.data || "").split("\r\n\r\n")[1]?.slice(0, 160) };
answer = await rawRequest({ host: "127.0.0.1", port: FRONT_PORT, secure: true, servername: APP_HOST, head: `GET /bff/session HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n` });
out.noAllowedHosts.gatewayPath = statusOf(answer);
await front.close();
// 2. The protocol a browser negotiates with the front when a proxy table is set.
front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const browser = await launch("chromium", proxy.port);
const context = await browser.newContext({ ignoreHTTPSErrors: true });
const page = await context.newPage();
await page.goto(APP + "/", { waitUntil: "load" });
await settle(page, 500);
out.protocol = await page.evaluate(() => performance.getEntriesByType("navigation")[0].nextHopProtocol);
await browser.close();
await front.close();
front = await startFront({ port: FRONT_PORT, proxy: undefined });
const browser2 = await launch("chromium", proxy.port);
const page2 = await (await browser2.newContext({ ignoreHTTPSErrors: true })).newPage();
await page2.goto(APP + "/", { waitUntil: "load" });
out.protocolWithoutProxyTable = await page2.evaluate(() => performance.getEntriesByType("navigation")[0].nextHopProtocol);
await browser2.close();
await front.close();
console.log(JSON.stringify(out, null, 1));
process.exit(0);
