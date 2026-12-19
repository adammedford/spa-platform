// The rig's driver library (#1899). Everything here runs inside the rig's container.
//
// No certificate error is ignored anywhere in this rig: no browser context is given
// ignoreHTTPSErrors, no Node client is given rejectUnauthorized: false, and the dev-server proxy's
// `secure` stays true. open() refuses an option that would ignore one.
//
// What a script records is header names, cookie names with their random tail cut, statuses, codes
// and outcomes. Values the driver needs in order to look for them in a log (Needles) stay in this
// process's memory and are never printed or written.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { chromium, firefox, webkit } from "playwright";

export const CONTROL = "http://127.0.0.1:19081";
export const APP_HOST = "app1.spa-poc.test";
export const APP = `https://${APP_HOST}:8443`;
export const RUN = "/rig/run";
export const RESULTS = `${RUN}/results`;
export const WS_CERTS = "/certs/ws";
export const LABEL_FILE = "/rig/spa/src/label.js";
export const engines = { chromium, firefox, webkit };
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function engineNames(argv = process.argv.slice(2)) {
  const named = argv.filter((name) => engines[name]);
  return named.length ? named : ["chromium", "firefox", "webkit"];
}

export function save(name, record) {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, name), JSON.stringify({ savedAtUtc: new Date().toISOString(), ...record }, null, 1) + "\n");
}

// ---- what is never written ---------------------------------------------------------------------

const cutTail = (name) => (name.indexOf(".") < 0 ? name : name.slice(0, name.indexOf(".")) + ".*");
export const cookieName = cutTail;

// A URL as origin and path, with the names of its query parameters and no value.
export function shortUrl(url) {
  try {
    const at = new URL(url);
    if (at.origin === "null") return at.protocol + (at.protocol === "about:" ? at.pathname : ""); // an engine's own error page, or about:blank
    const keys = [...at.searchParams.keys()];
    return at.origin + at.pathname + (keys.length ? " ?[" + keys.join(",") + "]" : "") + (at.hash ? " #fragment" : "");
  } catch {
    return "?";
  }
}

