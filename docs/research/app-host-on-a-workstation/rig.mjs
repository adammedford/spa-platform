// rig.mjs -- the rig behind docs/research/app-host-on-a-workstation.md.
//
// One Node process holds bare listeners on loopback and drives Playwright's Chromium, Firefox and
// WebKit at them. No gateway, no cell and no dev server is involved: the TLS listeners emit the
// gateway's Set-Cookie lines and its Strict-Transport-Security line, copied by hand from
// src/Platform.Identity/CookieOptionsSetup.cs, src/Platform.Security/PlatformAntiforgery.cs,
// src/Platform.Identity/OidcOptionsSetup.cs and src/Platform.Security/SecurityHeaders.cs, in the
// attribute order ASP.NET Core writes. Every cookie value is the constant "rig"; the rig records
// cookie names and attributes, header names and outcomes, never a value.
//
// It prints one JSON object per observation. A run by hand is not evidence; the finding says which
// observations a test would have to hold.
//
//   RIG_CERTS     directory make-certs.sh wrote (outside the repository)
//   RIG_SCEN      comma list: resolve, probe, certerror, cookies, hsts, persist, cookies-http, switch,
//                 and the two the verification added: cert-base, page-plain
//   RIG_ENGINES   comma list of chromium, firefox, webkit
//   RIG_NAMES     comma list of host names for cookies/hsts/persist (default app1.localhost)
//   RIG_MODE      direct | proxy | rules   how the browser is told where a name is
//   RIG_FF        prefs | profile          how Firefox is given the authority (see entry.sh)
//   RIG_PORT_BASE added to every port (10000 on the workstation itself)
//   RIG_NATIVE    1 on the workstation itself: no listener on 80, 443 or a second loopback address
//   RIG_IGNORE    1 to have every context ignore certificate errors: for the cookie arm where no
//                 store can be written, never for the HSTS arm (RFC 6797 section 8.1)
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns';
import crypto from 'node:crypto';
import { chromium, firefox, webkit } from 'playwright';

const env = process.env;
const CERTS = env.RIG_CERTS || '';
const SCEN = (env.RIG_SCEN || 'probe').split(',');
const ENGINES = (env.RIG_ENGINES || 'chromium,firefox,webkit').split(',');
const NAMES = (env.RIG_NAMES || 'app1.localhost').split(',');
const MODE = env.RIG_MODE || 'direct';
const NATIVE = env.RIG_NATIVE === '1';
// The container has its own network namespace and uses the ports a developer would meet. On the
// workstation itself RIG_PORT_BASE moves all of them, so the rig never contends for a port in use.
const BASE = +(env.RIG_PORT_BASE || 0);
const P = { tls: BASE + 8443, bad: BASE + 9443, dev: BASE + 5173, other: BASE + 8080, proxy: BASE + 3128 };
const types = { chromium, firefox, webkit };

// ---- listeners ---------------------------------------------------------------------------------

const hits = [];
let hstsMode = 'year'; // year | none | zero, for every TLS listener
const proxyMap = {}; // name -> address, for RIG_MODE=proxy; a name not in it is refused

function cookieLines() {
  const minutes = new Date(Date.now() + 15 * 60_000).toUTCString();
  return [
    '__Host-spa-session=rig; path=/; secure; samesite=lax; httponly',
    '__Host-spa-csrf=rig; path=/; secure; samesite=strict; httponly',
    `__Host-spa-corr.rig=N; expires=${minutes}; path=/; secure; samesite=lax; httponly`,
    `__Host-spa-nonce.rig=N; expires=${minutes}; path=/; secure; samesite=lax; httponly`,
  ];
}

const cookieNames = (req) => (req.headers.cookie || '').split(';').map((s) => s.trim().split('=')[0]).filter(Boolean).sort();

