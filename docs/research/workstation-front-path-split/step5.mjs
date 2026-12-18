// Step 5 of #1882, Chromium only: what the front must keep exactly. One front per misconfiguration,
// the same short flow through each, and for every refusal the status, the code, what the page and
// the console show, and the rule id on the gateway's request line.
//   node step5.mjs [variant ...]
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import crypto from "node:crypto";
import { chromium } from "playwright";
import { control, reserved, startFront, launch, watch, cookieShapes, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, APP_HOST, here } from "./lib.mjs";

const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const target = `https://${info.tls}`;

const onRequest = (change) => ({ configure: (proxy) => proxy.on("proxyReq", (proxyReq, request) => change(proxyReq, request)) });
const onResponse = (change) => ({
  configure: (proxy) => proxy.on("proxyRes", (proxyRes) => {
    const set = proxyRes.headers["set-cookie"];
    if (set) proxyRes.headers["set-cookie"] = set.map(change);
  }),
});
function without(table, key) {
  const copy = { ...table };
  delete copy[key];
  return copy;
}

// The certificate the cell's stand-in presents, read from the listener, for the trusted variant.
function cellCertificate() {
  return new Promise((resolve, reject) => {
    const [host, port] = info.tls.split(":");
    const socket = tls.connect({ host, port: Number(port), servername: APP_HOST, rejectUnauthorized: false }, () => {
      const der = socket.getPeerCertificate(true).raw;
      socket.end();
      resolve(`-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`);
    });
    socket.on("error", reject);
  });
}
const cellPem = await cellCertificate();
const [cellHost, cellPort] = info.tls.split(":");

const variants = {
  "baseline": { proxy: reserved(target) },
  "host-rewritten": { proxy: reserved(target, { changeOrigin: true }) },
  "host-rewritten-to-the-cell-name": { proxy: reserved(target, { headers: { host: "cell.estate.example" } }) },
  "wrong-port": { proxy: reserved(target), url: `https://${APP_HOST}:${FRONT_PORT}` },
  "front-without-tls": { proxy: reserved(target), https: false, url: `http://${APP_HOST}:8443`, resolver: true },
  "fetch-metadata-dropped": { proxy: reserved(target, onRequest((proxyReq) => { for (const name of ["sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user"]) proxyReq.removeHeader(name); })) },
  "origin-set-to-the-cell": { proxy: reserved(target, { headers: { Origin: target } }) },
  "origin-removed": { proxy: reserved(target, onRequest((proxyReq) => proxyReq.removeHeader("origin"))) },
  "forwarded-added": { proxy: reserved(target, { xfwd: true }) },
  "forwarded-forged": { proxy: reserved(target, { headers: { "X-Forwarded-Proto": "http", "X-Forwarded-Host": "other.example", "X-Forwarded-Port": "80", "X-Forwarded-For": "203.0.113.9" } }) },
  "cookie-path-rewritten": { proxy: reserved(target, { cookiePathRewrite: { "/": "/app" } }) },
  "cookie-domain-added": { proxy: reserved(target, onResponse((cookie) => cookie + `; Domain=${APP_HOST}`)) },
  "cookie-secure-dropped": { proxy: reserved(target, onResponse((cookie) => cookie.replace(/;\s*secure/i, ""))) },
  "cookie-sent-twice": { proxy: reserved(target, onRequest((proxyReq) => { const cookie = proxyReq.getHeader("cookie"); if (cookie) proxyReq.setHeader("cookie", `${cookie}; ${cookie}`); })) },
  "cell-certificate-checked-untrusted": { proxy: reserved(target, { secure: true }) },
  "cell-certificate-checked-trusted": { proxy: reserved({ protocol: "https:", host: cellHost, port: Number(cellPort), ca: cellPem }, { secure: true }) },
  "callback-path-not-sent-on": { proxy: without(reserved(target), "^/signin-oidc(/|$|\\?)") },
  "signout-callback-not-sent-on": { proxy: without(reserved(target), "^/signout-callback-oidc(/|$|\\?)") },
  "prefix-keys": { proxy: { "/bff": { target, secure: false }, "/api": { target, secure: false }, "/signin-oidc": { target, secure: false }, "/signout-callback-oidc": { target, secure: false } }, probes: true },
};

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(variants);
const out = {};

async function read(page, expression, argument) {
  return page.evaluate(expression, argument).catch((error) => ({ evaluateFailed: String(error.message).split("\n")[0].slice(0, 200) }));
}

