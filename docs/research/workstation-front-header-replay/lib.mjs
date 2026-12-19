// The driver library of the replay rig (#1900): the cell's control listener, a relay that stands for
// the reach to the cell (and can be taken down), the engines through the cell's routing proxy, the
// bundlers, and observation that keeps header names and outcomes. Nothing is intercepted: no
// page.route, no bypassCSP. The one thing added to a page is a listener for
// securitypolicyviolation events, kept apart from the console because an SPA author has no such
// listener.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import tls from "node:tls";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const FX = path.join(here, "fx");
export const CONTROL = process.env.RIG_CONTROL || "http://127.0.0.1:5199";
export const APP_HOST = "app1.spa-poc.test";
export const APP_AUTHORITY = APP_HOST + ":8443";
export const APP = "https://" + APP_AUTHORITY;
// Every fixed port is one this run was given: 8443, 5173 to 5199 and 15173.
export const PORTS = { front: 8443, vite: 5173, webpack: 5174, relay: 5190, control: 5199 };
export const ENGINES = { chromium, firefox, webkit };
export const ENGINE_NAMES = (process.env.RIG_ENGINES || "chromium,firefox,webkit").split(",");
process.env.RIG_KEY ||= path.join(here, "tls/key.pem");
process.env.RIG_CERT ||= path.join(here, "tls/cert.pem");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function control(pathAndQuery, method = "GET") {
  const response = await fetch(CONTROL + pathAndQuery, { method });
  if (!response.ok) throw new Error(`control ${pathAndQuery} answered ${response.status}`);
  return response.json();
}
export const cellMark = async () => (await control("/exchanges?from=1000000")).count;
export const cellSince = async (mark) => (await control(`/exchanges?from=${mark}`)).exchanges;
export const lineMark = async () => (await control("/lines?from=1000000")).count;
export const linesSince = async (mark) => (await control(`/lines?from=${mark}`)).lines;

export function brief(exchange) {
  const parts = [`${exchange.method} ${exchange.path}${exchange.query ? " ?" + exchange.query : ""} -> ${exchange.status}`];
  if (exchange.code) parts.push(`code=${exchange.code}`);
  if (exchange.location) parts.push(`location=${scrubPorts(exchange.location)}`);
  for (const name of ["origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"]) if (exchange.sent[name] !== undefined) parts.push(`${name}=${exchange.sent[name]}`);
  if (exchange.csrfHeader) parts.push("x-csrf-token=present");
  parts.push(`cookies=[${exchange.cookies.join(",")}]`);
  if (exchange.setCookie.length) parts.push(`set-cookie=[${exchange.setCookie.map((cookie) => cookie.split("=")[0]).join(",")}]`);
  return parts.join("  ");
}