function handler(tag, tls) {
  return (req, res) => {
    const url = new URL(req.url, 'http://rig');
    const seen = { tag, tls, host: req.headers.host, path: url.pathname, cookieNames: cookieNames(req), site: req.headers['sec-fetch-site'] || null, local: req.socket.localAddress };
    hits.push(seen);
    if (tls && hstsMode === 'year') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (tls && hstsMode === 'zero') res.setHeader('Strict-Transport-Security', 'max-age=0');
    res.setHeader('Cache-Control', 'no-store');
    // The rig's own, so a page on another origin can read /echo with its cookies; the gateway sends none.
    if (req.headers.origin) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.setHeader('Access-Control-Allow-Credentials', 'true'); }
    if (url.pathname === '/set') res.setHeader('Set-Cookie', cookieLines());
    if (url.pathname === '/echo') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(seen));
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>rig</title><p id="rig">rig ' + tag + '</p>');
    }
  };
}

function upgrade(tag) {
  return (req, socket) => {
    hits.push({ tag, tls: false, host: req.headers.host, path: req.url, upgrade: true, cookieNames: cookieNames(req) });
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    setTimeout(() => socket.destroy(), 300);
  };
}

const servers = [];
function listen(tag, address, port, cert) {
  return new Promise((resolve) => {
    const server = cert
      ? https.createServer({ cert: fs.readFileSync(path.join(CERTS, `leaf-${cert}.crt`)), key: fs.readFileSync(path.join(CERTS, `leaf-${cert}.key`)) }, handler(tag, true))
      : http.createServer(handler(tag, false));
    if (!cert) server.on('upgrade', upgrade(tag));
    server.keepAliveTimeout = 4000;
    server.on('error', (error) => { out({ listener: tag, address, port, bound: false, error: error.code }); resolve(); });
    server.listen(port, address, () => { servers.push(server); out({ listener: tag, address, port, bound: true }); resolve(); });
  });
}

// A proxy that knows only the names in proxyMap, and sends each to the address beside it.
function startProxy() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url);
    const to = proxyMap[url.hostname];
    hits.push({ tag: 'proxy', plain: `${url.hostname}:${url.port || 80}`, to: to || null });
    if (!to) { res.writeHead(502); res.end(); return; }
    const onward = http.request({ host: to, port: url.port || 80, method: req.method, path: url.pathname + url.search, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    onward.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(onward);
  });
  server.on('connect', (req, socket) => {
    const [name, port] = req.url.split(':');
    const to = proxyMap[name];
    hits.push({ tag: 'proxy', connect: req.url, to: to || null });
    if (!to) { socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
    const onward = net.connect(+port, to, () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); onward.pipe(socket); socket.pipe(onward); });
    onward.on('error', () => socket.destroy());
    socket.on('error', () => onward.destroy());
  });
  return new Promise((resolve) => server.listen(P.proxy, '127.0.0.1', () => { servers.push(server); resolve(); }));
}

// ---- observation helpers -----------------------------------------------------------------------

const scrub = (text) => String(text).split('\n')[0].replace(/\/(Users|home|root|private|var|tmp)\/\S*/g, '<path>').slice(0, 220);
function out(record) { console.log(JSON.stringify(record)); }
const mark = () => hits.length;
const since = (from, pathname) => hits.slice(from).filter((hit) => hit.tag !== 'proxy' && (!pathname || hit.path === pathname));
const brief = (list) => list.map((hit) => ({ tag: hit.tag, tls: hit.tls, host: hit.host, cookieNames: hit.cookieNames, ...(hit.upgrade ? { upgrade: true } : {}), ...(hit.local ? { local: hit.local } : {}) }));

async function nav(page, url, again = true) {
  const from = mark();
  const pathname = new URL(url).pathname;
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: 10_000 });
    const at = new URL(page.url());
    return { asked: url, ok: true, status: response ? response.status() : null, landed: `${at.protocol}//${at.host}${at.pathname}`, arrived: brief(since(from, pathname)) };
  } catch (error) {
    // Chromium commits its error page a moment after a failed navigation, and that late commit
    // interrupts whatever is asked next. Let it settle, and ask once more when it was the cause.
    await page.waitForTimeout(700).catch(() => {});
    if (again && /interrupted by another navigation/.test(error.message)) return nav(page, url, false);
    let landed = null;
    try { landed = page.url().slice(0, 80); } catch { /* the page is gone */ }
    return { asked: url, ok: false, error: scrub(error.message), landed, arrived: brief(since(from, pathname)) };
  }
}