for (const name of names) {
  const variant = variants[name];
  const record = (out[name] = {});
  const front = await startFront({ port: FRONT_PORT, proxy: variant.proxy, https: variant.https !== false });
  const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
  const base = variant.url || APP;
  const browser = variant.resolver
    ? await chromium.launch({ headless: true, args: ["--no-proxy-server", `--host-resolver-rules=MAP ${APP_HOST}:8443 127.0.0.1:${FRONT_PORT}`] })
    : await launch("chromium", proxy.port);
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const log = watch(page);
    const mark = await cellMark();
    const lines = await lineMark();

    const response = await page.goto(base + "/", { waitUntil: "load" }).catch((error) => ({ failed: String(error.message).split("\n")[0].slice(0, 200) }));
    await settle(page, 800);
    record.document = response.failed ? response : { status: response.status() };
    record.spaSawFirst = await read(page, () => window.rigLog);
    record.sessionRead = await read(page, () => window.rig.raw("/bff/session", { headers: { Accept: "application/json" } }));

    // Sign-in, as the reference client starts it, bounded: a front that breaks it leaves the page somewhere else.
    const from = log.requests.length;
    await read(page, () => window.rig.login("/after-sign-in"));
    await page.waitForURL((url) => url.pathname === "/after-sign-in", { timeout: 8000 }).catch(() => {});
    await settle(page, 1000);
    const at = new URL(page.url());
    record.signIn = {
      landed: at.origin + at.pathname,
      title: await page.title().catch(() => null),
      bodyStart: (await page.evaluate(() => document.body && document.body.innerText.slice(0, 120)).catch(() => null)),
      navigations: log.requests.slice(from).filter((request) => request.nav).map((request) => `${request.method} ${request.url} -> ${request.status}`),
    };
    record.cookies = (await cookieShapes(context, base)).map((cookie) => `${cookie.name} path=${cookie.path} secure=${cookie.secure} sameSite=${cookie.sameSite}`);

    if (await page.evaluate(() => typeof window.rig === "object").catch(() => false)) {
      record.sessionAfter = await read(page, () => window.rig.raw("/bff/session", { headers: { Accept: "application/json" } }));
      record.get = await read(page, () => window.rig.raw("/api/orders/whoami"));
      record.post = await read(page, () => window.rig.send("/api/echo/anything", "POST").catch((error) => ({ error: String(error.message) })));
      if (variant.probes || name === "baseline") {
        record.probes = {};
        for (const probe of ["/BFF/session", "/bffoo", "/apiary", "/api", "/bff", "/signin-oidcx", "/healthz", "/readyz", "/signout-oidc", "/fragments/abc/api/orders/whoami", "/fragments/abc/app.js"]) {
          record.probes[probe] = await read(page, (to) => window.rig.raw(to, { headers: { Accept: "application/json" } }), probe);
        }
      }
      if (name === "baseline") {
        // A sampled traceparent the page sends, on an answered request and on a refusal.
        const ok = "00-" + crypto.randomBytes(16).toString("hex") + "-" + crypto.randomBytes(8).toString("hex") + "-01";
        const refused = "00-" + crypto.randomBytes(16).toString("hex") + "-" + crypto.randomBytes(8).toString("hex") + "-01";
        const traceMark = await lineMark();
        await read(page, (value) => window.rig.raw("/bff/session", { headers: { traceparent: value } }), ok);
        await read(page, (value) => window.rig.raw("/api/echo/anything", { method: "POST", body: "{}", headers: { traceparent: value } }), refused);
        await sleep(500);
        const traced = await linesSince(traceMark);
        record.traceparent = {
          answered: { sent: ok.split("-")[1], line: traced.find((line) => line.trace_id === ok.split("-")[1]) || null },
          refused: { sent: refused.split("-")[1], line: traced.find((line) => line.trace_id === refused.split("-")[1]) || null },
          lineFields: traced[0]?.fields,
        };
      }
      // Logout as the reference client makes it.
      const fromLogout = log.requests.length;
      await read(page, () => window.rig.logout());
      await sleep(2500);
      await settle(page, 800);
      record.logout = {
        landed: new URL(page.url()).origin + new URL(page.url()).pathname,
        bodyStart: (await page.evaluate(() => document.body && document.body.innerText.slice(0, 120)).catch(() => null)),
        navigations: log.requests.slice(fromLogout).filter((request) => request.nav).map((request) => `${request.method} ${request.url} -> ${request.status}`),
        cookiesAfter: (await cookieShapes(context, base)).map((cookie) => cookie.name),
      };
    }

    await sleep(300);
    record.cell = (await cellSince(mark)).map(brief);
    record.requestLines = (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`);
    record.console = log.console.filter((line) => line.type !== "debug");
    record.pageErrors = log.errors;
    record.failedRequests = log.failed;
  } catch (error) {
    record.failed = String(error.message).split("\n")[0].slice(0, 300);
  } finally {
    await browser.close();
    await front.close();
  }
  console.log(`\n================ ${name}\n${JSON.stringify(record, null, 1)}`);
}

fs.mkdirSync(path.join(here, "results"), { recursive: true });
const file = path.join(here, "results/step5.json");
const merged = fs.existsSync(file) ? { ...JSON.parse(fs.readFileSync(file, "utf8")), ...out } : out;
fs.writeFileSync(file, JSON.stringify(merged, null, 1));
process.exit(0);