// Free text from an engine or from Playwright (an error, a console line): one line, every query
// string cut, every login-state cookie name's tail cut, every path under a home directory cut.
export function scrub(text) {
  return String(text).split("\n")[0]
    .replace(/\?[^\s"'<>)\]]+/g, "?[query]")
    .replace(/(__Host-spa-(?:corr|nonce))\.[^\s"'“”‘’;,)]+/g, "$1.*")
    .replace(/\/(Users|home|root|private|var|tmp|rig)\/\S*/g, "<path>")
    .slice(0, 260);
}

// ---- the cell's control listener ----------------------------------------------------------------

export async function control(pathAndQuery, method = "GET") {
  const response = await fetch(CONTROL + pathAndQuery, { method });
  if (!response.ok) throw new Error(`control ${pathAndQuery} answered ${response.status}`);
  return response.json();
}
export const cellMark = async () => (await control("/exchanges?from=1000000")).count;
export const cellSince = async (mark) => (await control(`/exchanges?from=${mark}`)).exchanges;
export const sniMark = async () => (await control("/sni?from=1000000")).count;
export const sniSince = async (mark) => (await control(`/sni?from=${mark}`)).names;
export const lineMark = async () => (await control("/lines?from=1000000")).count;
export const linesSince = async (mark) => (await control(`/lines?from=${mark}`)).lines;

// One exchange as the load-balancer stand-in saw it arrive, in one line.
export function brief(exchange) {
  const parts = [`${exchange.method} ${exchange.path}${exchange.query ? " ?" + exchange.query : ""} -> ${exchange.status}`];
  if (exchange.code) parts.push(`code=${exchange.code}`);
  if (exchange.location) parts.push(`location=${exchange.location}`);
  parts.push(`host=${exchange.sent.host}`);
  for (const name of ["origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-port", "x-forwarded-host", "upgrade", "via"]) {
    if (exchange.sent[name] !== undefined) parts.push(`${name}=${exchange.sent[name]}`);
  }
  if (exchange.csrfHeader) parts.push("x-csrf-token=present");
  parts.push(`cookies=[${exchange.cookies.join(",")}]`);
  if (exchange.setCookie.length) parts.push(`set-cookie=[${exchange.setCookie.join(" | ")}]`);
  if (exchange.hsts) parts.push(`strict-transport-security=${exchange.hsts}`);
  return parts.join("  ");
}

// The same exchange as a record a comparison can be made over: no value but the fixed ones.
export function shape(exchange) {
  return {
    request: `${exchange.method} ${exchange.path}`,
    status: exchange.status,
    code: exchange.code ?? null,
    host: exchange.sent.host,
    requestHeaderNames: exchange.requestHeaderNames,
    fetchMetadata: [exchange.sent["sec-fetch-site"], exchange.sent["sec-fetch-mode"], exchange.sent["sec-fetch-dest"]].join("/"),
    origin: exchange.sent.origin ?? null,
    csrfHeader: exchange.csrfHeader,
    cookies: [...exchange.cookies].sort(),
    responseHeaderNames: exchange.responseHeaderNames,
    setCookie: exchange.setCookie.map((line) => line.replace(/expires=(?!Thu, 01 Jan 1970)[^;]+/, "expires=<a time>")),
    hsts: exchange.hsts ?? null,
  };
}

// ---- the front ---------------------------------------------------------------------------------

function portOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}
export const frontListening = () => portOpen(8443, "127.0.0.1");

// The dev server as its own process, started as an SPA author starts it: the vite command and a
// configuration file. Its standard output and error go to one log file under /rig/run.
//   leaf          which of /certs/ws/front-*.crt it presents
//   ca            the PEM file given to the hop to the cell as its trust root; null gives none
//   extraCa       a PEM file named in NODE_EXTRA_CA_CERTS for the dev server's process
//   target        the address of the cell's load-balancer stand-in
//   changeOrigin  the dev-server proxy's host rewrite
//   debug         a value for DEBUG, e.g. "vite:proxy"; unset is the dev server's default logging
export async function startFront({ label, leaf = "front-1", ca = `${WS_CERTS}/ca-estate.crt`, extraCa = null, target = null, changeOrigin = false, debug = null } = {}) {
  if (await frontListening()) throw new Error("something already listens on 127.0.0.1:8443");
  const log = `${RUN}/front-${label}.log`;
  const seen = `${RUN}/front-${label}.seen.jsonl`;
  fs.writeFileSync(seen, "");
  const fd = fs.openSync(log, "w");
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    RIG_FRONT_KEY: `${WS_CERTS}/${leaf}.key`,
    RIG_FRONT_CERT: `${WS_CERTS}/${leaf}.crt`,
    RIG_SEEN: seen,
  };
  if (ca) env.RIG_CELL_CA = ca;
  if (extraCa) env.NODE_EXTRA_CA_CERTS = extraCa;
  if (target) env.RIG_CELL_TARGET = target;
  if (changeOrigin) env.RIG_CHANGE_ORIGIN = "1";
  if (debug) env.DEBUG = debug;
  const child = spawn("node", ["node_modules/vite/bin/vite.js", "--config", "/rig/front/vite.config.mjs"], { cwd: "/rig", env, stdio: ["ignore", fd, fd] });
  fs.closeSync(fd);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  for (let tries = 0; tries < 100 && !(await frontListening()); tries++) {
    if (child.exitCode !== null) throw new Error(`the dev server exited at start: ${scrub(fs.readFileSync(log, "utf8").trim().split("\n").pop() || "")}`);
    await sleep(200);
  }
  if (!(await frontListening())) throw new Error("the dev server did not listen on 127.0.0.1:8443");
  return {
    log,
    seen,
    settings: { leaf, ca: ca ? path.basename(ca) : null, extraCa: extraCa ? path.basename(extraCa) : null, target: target || "https://cell.rig.internal:8443 (default)", changeOrigin, debug },
    seenMark: () => fs.readFileSync(seen, "utf8").split("\n").filter(Boolean).length,
    seenSince: (mark) => fs.readFileSync(seen, "utf8").split("\n").filter(Boolean).slice(mark).map((line) => JSON.parse(line)),
    logText: () => fs.readFileSync(log, "utf8"),
    stop: async () => {
      child.kill("SIGTERM");
      await exited;
      for (let tries = 0; tries < 50 && (await frontListening()); tries++) await sleep(100);
    },
  };
}

// A request to the front from a Node client that verifies the front's certificate against the
// `front` authority alone and sends what a same-origin fetch sends. Not an engine: it is for the
// rows where only the hop from the front to the cell is varied.
export function frontRequest(pathname, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve) => {
    const request = https.request({
      host: "127.0.0.1",
      port: 8443,
      servername: APP_HOST,
      ca: fs.readFileSync(`${WS_CERTS}/ca-front.crt`),
      method,
      path: pathname,
      agent: false,
      headers: { Host: `${APP_HOST}:8443`, Accept: "application/json", "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty", ...headers },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        let code = null;
        try { const parsed = JSON.parse(body); if (typeof parsed.code === "string") code = parsed.code; } catch { /* not JSON */ }
        resolve({ status: response.statusCode, code, contentType: response.headers["content-type"] || null, headerNames: Object.keys(response.headers).sort(), bytes: body.length });
      });
    });
    request.on("error", (error) => resolve({ error: error.code || scrub(error.message) }));
    request.setTimeout(10000, () => request.destroy(new Error("timeout")));
    request.end();
  });
}