const fetchIn = (page, url) => page.evaluate(async (target) => {
  try {
    const response = await fetch(target, { credentials: 'include' });
    const body = await response.json();
    return { ok: true, status: response.status, finalUrl: response.url, tag: body.tag, tls: body.tls, cookieNames: body.cookieNames };
  } catch (error) { return { ok: false, error: String(error).slice(0, 160) }; }
}, url);

const socketIn = (page, url) => page.evaluate((target) => new Promise((resolve) => {
  let done = false;
  const finish = (result) => { if (!done) { done = true; resolve(result); } };
  try {
    const socket = new WebSocket(target);
    socket.onopen = () => finish({ opened: true, url: socket.url });
    socket.onerror = () => finish({ opened: false, url: socket.url });
    setTimeout(() => finish({ opened: false, timeout: true }), 5000);
  } catch (error) { finish({ opened: false, threw: String(error).slice(0, 160) }); }
}), url);

const jar = async (context) => (await context.cookies()).map((cookie) => ({
  name: cookie.name, domain: cookie.domain, path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, session: cookie.expires === -1,
})).sort((a, b) => a.name.localeCompare(b.name));

// What an engine shows in place of the page after a certificate error, and whether it offers a way
// on: Chromium's interstitial says so itself (overridable) and shows or hides its proceed link once
// the details are opened; Firefox's error page gains an exception button in its advanced panel, or
// does not. Playwright's WebKit shows no page of its own: the navigation fails and that is all.
async function errorPage(page, engine) {
  try {
    if (engine === 'chromium') {
      const first = await page.evaluate(() => ({
        code: document.querySelector('#error-code')?.textContent || null,
        // eslint-disable-next-line no-undef
        overridable: typeof loadTimeData === 'object' ? loadTimeData.getBoolean('overridable') : null,
      }));
      await page.locator('#details-button').click({ timeout: 3000 });
      return { ...first, proceedLinkShown: await page.locator('#proceed-link').isVisible() };
    }
    if (engine === 'firefox') {
      const first = await page.evaluate(() => {
        const query = new URLSearchParams(document.documentURI.split('?')[1] || '');
        return { uri: document.documentURI.split('?')[0], code: query.get('e'), cssClass: query.get('s') };
      });
      await page.locator('#advanced-button').click({ timeout: 3000 });
      await page.waitForTimeout(400);
      return { ...first, exceptionButtonShown: (await page.locator('#exception-button').count()) > 0 && await page.locator('#exception-button').isVisible() };
    }
    return { ownPage: false };
  } catch (error) { return { unreadable: scrub(error.message) }; }
}

// ---- contexts ----------------------------------------------------------------------------------

function launchOptions(engine, extra = {}) {
  const options = { headless: true, ...extra };
  if (engine === 'chromium') {
    options.channel = 'chromium'; // the full browser in its new headless mode, not the headless shell
    if (MODE === 'rules') options.args = ['--host-resolver-rules=MAP app1.estate.test 127.0.0.1, MAP x.app1.estate.test 127.0.0.1'];
  }
  if (engine === 'firefox' && env.RIG_FF === 'prefs') options.firefoxUserPrefs = { 'security.enterprise_roots.enabled': true };
  if (MODE === 'proxy') options.proxy = { server: `http://127.0.0.1:${P.proxy}` };
  return options;
}

const seeded = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-ff-')); fs.cpSync(env.RIG_FF_SEED, dir, { recursive: true }); return dir; };

// A fresh profile: an ordinary context, or for Firefox under RIG_FF=profile a persistent one whose
// own certificate store was seeded with the authority (entry.sh).
async function withContext(engine, contextOptions, body) {
  if (env.RIG_IGNORE === '1') contextOptions = { ...contextOptions, ignoreHTTPSErrors: true };
  if (engine === 'firefox' && env.RIG_FF === 'profile') {
    const context = await firefox.launchPersistentContext(seeded(), { ...launchOptions(engine), ...contextOptions });
    try { return await body(context, context.browser() ? context.browser().version() : 'firefox'); } finally { await context.close(); }
  }
  const browser = await types[engine].launch(launchOptions(engine));
  try { return await body(await browser.newContext(contextOptions), browser.version()); } finally { await browser.close(); }
}