// The reach from the workstation to the cell's load balancer, as a loopback relay: the front is given
// this port, as a front would be given a tunnel's. down() makes the cell unreachable; up() restores it.
export async function startRelay(port = PORTS.relay) {
  const info = await control("/info");
  const [host, target] = info.tls.split(":");
  const sockets = new Set();
  let server = null;
  const up = () => new Promise((resolve, reject) => {
    if (server) return resolve();
    server = net.createServer((socket) => {
      const to = net.connect(Number(target), host);
      sockets.add(socket); sockets.add(to);
      socket.pipe(to); to.pipe(socket);
      const end = () => { socket.destroy(); to.destroy(); sockets.delete(socket); sockets.delete(to); };
      socket.on("error", end); to.on("error", end); socket.on("close", end); to.on("close", end);
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const down = () => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    if (!server) return resolve();
    server.close(() => resolve());
    server = null;
  });
  await up();
  return { port, cell: { host: "127.0.0.1", port }, info, up, down };
}

// The suite's RoutingProxy (tests/e2e/Stack/FragmentsBrowsers.cs), started by the cell's control
// listener: a CONNECT for a name under spa-poc.test goes to the front's loopback port.
export const routingProxy = async (frontPort = PORTS.front) => (await control(`/proxy?port=${frontPort}`, "POST")).port;

export function launch(name, proxyPort) {
  const home = process.env.RIG_FFHOME || path.join(here, "ffhome");
  fs.mkdirSync(home, { recursive: true });
  return ENGINES[name].launch({
    headless: true,
    proxy: { server: `http://127.0.0.1:${proxyPort}` },
    // Playwright's Firefox does not start beside this workstation's own Firefox data (#1411); its
    // Core Foundation home is a scratch directory.
    env: name === "firefox" ? { ...process.env, CFFIXED_USER_HOME: home } : undefined,
  });
}

// A query string keeps its keys and loses its values, wherever it appears in a text.
export function scrub(text) {
  return String(text)
    .replace(/([?&])([A-Za-z0-9_.\-%]+)=[^&\s"'<>)\]]*/g, "$1$2=<v>")
    .replace(/data:([a-z0-9\/+.\-]+);base64,[A-Za-z0-9+\/=\u2026]+/g, "data:$1;base64,<bytes>")
    .replace(/<bytes>\s*\u2026\s*[A-Za-z0-9+\/=]+/g, "<bytes>")
    .replace(/blob:(https?:\/\/[^/\s]+\/)[0-9a-f-]{36}/g, "blob:$1<id>")
    .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>");
}
const cookieName = (name) => { const dot = name.indexOf("."); return dot < 0 ? name : name.slice(0, dot) + ".*"; };
function shortUrl(url) {
  try {
    const at = new URL(url);
    if (at.protocol === "data:" || at.protocol === "blob:") return at.protocol;
    const keys = [...at.searchParams.keys()];
    return at.origin.replace(/127\.0\.0\.1:\d+/, "127.0.0.1:<port>") + at.pathname + (keys.length ? " ?[" + keys.join(",") + "]" : "");
  } catch { return "?"; }
}

// Values that must never reach a saved file: collected in memory with the name they travelled under,
// compared at save, never printed. A query key on this list carries a path, a name or a build
// timestamp and is not collected: its value legitimately appears in a result (a returnUrl is the path
// the run landed on).
const PLAIN_KEYS = new Set(["returnUrl", "redirect_uri", "post_logout_redirect_uri", "client_id", "scope", "response_type", "response_mode", "resource", "t", "v", "import", "url", "worker", "inline", "tab", "x"]);
const secrets = new Map();
function noteUrlSecrets(url) {
  try { for (const [key, value] of new URL(url).searchParams) if (value.length >= 8 && !PLAIN_KEYS.has(key)) secrets.set(value, "query:" + key); } catch { /* not a URL */ }
}
export async function noteCookieSecrets(context) {
  for (const cookie of await context.cookies()) if (cookie.value.length >= 8) secrets.set(cookie.value, "cookie:" + cookieName(cookie.name));
}

export async function newContext(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.addInitScript(() => {
    window.__rigViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      const blocked = event.blockedURI || "";
      window.__rigViolations.push({
        directive: event.effectiveDirective,
        disposition: event.disposition,
        blocked: /^(data|blob)/.test(blocked) ? blocked.slice(0, 5) : blocked.split("?")[0].replace(/^https?:\/\/[^/]+/, "").slice(0, 60) || blocked.slice(0, 20),
        sample: (event.sample || "").slice(0, 30),
      });
    });
  });
  return context;
}

// Watches one page: what the engine's console printed, in full, and the requests it made.
export function watch(page) {
  const log = { requests: [], console: [], errors: [], sockets: [], failed: [] };
  page.on("request", (request) => {
    noteUrlSecrets(request.url());
    const entry = { method: request.method(), url: shortUrl(request.url()), type: request.resourceType(), nav: request.isNavigationRequest() };
    log.requests.push(entry);
    request.response().then((response) => { if (response) entry.status = response.status(); }, () => {});
  });
  page.on("requestfailed", (request) => log.failed.push({ method: request.method(), url: shortUrl(request.url()), failure: request.failure()?.errorText }));
  // `at` is the source position the engine attaches to the line, which an SPA author's console shows
  // beside it: the file's path and the line, never a query.
  page.on("console", (message) => {
    if (message.type() === "debug") return;
    // A console line can quote a URL that never became a request (a blocked redirect): its query
    // values are collected for the scan before the text is scrubbed.
    for (const match of message.text().matchAll(/[?&]([A-Za-z0-9_.\-%]+)=([^&\s"'<>)\]]{8,})/g)) if (!PLAIN_KEYS.has(match[1])) secrets.set(match[2], "console:" + match[1]);
    const where = message.location();
    let at = null;
    try { if (where?.url) at = new URL(where.url).pathname.replace(/-[A-Za-z0-9_-]{8}\.(js|css)$/, "-<hash>.$1").replace(/\.[a-f0-9]{16,20}\./, ".<hash>.") + ":" + where.lineNumber; } catch { /* no position */ }
    log.console.push({ type: message.type(), at, text: scrub(message.text()).slice(0, 1500) });
  });
  page.on("pageerror", (error) => log.errors.push(scrub(String(error.message)).slice(0, 400)));
  page.on("websocket", (socket) => {
    noteUrlSecrets(socket.url());
    const entry = { url: shortUrl(socket.url()), received: 0, closed: false, error: null };
    log.sockets.push(entry);
    socket.on("framereceived", () => entry.received++);
    socket.on("close", () => { entry.closed = true; });
    socket.on("socketerror", (error) => { entry.error = scrub(String(error)).slice(0, 200); });
  });
  return log;
}

// Identical console lines once, with a count, hashed file names made alike.
export function grouped(lines) {
  const counts = new Map();
  for (const line of lines) {
    const key = line.type + (line.at ? " @" + line.at : "") + ": " + line.text.replace(/'sha256-[A-Za-z0-9+\/=]+'/g, "'sha256-<hash>'").replace(/-[A-Za-z0-9_-]{8}\.(js|css|png|woff2)/g, "-<hash>.$1").replace(/\.[a-f0-9]{16,20}\./g, ".<hash>.").replace(/:\d+:\d+/g, ":<l>:<c>");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([text, n]) => ({ n, text }));
}

// Violation events as "directive <- blocked (disposition)" with counts. For analysis, not what an SPA author sees.
export function violationSet(violations) {
  if (!Array.isArray(violations)) return violations;
  const counts = new Map();
  for (const v of violations) {
    const what = v.blocked === "inline" || v.blocked === "eval" || v.blocked === "wasm-eval" ? v.blocked : (v.blocked || "inline").replace(/-[A-Za-z0-9_-]{8}\./g, "-<hash>.").replace(/\.[a-f0-9]{16,20}\./g, ".<hash>.");
    const key = `${v.directive} <- ${what} (${v.disposition})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => (n > 1 ? `${key} x${n}` : key)).sort();
}
export const violations = async (page) => violationSet(await page.evaluate(() => window.__rigViolations ?? null).catch(() => null));

export async function cookieShapes(context, origin = APP) {
  return (await context.cookies(origin)).map((cookie) => ({
    name: cookieName(cookie.name), path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, session: cookie.expires === -1,
  }));
}

// The six replayed header names (and the report-only form), as an engine reports them on a response.
const SIX = ["content-security-policy", "content-security-policy-report-only", "x-content-type-options", "referrer-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "strict-transport-security"];
export async function setOn(response) {
  if (!response) return null;
  const headers = await response.allHeaders();
  return {
    status: response.status(),
    names: Object.keys(headers).sort(),
    set: Object.fromEntries(SIX.filter((name) => headers[name] !== undefined).map((name) => [name, scrubPorts(headers[name])])),
  };
}
// The policy names the test provider's loopback origin, whose port is picked at each start of the cell.
export const scrubPorts = (value) => String(value).replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>");

export async function settle(page, ms = 600) {
  try { await page.waitForLoadState("load", { timeout: 10000 }); } catch { /* the caller's next read reports it */ }
  await sleep(ms);
}
// Sign-in from the page through the reference client, as the path-split rig did it.
export async function signIn(page, context, returnUrl) {
  const target = new URL(returnUrl, APP).pathname;
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === "/signin-oidc", { timeout: 30000 }),
    page.evaluate((to) => window.rig.login(to), returnUrl),
  ]);
  await page.waitForURL((url) => url.pathname === target && url.host === APP_AUTHORITY, { timeout: 30000 });
  await settle(page, 900);
  await noteCookieSecrets(context);
  const at = new URL(page.url());
  return at.pathname + at.search + at.hash;
}

export const probes = (page, timeout = 15000) => page.waitForFunction(() => window.__rig && window.__rig.done, null, { timeout }).then(() => page.evaluate(() => window.__rig.results), () => "the fixture's probes did not finish");

// --- the bundlers -------------------------------------------------------------------------------
const started = [];
export function startProcess(name, argv, { env = {}, cwd = FX, ready, timeout = 60000 }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, argv, { cwd, env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const handle = { name, proc, output: "" };
    started.push(handle);
    const timer = setTimeout(() => reject(new Error(`${name} not ready: ${handle.output.slice(-800)}`)), timeout);
    const onData = (chunk) => { handle.output += chunk.toString(); if (ready.test(handle.output)) { clearTimeout(timer); resolve(handle); } };
    proc.stdout.on("data", onData); proc.stderr.on("data", onData);
    proc.on("exit", (code) => { handle.exited = code; });
  });
}
export async function stopProcess(handle) {
  if (!handle || handle.exited !== undefined) return;
  await new Promise((resolve) => { handle.proc.once("exit", resolve); handle.proc.kill("SIGTERM"); setTimeout(() => handle.proc.kill("SIGKILL"), 3000).unref(); });
}
export async function stopAll() { for (const handle of started.splice(0).reverse()) await stopProcess(handle); }
process.on("exit", () => { for (const handle of started) if (handle.exited === undefined) handle.proc.kill("SIGKILL"); });

const bin = (relative) => path.join(here, "node_modules", relative);
// "Stock" here: each dev server at its defaults but for the settings named in `env`, and for two this
// run could not leave alone: the port (one this run was given) and a loopback listen address.
export const startVite = (env = {}) => startProcess("vite", [bin("vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(PORTS.vite), "--strictPort"], { env, ready: /ready in|Local:/ });
export const startWebpack = (variant, env = {}) => startProcess("webpack-dev-server", [bin("webpack/bin/webpack.js"), "serve"], { env: { RIG_WEBPACK: variant, RIG_PORT: String(PORTS.webpack), ...env }, ready: /compiled (successfully|with)/ });
export function build(kind, out, env = {}) {
  const argv = kind === "vite" ? [bin("vite/bin/vite.js"), "build"] : [bin("webpack/bin/webpack.js")];
  const run = spawnSync(process.execPath, argv, { cwd: FX, env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", RIG_OUT: out, ...(kind === "webpack" ? { RIG_WEBPACK: "build" } : {}), ...env }, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`${kind} build failed: ${(run.stderr || run.stdout).slice(-600)}`);
  return path.join(FX, out);
}
export const startWatchBuild = (kind, out, env = {}) => kind === "vite"
  ? startProcess("vite build --watch", [bin("vite/bin/vite.js"), "build", "--watch"], { env: { RIG_OUT: out, ...env }, ready: /built in/ })
  : startProcess("webpack --watch", [bin("webpack/bin/webpack.js"), "--watch"], { env: { RIG_OUT: out, RIG_WEBPACK: "build", ...env }, ready: /compiled (successfully|with)/ });

// --- raw requests, so that Host and every other header are exactly the ones written ----------------
export function rawRequest({ host = "127.0.0.1", port, servername = APP_HOST, head, secure = true }) {
  return new Promise((resolve) => {
    const socket = secure ? tls.connect({ host, port, servername, rejectUnauthorized: false }) : net.connect({ host, port });
    let data = "";
    socket.setTimeout(5000, () => { socket.destroy(); resolve({ timeout: true, data }); });
    socket.on(secure ? "secureConnect" : "connect", () => socket.write(head));
    socket.on("data", (chunk) => { data += chunk.toString("latin1"); });
    socket.on("close", () => resolve({ data }));
    socket.on("error", (error) => resolve({ error: error.code, data }));
  });
}
// A raw answer as status, header names and the values of the headers a replay is about. Set-Cookie
// is reduced to cookie names; a body is reduced to its problem code.
const VALUES = [...SIX, "cache-control", "content-type", "www-authenticate", "allow", "vary", "access-control-allow-origin", "x-powered-by", "location"];
export function parseRaw(raw) {
  if (raw.error || !raw.data) return { error: raw.error || (raw.timeout ? "timeout" : "no answer") };
  const [head, ...rest] = raw.data.split("\r\n\r\n");
  const lines = head.split("\r\n");
  const headers = lines.slice(1).map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]);
  const body = rest.join("\r\n\r\n");
  const code = /"code"\s*:\s*"([a-z_]+)"/.exec(body)?.[1] ?? null;
  const values = {};
  for (const [name, value] of headers) {
    if (!VALUES.includes(name)) continue;
    values[name] = name === "location" ? shortUrl(new URL(value, APP).href) : scrubPorts(value);
  }
  return {
    status: Number(lines[0].split(" ")[1]),
    code,
    names: [...new Set(headers.map(([name]) => name))].sort(),
    values,
    setCookieNames: headers.filter(([name]) => name === "set-cookie").map(([, value]) => cookieName(value.split("=")[0])),
  };
}
export const head = (method, target, extra = [], host = APP_AUTHORITY) => `${method} ${target} HTTP/1.1\r\nHost: ${host}\r\n${extra.map((line) => line + "\r\n").join("")}Connection: close\r\n\r\n`;

// --- saving ---------------------------------------------------------------------------------------
// A result is written only if no collected cookie value or query value appears in it. The check
// says found or not found and never prints a value.
export function save(name, data) {
  const text = JSON.stringify(data, null, 1);
  const found = new Set();
  for (const [secret, carriedAs] of secrets) if (text.includes(secret)) found.add(carriedAs);
  if (found.size > 0) throw new Error(`refusing to save ${name}: a collected value was found in the result, carried as ${[...found].join(", ")}`);
  const kinds = [...new Set(secrets.values())].sort();
  const withScan = JSON.stringify({ ...data, valueScan: { collectedInMemory: secrets.size, carriedAs: kinds, foundInThisFile: "none" } }, null, 1);
  fs.mkdirSync(path.join(here, "results"), { recursive: true });
  fs.writeFileSync(path.join(here, "results", name), withScan + "\n");
  console.log(`saved results/${name} (${secrets.size} values checked, none found)`);
}

export async function phase(record, name, run) {
  try { record[name] = await run(); } catch (error) { record[name] = { failed: scrub(String(error.message).split("\n")[0]).slice(0, 300) }; }
  return record[name];
}