// ---- the name ----------------------------------------------------------------------------------

// Where the container's own hosts file sends the app's host: 127.0.0.1 is the front, 127.0.0.2 the
// cell's load-balancer stand-in. Only ever a container's file, never a workstation's.
export function point(address) {
  if (!fs.existsSync("/.dockerenv")) throw new Error("the hosts-file line is written only inside the rig's container");
  const kept = fs.readFileSync("/etc/hosts", "utf8").split("\n").filter((line) => !line.trim().split(/\s+/).slice(1).includes(APP_HOST));
  fs.writeFileSync("/etc/hosts", [...kept.filter(Boolean), `${address}\t${APP_HOST}`, ""].join("\n"));
}
export function pointedAt() {
  const line = fs.readFileSync("/etc/hosts", "utf8").split("\n").find((entry) => entry.trim().split(/\s+/).slice(1).includes(APP_HOST));
  return line ? line.trim().split(/\s+/)[0] : null;
}

// Takes the app's host out of the container's hosts file, for the two ways of pointing the name
// that belong to one browser alone: a browser proxy setting, and Chromium's resolver rule.
export function unpoint() {
  if (!fs.existsSync("/.dockerenv")) throw new Error("the hosts-file line is written only inside the rig's container");
  const kept = fs.readFileSync("/etc/hosts", "utf8").split("\n").filter((line) => !line.trim().split(/\s+/).slice(1).includes(APP_HOST));
  fs.writeFileSync("/etc/hosts", [...kept.filter(Boolean), ""].join("\n"));
}