// ---- scenarios ---------------------------------------------------------------------------------

async function resolveScenario() {
  for (const name of ['localhost', 'app1.localhost', 'x.app1.localhost', 'app1.estate.test']) {
    const answer = await new Promise((resolve) => dns.lookup(name, { all: true }, (error, list) => resolve(error ? { error: error.code } : list.map((entry) => entry.address))));
    out({ scenario: 'resolve', by: 'getaddrinfo (node dns.lookup)', name, answer });
  }
}

async function probe(engine) {
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const urls = [`http://localhost:${P.dev}/echo`, `http://app1.localhost:${P.dev}/echo`, `http://x.app1.localhost:${P.dev}/echo`, `http://app1.estate.test:${P.dev}/echo`];
    urls.push(`http://app1.localhost:${P.other}/echo`); // that listener is on 127.0.0.1 only
    if (CERTS) urls.push(`https://app1.localhost:${P.tls}/echo`, `https://app1.estate.test:${P.tls}/echo`);
    for (const url of urls) out({ scenario: 'probe', engine, version, mode: MODE, ...(await nav(page, url)) });
  });
}

async function certerror(engine) {
  hstsMode = 'year';
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const first = await nav(page, `https://app2.localhost:${P.bad}/set`);
    out({ scenario: 'certerror', step: 'navigate to a name with no HSTS entry, certificate from an authority nothing trusts', engine, version, ...first, errorPage: await errorPage(page, engine), jar: await jar(context) });
    await nav(page, `http://localhost:${P.dev}/page`);
    out({ scenario: 'certerror', step: 'fetch from a page to that origin', engine, result: await fetchIn(page, `https://app2.localhost:${P.bad}/echo`) });
  });
  // The control the ticket names: with errors ignored, is the year of HSTS noted at all?
  await withContext(engine, { ignoreHTTPSErrors: true }, async (context) => {
    const page = await context.newPage();
    const name = `x.${NAMES[0]}`;
    const set = await nav(page, `https://${name}:${P.bad}/set`);
    const jarAfter = await jar(context);
    const plain = await nav(page, `http://${name}:${P.dev}/echo`);
    out({ scenario: 'certerror', step: 'control: errors ignored by a switch, then plain http on another port of the name', engine, name, set: { ok: set.ok, error: set.error }, jar: jarAfter.map((cookie) => cookie.name), plain });
  });
}

async function cookies(engine, name) {
  hstsMode = 'none'; // the cookie arm alone; the hsts scenario adds the header
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const base = `https://${name}:${P.tls}`;
    const set = await nav(page, `${base}/set`);
    out({ scenario: 'cookies', step: 'https on the registry port: the four Set-Cookie lines', engine, version, mode: MODE, name, ok: set.ok, error: set.error, jar: await jar(context) });
    if (!set.ok) return;
    await nav(page, `${base}/page`);
    out({ scenario: 'cookies', step: 'same-origin fetch from the page', engine, name, result: await fetchIn(page, '/echo'), scriptVisible: await page.evaluate(() => document.cookie.split(';').map((part) => part.trim().split('=')[0]).filter(Boolean)) });
    out({ scenario: 'cookies', step: 'top-level navigation, https, registry port', engine, name, ...(await nav(page, `${base}/echo`)) });
    if (!NATIVE && MODE !== 'proxy') out({ scenario: 'cookies', step: 'top-level navigation, https, port 443 of the same name', engine, name, ...(await nav(page, `https://${name}/echo`)) });
    out({ scenario: 'cookies', step: 'top-level navigation, plain http, the dev-server port of the same name', engine, name, ...(await nav(page, `http://${name}:${P.dev}/echo`)) });
    await nav(page, `http://localhost:${P.dev}/page`);
    const from = mark();
    out({ scenario: 'cookies', step: 'fetch, credentials included, from a page on http://localhost to the https origin', engine, name, result: await fetchIn(page, `${base}/echo`), arrived: brief(since(from, '/echo')) });
  });
}

