// The rig's driver library (#1882): a Vite dev server as the workstation front, the engines through
// the cell's routing proxy, and observation that keeps header names and outcomes, never a value.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, firefox, webkit } from "playwright";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const CONTROL = process.env.RIG_CONTROL || "http://127.0.0.1:19081";
export const APP = "https://app1.spa-poc.test:8443";
export const APP_HOST = "app1.spa-poc.test";
export const engines = { chromium, firefox, webkit };

export async function control(pathAndQuery, method = "GET") {
  const response = await fetch(CONTROL + pathAndQuery, { method });
  if (!response.ok) throw new Error(`control ${pathAndQuery} answered ${response.status}`);
  return response.json();
}

// The paths the HTTP contract reserves outright (contracts/http-contract.md), as a dev-server proxy table.
export function reserved(target, options = {}) {
  const entry = { target, changeOrigin: false, secure: false, ...options };
  return {
    "^/bff(/|$|\\?)": entry,
    "^/api/": entry,
    "^/fragments/[^/]+/api/": entry,
    "^/signin-oidc(/|$|\\?)": entry,
    "^/signout-callback-oidc(/|$|\\?)": entry,
    "^/signout-oidc(/|$|\\?)": entry,
    "^/healthz$": entry,
    "^/readyz$": entry,
  };
}

// Front shape A: the dev server's own https and its proxy table.
export async function startFront({ port, proxy, https = true, allowedHosts = [APP_HOST], hmr, root = path.join(here, "spa"), logLevel = "warn" }) {
  const server = await createServer({
    configFile: false,
    root,
    logLevel,
    clearScreen: false,
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      allowedHosts,
      https: https ? { key: fs.readFileSync(process.env.RIG_KEY), cert: fs.readFileSync(process.env.RIG_CERT) } : undefined,
      proxy,
      hmr,
    },
  });
  await server.listen();
  return server;
}

export async function launch(name, proxyPort, extra = {}) {
  const browser = await engines[name].launch({
    headless: true,
    proxy: { server: `http://127.0.0.1:${proxyPort}` },
    // Playwright's Firefox did not start beside this workstation's own Firefox data; its Core
    // Foundation home is a scratch directory, so it reads and writes nothing of the user's.
    env: name === "firefox" && process.env.RIG_FFHOME ? { ...process.env, CFFIXED_USER_HOME: process.env.RIG_FFHOME } : undefined,
    ...extra,
  });
  return browser;
}

const SHOWN = ["sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user", "origin", "host", "upgrade", "traceparent"];

function cookieName(name) {
  const dot = name.indexOf(".");
  return dot < 0 ? name : name.slice(0, dot) + ".*";
}

function shortUrl(url) {
  try {
    const at = new URL(url);
    const keys = [...at.searchParams.keys()];
    return at.origin + at.pathname + (keys.length ? " ?[" + keys.join(",") + "]" : "");
  } catch {
    return "?";
  }
}

// Watches one page: every request with the headers the engine reports, every response, console, sockets.
export function watch(page) {
  const log = { requests: [], console: [], errors: [], sockets: [], failed: [] };
  page.on("request", (request) => {
    const entry = { method: request.method(), url: shortUrl(request.url()), type: request.resourceType(), nav: request.isNavigationRequest() };
    log.requests.push(entry);
    request.allHeaders().then((headers) => {
      entry.sent = {};
      for (const name of SHOWN) if (headers[name] !== undefined) entry.sent[name] = headers[name];
      entry.csrfHeader = headers["x-csrf-token"] !== undefined;
      entry.cookies = headers.cookie ? headers.cookie.split(";").map((pair) => cookieName(pair.split("=")[0].trim())) : [];
    }, () => {});
    request.response().then((response) => {
      if (response) entry.status = response.status();
    }, () => {});
  });
  page.on("requestfailed", (request) => log.failed.push({ method: request.method(), url: shortUrl(request.url()), failure: request.failure()?.errorText }));
  page.on("console", (message) => log.console.push({ type: message.type(), text: message.text().slice(0, 300) }));
  page.on("pageerror", (error) => log.errors.push(String(error.message).slice(0, 300)));
  page.on("websocket", (socket) => {
    const entry = { url: shortUrl(socket.url()), received: 0, sent: 0, closed: false, error: null };
    log.sockets.push(entry);
    socket.on("framereceived", () => entry.received++);
    socket.on("framesent", () => entry.sent++);
    socket.on("close", () => { entry.closed = true; });
    socket.on("socketerror", (error) => { entry.error = String(error).slice(0, 200); });
  });
  return log;
}

// The cookies a context holds for the app, with every attribute and no value.
export async function cookieShapes(context, origin = APP) {
  return (await context.cookies(origin)).map((cookie) => ({
    name: cookieName(cookie.name),
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    session: cookie.expires === -1,
  }));
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function settle(page, ms = 400) {
  try {
    await page.waitForLoadState("load", { timeout: 10000 });
  } catch { /* reported by the caller's next read */ }
  await sleep(ms);
}

// The cell's side of the exchanges since a mark: what arrived after the front.
export async function cellSince(mark) {
  const { exchanges } = await control(`/exchanges?from=${mark}`);
  return exchanges;
}

export async function cellMark() {
  return (await control("/exchanges?from=1000000")).count;
}

export async function lineMark() {
  return (await control("/lines?from=1000000")).count;
}

export async function linesSince(mark) {
  return (await control(`/lines?from=${mark}`)).lines;
}

export function brief(exchange) {
  const parts = [`${exchange.method} ${exchange.path}${exchange.query ? " ?" + exchange.query : ""} -> ${exchange.status}`];
  if (exchange.code) parts.push(`code=${exchange.code}`);
  if (exchange.location) parts.push(`location=${exchange.location}`);
  parts.push(`host=${exchange.sent.host}`);
  for (const name of ["origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-port", "x-forwarded-host", "upgrade", "traceparent"]) {
    if (exchange.sent[name] !== undefined) parts.push(`${name}=${exchange.sent[name]}`);
  }
  if (exchange.csrfHeader) parts.push("x-csrf-token=present");
  parts.push(`cookieHeaders=${exchange.cookieHeader} cookies=[${exchange.cookies.join(",")}]`);
  if (exchange.setCookie.length) parts.push(`set-cookie=[${exchange.setCookie.join(" | ")}]`);
  return parts.join("  ");
}

// A raw request over a socket, so the Host header and every other header are exactly the ones given.
export function rawRequest({ host, port, secure = false, servername, head }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername, rejectUnauthorized: false })
      : net.connect({ host, port });
    let data = "";
    socket.setTimeout(5000, () => { socket.destroy(); resolve({ timeout: true, data }); });
    socket.on(secure ? "secureConnect" : "connect", () => socket.write(head));
    socket.on("data", (chunk) => {
      data += chunk.toString("latin1");
    });
    socket.on("end", () => resolve({ data }));
    socket.on("close", () => resolve({ data }));
    socket.on("error", reject);
  });
}

export function statusOf(raw) {
  const line = (raw.data || "").split("\r\n")[0];
  return line;
}

export function headerNames(raw) {
  const head = (raw.data || "").split("\r\n\r\n")[0].split("\r\n").slice(1);
  return head.map((line) => line.split(":")[0].toLowerCase());
}