// A proxy for a browser's proxy setting, as the suite's routing proxy is (tests/e2e/Stack/
// FragmentsBrowsers.cs): a CONNECT for the app's host goes to 127.0.0.1 on the port asked for, and
// TLS runs end to end inside the tunnel, so it reads no request to the app. Any other CONNECT, and
// a plain-http request (the engines send the test provider's loopback address through it), goes
// where it names. It writes nothing anywhere.
export function startNameProxy(port = 3128) {
  const server = http.createServer((request, response) => {
    let url;
    try { url = new URL(request.url); } catch { response.writeHead(400); response.end(); return; }
    const onward = http.request({ host: url.hostname === APP_HOST ? "127.0.0.1" : url.hostname, port: url.port || 80, method: request.method, path: url.pathname + url.search, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    onward.on("error", () => { response.writeHead(502); response.end(); });
    request.pipe(onward);
  });
  server.on("connect", (request, socket) => {
    const at = request.url.lastIndexOf(":");
    const name = request.url.slice(0, at);
    const onward = net.connect(Number(request.url.slice(at + 1)), name === APP_HOST ? "127.0.0.1" : name, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      onward.pipe(socket);
      socket.pipe(onward);
    });
    onward.on("error", () => socket.destroy());
    socket.on("error", () => onward.destroy());
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections?.(); server.close(); } })));
}

// ---- the engines -------------------------------------------------------------------------------

let profileCount = 0;
// A fresh profile directory. Firefox reads trust from its profile's own store alone (the earlier
// finding, section 2), so its directory starts as a copy of the seed entry.sh made, where one exists.
export function newProfile(engine, label, { seeded = true } = {}) {
  const dir = `/rig/profiles/${label}-${engine}-${Date.now()}-${profileCount++}`;
  fs.mkdirSync(dir, { recursive: true });
  if (engine === "firefox" && seeded && fs.existsSync("/rig/ff-seed/cert9.db")) {
    for (const file of fs.readdirSync("/rig/ff-seed")) fs.copyFileSync(`/rig/ff-seed/${file}`, path.join(dir, file));
  }
  return dir;
}

// The engine on a profile directory: closing the context ends the engine, and opening the same
// directory again is a restart with the same profile.
export async function open(engine, dir, options = {}) {
  if ("ignoreHTTPSErrors" in options) throw new Error("this rig ignores no certificate error");
  const launch = { headless: true, ...options };
  if (engine === "chromium") launch.channel = "chromium"; // the full browser in its new headless mode
  const context = await engines[engine].launchPersistentContext(dir, launch);
  const version = context.browser() ? context.browser().version() : null;
  return { context, version, page: context.pages()[0] || await context.newPage() };
}

export async function settle(page, ms = 500) {
  try { await page.waitForLoadState("load", { timeout: 10000 }); } catch { /* the caller's next read reports it */ }
  await sleep(ms);
}

const SHOWN = ["sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user", "origin", "host", "upgrade"];