async function cookiesOverHttp(engine, name) {
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const base = `http://${name}:${P.dev}`;
    const set = await nav(page, `${base}/set`);
    const stored = await jar(context);
    await nav(page, `${base}/page`);
    out({ scenario: 'cookies-http', step: 'the same four Set-Cookie lines over plain http', engine, version, mode: MODE, native: NATIVE, name, ok: set.ok, error: set.error, jar: stored, returned: await fetchIn(page, '/echo'), secureContext: await page.evaluate(() => window.isSecureContext) });
  });
}

async function hsts(engine, name) {
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const say = (step, more) => out({ scenario: 'hsts', engine, version, mode: MODE, name, step, ...more });
    const sibling = name.replace('app1', 'app2');
    hstsMode = 'year';
    say('0 baseline: plain http on the dev-server port before any https', await nav(page, `http://${name}:${P.dev}/echo`));
    const set = await nav(page, `https://${name}:${P.tls}/set`);
    say('1 one https response with the year of HSTS on the registry port', { ok: set.ok, error: set.error });
    if (!set.ok) return;
    say('2 plain http, dev-server port, same name', await nav(page, `http://${name}:${P.dev}/echo`));
    say('3 plain http, another service port, same name', await nav(page, `http://${name}:${P.other}/echo`));
    if (!NATIVE && MODE !== 'proxy') say('4 plain http, no port (80), same name', await nav(page, `http://${name}/echo`));
    if (name.endsWith('.localhost')) {
      say('5a plain http, a sibling name', await nav(page, `http://${sibling}:${P.dev}/echo`));
      say('5b plain http, bare localhost', await nav(page, `http://localhost:${P.dev}/echo`));
    }
    say('5c plain http, a name below it', await nav(page, `http://x.${name}:${P.dev}/echo`));
    await nav(page, `http://localhost:${P.dev}/page`);
    let from = mark();
    say('6a fetch from a page on http://localhost to plain http on the name', { result: await fetchIn(page, `http://${name}:${P.dev}/echo`), arrived: brief(since(from, '/echo')) });
    from = mark();
    say('6b WebSocket from that page to ws:// on the name', { result: await socketIn(page, `ws://${name}:${P.dev}/ws`), arrived: brief(since(from, '/ws')) });
    const later = await nav(page, `https://${name}:${P.bad}/page`);
    say('7 a certificate error on the name after the entry exists', { ...later, errorPage: await errorPage(page, engine) });
    hstsMode = 'zero';
    const zero = await nav(page, `https://${name}:${P.tls}/echo`);
    hstsMode = 'none';
    say('8 after one https response with max-age=0: plain http, dev-server port', { zero: zero.ok, ...(await nav(page, `http://${name}:${P.dev}/echo`)) });
  });
}

async function persist(engine, name) {
  hstsMode = 'year';
  const dir = engine === 'firefox' && env.RIG_FF === 'profile' ? seeded() : fs.mkdtempSync(path.join(os.tmpdir(), 'rig-profile-'));
  const open = () => types[engine].launchPersistentContext(dir, launchOptions(engine));
  let context = await open();
  let page = context.pages()[0] || await context.newPage();
  const set = await nav(page, `https://${name}:${P.tls}/set`);
  const before = (await jar(context)).map((cookie) => cookie.name);
  await context.close();
  context = await open();
  page = context.pages()[0] || await context.newPage();
  const after = (await jar(context)).map((cookie) => cookie.name);
  const plain = await nav(page, `http://${name}:${P.dev}/echo`);
  await context.close();
  out({ scenario: 'persist', engine, mode: MODE, name, step: 'one profile directory, the browser closed and started again', set: set.ok, cookiesBeforeClose: before, cookiesAfterRestart: after, plainHttpAfterRestart: plain });
}