// Watches one page: each request with the headers the engine reports, each response's status,
// console lines, sockets. Given a Needles, it also remembers what must not appear in a log.
export function watch(page, needles = null) {
  const log = { requests: [], console: [], errors: [], sockets: [], failed: [] };
  page.on("request", (request) => {
    const entry = { method: request.method(), url: shortUrl(request.url()), type: request.resourceType(), nav: request.isNavigationRequest() };
    log.requests.push(entry);
    needles?.fromUrl(request.url());
    // The login-state cookies live from the answer to /bff/login until the callback's answer. WebKit
    // reports them neither on the callback request nor in a Set-Cookie line, so the jar is read
    // while the browser is at the provider.
    if (needles && request.isNavigationRequest() && request.url().includes(`//${needles.provider}/`)) needles.fromContext(page.context()).catch(() => {});
    request.allHeaders().then((headers) => {
      entry.sent = {};
      for (const name of SHOWN) if (headers[name] !== undefined) entry.sent[name] = headers[name];
      entry.csrfHeader = headers["x-csrf-token"] !== undefined;
      entry.cookies = headers.cookie ? headers.cookie.split(";").map((pair) => cutTail(pair.split("=")[0].trim())) : [];
      needles?.fromCookieHeader(headers.cookie);
      if (headers["x-csrf-token"]) needles?.add("antiforgery request token (X-CSRF-TOKEN header)", headers["x-csrf-token"]);
    }, () => {});
    request.response().then((response) => {
      if (!response) return;
      entry.status = response.status();
      const location = response.headers().location;
      if (location) needles?.fromUrl(new URL(location, request.url()).href);
      // Where the engine reports a response's Set-Cookie lines, the login-state cookies are taken
      // from them as well: WebKit reports no Cookie header on the callback request.
      response.headersArray().then((headers) => {
        for (const header of headers) {
          if (header.name.toLowerCase() !== "set-cookie") continue;
          for (const line of header.value.split("\n")) {
            const pair = line.split(";")[0];
            const at = pair.indexOf("=");
            if (at > 0) needles?.fromCookie(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
          }
        }
      }, () => {});
    }, () => {});
  });
  page.on("response", (response) => {
    if (!needles || response.status() !== 200) return;
    let pathname = "";
    try { pathname = new URL(response.url()).pathname; } catch { /* not a URL */ }
    if (pathname !== "/bff/session") return;
    response.json().then((body) => needles.add("antiforgery request token (csrfToken in the session body)", body && body.csrfToken), () => {});
  });
  page.on("requestfailed", (request) => log.failed.push({ method: request.method(), url: shortUrl(request.url()), failure: scrub(request.failure()?.errorText || "") }));
  page.on("console", (message) => log.console.push({ type: message.type(), text: scrub(message.text()) }));
  page.on("pageerror", (error) => log.errors.push(scrub(error.message)));
  page.on("websocket", (socket) => {
    const entry = { url: shortUrl(socket.url()), received: 0, sent: 0, closed: false, error: null };
    log.sockets.push(entry);
    socket.on("framereceived", () => entry.received++);
    socket.on("framesent", () => entry.sent++);
    socket.on("close", () => { entry.closed = true; });
    socket.on("socketerror", (error) => { entry.error = scrub(error); });
  });
  return log;
}

// The cookies a context holds for the app, with every attribute and no value.
export async function cookieShapes(context, origin = APP) {
  return (await context.cookies(origin)).map((cookie) => ({
    name: cutTail(cookie.name), domain: cookie.domain, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, session: cookie.expires === -1,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

// Which certificate the engine verified for a response, where the engine reports it.
export async function verified(response) {
  try {
    const details = await response.securityDetails();
    return details ? { subject: details.subjectName ?? null, issuer: details.issuer ?? null, protocol: details.protocol ?? null } : null;
  } catch (error) {
    return { unreadable: scrub(error.message) };
  }
}

// A navigation that may fail: the outcome, where it landed, and the engine's error text.
export async function nav(page, url, again = true) {
  try {
    const response = await page.goto(url, { waitUntil: "load", timeout: 15000 });
    return { asked: shortUrl(url), ok: true, status: response ? response.status() : null, landed: shortUrl(page.url()), verified: response ? await verified(response) : null };
  } catch (error) {
    // Chromium commits its error page a moment after a failed navigation, and that late commit
    // interrupts whatever is asked next. Let it settle, and ask once more when it was the cause.
    await page.waitForTimeout(700).catch(() => {});
    if (again && /interrupted by another navigation/.test(error.message)) return nav(page, url, false);
    let landed = null;
    try { landed = shortUrl(page.url()); } catch { /* the page is gone */ }
    return { asked: shortUrl(url), ok: false, error: scrub(error.message), landed };
  }
}

// What an engine shows in place of the page after a certificate error, and whether it offers a way
// on (from the rig of #1883): Chromium's interstitial says so itself and shows or hides its proceed
// link once the details are opened; Firefox's error page gains an exception button in its advanced
// panel, or does not. Playwright's WebKit shows no page of its own: the navigation fails.
export async function errorPage(page, engine) {
  try {
    if (engine === "chromium") {
      const first = await page.evaluate(() => ({
        code: document.querySelector("#error-code")?.textContent || null,
        // eslint-disable-next-line no-undef
        overridable: typeof loadTimeData === "object" ? loadTimeData.getBoolean("overridable") : null,
      }));
      await page.locator("#details-button").click({ timeout: 3000 });
      return { ...first, proceedLinkShown: await page.locator("#proceed-link").isVisible() };
    }
    if (engine === "firefox") {
      const first = await page.evaluate(() => {
        const query = new URLSearchParams(document.documentURI.split("?")[1] || "");
        return { uri: document.documentURI.split("?")[0], code: query.get("e"), cssClass: query.get("s") };
      });
      await page.locator("#advanced-button").click({ timeout: 3000 });
      await page.waitForTimeout(400);
      return { ...first, exceptionButtonShown: (await page.locator("#exception-button").count()) > 0 && await page.locator("#exception-button").isVisible() };
    }
    return { ownPage: false };
  } catch (error) {
    return { unreadable: scrub(error.message) };
  }
}

// ---- looking for values in what was written ----------------------------------------------------

// Query parameters on the sign-in and sign-out URLs that carry nothing secret and are not searched
// for; every other parameter's value on those URLs is.
const PLAIN_PARAMETERS = new Set(["client_id", "redirect_uri", "response_type", "response_mode", "scope", "code_challenge_method", "post_logout_redirect_uri", "resource", "returnUrl", "x-client-SKU", "x-client-ver"]);
const MIN_LENGTH = 8;

export class Needles {
  constructor(provider) {
    this.provider = provider; // host:port of the test identity provider
    this.kinds = new Map();
    this.controls = new Map();
    this.tag = null; // the engine whose run a value came from, for the count in summary()
    this.byTag = {};
  }

  add(kind, value) {
    if (typeof value !== "string" || value.length === 0) return;
    if (!this.kinds.has(kind)) this.kinds.set(kind, new Set());
    this.kinds.get(kind).add(value);
    if (this.tag) {
      const tagged = (this.byTag[this.tag] = this.byTag[this.tag] || {});
      (tagged[kind] = tagged[kind] || new Set()).add(value);
    }
  }

  // A string the search is expected to find somewhere, so that "not found" means something.
  control(kind, value) {
    this.controls.set(kind, value);
  }

  fromUrl(url) {
    let at;
    try { at = new URL(url); } catch { return; }
    const where = at.host === this.provider ? `the provider's ${at.pathname}`
      : /^\/(signin-oidc|signout-callback-oidc|bff\/login|bff\/logout)/.test(at.pathname) && at.hostname === APP_HOST ? at.pathname
        : null;
    if (!where) return;
    for (const [name, value] of at.searchParams) {
      if (!PLAIN_PARAMETERS.has(name)) this.add(`query parameter ${name} on ${where}`, value);
    }
  }

  fromCookieHeader(header) {
    if (!header) return;
    for (const pair of header.split(";")) {
      const at = pair.indexOf("=");
      if (at > 0) this.fromCookie(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }

  fromCookie(name, value) {
    if (!name.startsWith("__Host-spa-")) return;
    const cut = cutTail(name);
    this.add(`cookie value ${cut}`, value);
    if (cut !== name) {
      this.add(`cookie name tail ${cut}`, name.slice(name.indexOf(".") + 1));
      // A login-state cookie's value is shorter than the search's floor (summary() records its
      // length), so it is also looked for in the one form that can be told from chance: the whole
      // pair, name=value, as a Cookie or Set-Cookie header carries it.
      if (value) this.add(`cookie pair ${cut} (name=value, as a header carries it)`, `${name}=${value}`);
    }
  }

  async fromContext(context) {
    for (const cookie of await context.cookies()) this.fromCookie(cookie.name, cookie.value);
  }

  summary() {
    const out = {};
    for (const [kind, values] of this.kinds) {
      const all = [...values];
      const short = all.filter((value) => value.length < MIN_LENGTH);
      out[kind] = { values: all.length, searchedFor: all.length - short.length, tooShortToSearchFor: short.length, valuesByEngine: {} };
      // The length of a value too short to search for, and never the value: a length is what says
      // whether a search for it could mean anything.
      if (short.length) out[kind].lengthsOfThoseTooShort = [...new Set(short.map((value) => value.length))].sort((a, b) => a - b);
      for (const [tag, kinds] of Object.entries(this.byTag)) out[kind].valuesByEngine[tag] = kinds[kind] ? kinds[kind].size : 0;
    }
    return out;
  }

  // Each value as written, percent-encoded and percent-decoded.
  static forms(value) {
    const forms = new Set([value, encodeURIComponent(value)]);
    try { forms.add(decodeURIComponent(value)); } catch { /* not percent-encoded */ }
    return [...forms].filter((form) => form.length >= MIN_LENGTH);
  }

  // Reads every file under each root and reports, per root, which kinds were found and in which
  // files. It reports found or not found; it never returns or prints a value.
  search(roots) {
    const report = [];
    for (const { label, root, skip, lines } of roots) {
      const files = walk(root, skip);
      const entry = { label, root: tilde(root), files: files.length, bytes: 0, found: {}, controlsFound: {} };
      if (lines) entry.foundOnLinesOfDebugNamespace = {};
      for (const file of files) {
        let text;
        try { text = fs.readFileSync(file).toString("latin1"); } catch { continue; }
        entry.bytes += text.length;
        // A browser's cache names each entry by a hash of its URL, so a cache directory is reported
        // as one place and its entries are not named.
        const whole = path.relative(root, file) || path.basename(file);
        const relative = /(^|\/)(cache2?|Cache|Cache_Data|entries|NetworkCache|WebKitCache|Records|Blobs)(\/|$)/.test(whole) ? path.dirname(whole).replace(/(Records|entries)\/.*$/, "$1") + "/*" : whole;
        for (const [kind, values] of this.kinds) {
          for (const value of values) {
            if (Needles.forms(value).some((form) => text.includes(form))) {
              entry.found[kind] = entry.found[kind] || [];
              if (!entry.found[kind].includes(relative)) entry.found[kind].push(relative);
              if (lines) {
                // Which of the dev server's debug namespaces wrote the line: the namespace's name alone.
                const tags = (entry.foundOnLinesOfDebugNamespace[kind] = entry.foundOnLinesOfDebugNamespace[kind] || []);
                for (const line of text.split("\n")) {
                  if (!Needles.forms(value).some((form) => line.includes(form))) continue;
                  const tag = (line.replace(/\x1b\[[0-9;]*m/g, "").match(/\bvite:[a-z:-]+/) || ["(a line with no namespace)"])[0];
                  if (!tags.includes(tag)) tags.push(tag);
                }
              }
            }
          }
        }
        for (const [kind, value] of this.controls) {
          if (text.includes(value)) {
            entry.controlsFound[kind] = entry.controlsFound[kind] || [];
            if (!entry.controlsFound[kind].includes(relative)) entry.controlsFound[kind].push(relative);
          }
        }
      }
      entry.kindsFound = Object.keys(entry.found).length;
      report.push(entry);
    }
    return report;
  }
}

// A path under the container user's home directory, written with ~ in a saved record.
export function tilde(file) {
  const home = process.env.HOME || "";
  return home && (file === home || file.startsWith(home + "/")) ? "~" + file.slice(home.length) : file;
}

function walk(root, skip = null) {
  const out = [];
  if (!fs.existsSync(root)) return out;
  const stat = fs.lstatSync(root);
  if (stat.isFile()) return [root];
  if (!stat.isDirectory()) return out;
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    if (skip && skip.test(full)) continue;
    let entry;
    try { entry = fs.lstatSync(full); } catch { continue; }
    if (entry.isDirectory()) out.push(...walk(full, skip));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

export function sh(file, args) {
  try { execFileSync(file, args, { stdio: "ignore" }); return true; } catch { return false; }
}