// Added in verification. The baseline step 7 of the hsts scenario is compared against: the same
// certificate error on the same name, in a fresh profile, before any entry exists.
async function certBase(engine, name) {
  hstsMode = 'year';
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const first = await nav(page, `https://${name}:${P.bad}/page`);
    out({ scenario: 'cert-base', engine, version, mode: MODE, name, step: 'a certificate error on the name in a fresh profile, before any entry', ...first, errorPage: await errorPage(page, engine) });
  });
}

// Added in verification. The cookies scenario reaches the plain-http port only by a navigation
// driven from outside the page. This one asks what that port receives from requests a page makes:
// a fetch, an image and a followed link from the https page, and a same-origin fetch from a page
// the plain port served itself.
async function pagePlain(engine, name) {
  hstsMode = 'none';
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const say = (step, more) => out({ scenario: 'page-plain', engine, version, mode: MODE, name, step, ...more });
    const tlsBase = `https://${name}:${P.tls}`;
    const plain = `http://${name}:${P.dev}`;
    const set = await nav(page, `${tlsBase}/set`);
    say('0 the four cookies set over https on the registry port', { ok: set.ok, error: set.error });
    if (!set.ok) return;
    await nav(page, `${tlsBase}/page`);
    let from = mark();
    say('1 fetch, credentials included, from the https page to plain http on the dev-server port', { result: await fetchIn(page, `${plain}/echo`), arrived: brief(since(from, '/echo')) });
    from = mark();
    const event = await page.evaluate((target) => new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve('load');
      image.onerror = () => resolve('error'); // the rig answers with html, so an arrival still ends here
      setTimeout(() => resolve('timeout'), 4000);
      image.src = target;
    }), `${plain}/img`);
    say('2 an image the https page asks for on the plain port', { event, arrived: brief(since(from, '/img')) });
    from = mark();
    await Promise.all([
      page.waitForURL(`${plain}/link`, { timeout: 8000 }).catch(() => {}),
      page.evaluate((target) => { const link = document.createElement('a'); link.href = target; document.body.appendChild(link); link.click(); }, `${plain}/link`).catch(() => {}),
    ]);
    let landed = null;
    try { landed = page.url().slice(0, 80); } catch { /* the page is gone */ }
    say('3 a link on the https page, followed by the page, to the plain port', { landed, arrived: brief(since(from, '/link')) });
    const own = await nav(page, `${plain}/page`);
    from = mark();
    say('4 same-origin fetch from a page the plain port served', { pageLoaded: own.ok, result: own.ok ? await fetchIn(page, '/echo') : null, arrived: brief(since(from, '/echo')) });
  });
}

// Arm (i): one name, two places. "front" is 127.0.0.1 and "deployed" is 127.0.0.2, both with a
// trusted certificate for the name. point() is the proxy's table under RIG_MODE=proxy and the
// container's own hosts file otherwise.
function point(name, address) {
  if (MODE === 'proxy') { proxyMap[name] = address; return; }
  // Only ever a container's own hosts file: never a workstation's.
  if (NATIVE || !fs.existsSync('/.dockerenv')) throw new Error('the hosts-file switch runs only inside the rig\'s container');
  const kept = fs.readFileSync('/etc/hosts', 'utf8').split('\n').filter((line) => !line.trim().split(/\s+/).slice(1).includes(name));
  fs.writeFileSync('/etc/hosts', [...kept.filter(Boolean), `${address} ${name}`, ''].join('\n'));
}

async function switching(engine) {
  const name = 'app1.estate.test';
  hstsMode = 'none';
  point(name, '127.0.0.1');
  await withContext(engine, {}, async (context, version) => {
    const page = await context.newPage();
    const say = (step, more) => out({ scenario: 'switch', engine, version, mode: MODE, name, step, ...more });
    const base = `https://${name}:${P.tls}`;
    say('1 the name points at the front: set the cookies there', { ...(await nav(page, `${base}/set`)), jar: (await jar(context)).map((cookie) => cookie.name) });
    await nav(page, `${base}/page`);
    await page.evaluate(() => localStorage.setItem('rig', 'written-at-front'));
    point(name, '127.0.0.2');
    say('2 the name now points at the deployed stand-in: the next navigation, at once', await nav(page, `${base}/echo`));
    // Asked again every ten seconds, for up to four minutes, until the deployed stand-in answers. The
    // listeners close an idle connection after four seconds, so a kept connection is not what holds.
    const started = Date.now();
    let followed = null;
    let last = null;
    while (followed === null && Date.now() - started < 240_000) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      last = await nav(page, `${base}/echo`);
      if (last.arrived.some((hit) => hit.tag === 'deployed-tls')) followed = Math.round((Date.now() - started) / 1000);
    }
    say('3 asked again every ten seconds until the deployed stand-in answers', { followedAfterSeconds: followed, gaveUpAfterSeconds: followed === null ? 240 : null, lastArrived: last.arrived });
    await nav(page, `${base}/page`);
    say('4 storage written at the front, read at whichever place answers now', { answeredBy: await page.evaluate(() => document.getElementById('rig').textContent), localStorage: await page.evaluate(() => localStorage.getItem('rig')) });
  });
  await withContext(engine, {}, async (context) => {
    const page = await context.newPage();
    out({ scenario: 'switch', engine, mode: MODE, name, step: '5 a browser started after the change', ...(await nav(page, `https://${name}:${P.tls}/echo`)) });
  });
  point(name, '127.0.0.1');
}

// ---- main --------------------------------------------------------------------------------------

async function main() {
  out({ rig: 'start', platform: `${os.platform()} ${os.arch()}`, node: process.version, scen: SCEN, mode: MODE, trust: env.RIG_TRUST || 'none', ff: env.RIG_FF || null, native: NATIVE, errorsIgnoredBySwitch: env.RIG_IGNORE === '1' });
  await listen('dev-http', '127.0.0.1', P.dev);
  await listen('dev-http', '::1', P.dev);
  await listen('other-http', '127.0.0.1', P.other);
  if (CERTS) {
    await listen('front-tls', '127.0.0.1', P.tls, 'good');
    await listen('front-tls', '::1', P.tls, 'good');
    await listen('bad-tls', '127.0.0.1', P.bad, 'bad');
  }
  if (!NATIVE) {
    await listen('p80-http', '127.0.0.1', 80);
    await listen('p443-tls', '127.0.0.1', 443, 'good');
    await listen('deployed-tls', '127.0.0.2', P.tls, 'good');
  }
  if (MODE === 'proxy') {
    await startProxy();
    // Playwright has each engine send loopback names to the proxy as well, so the table carries them.
    for (const name of ['app1.estate.test', 'x.app1.estate.test', 'localhost', 'app1.localhost', 'x.app1.localhost']) proxyMap[name] = '127.0.0.1';
  }
  if (SCEN.includes('resolve')) await resolveScenario();
  for (const engine of ENGINES) {
    const run = async (label, body) => { try { await body(); } catch (error) { out({ scenario: label, engine, failed: scrub(error.message) }); } };
    if (SCEN.includes('probe')) await run('probe', () => probe(engine));
    if (SCEN.includes('certerror')) await run('certerror', () => certerror(engine));
    for (const name of NAMES) {
      if (SCEN.includes('cert-base')) await run('cert-base', () => certBase(engine, name));
      if (SCEN.includes('page-plain')) await run('page-plain', () => pagePlain(engine, name));
      if (SCEN.includes('cookies')) await run('cookies', () => cookies(engine, name));
      if (SCEN.includes('hsts')) await run('hsts', () => hsts(engine, name));
      if (SCEN.includes('persist')) await run('persist', () => persist(engine, name));
    }
    if (SCEN.includes('cookies-http')) for (const name of ['localhost', 'app1.localhost', 'app1.estate.test']) await run('cookies-http', () => cookiesOverHttp(engine, name));
    if (SCEN.includes('switch')) await run('switch', () => switching(engine));
  }
  for (const server of servers) { server.closeAllConnections?.(); server.close(); }
  out({ rig: 'end' });
}

await main();
process.exit(0);
