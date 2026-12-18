// What every scenario shares: starting and stopping the rig's own processes, and one page visit
// that records what the page, the engine and the servers each saw.
//
// The browsers are Playwright's builds, headless, told to use connect-proxy.mjs as their proxy so
// that https://app1.spa-rig.test reaches a loopback listener with no hosts-file line, and told to
// ignore certificate errors because the certificate is made for the run and trusted by no store.
// Nothing is intercepted: no page.route, no bypassCSP, no addScriptTag. The one thing added to a
// page is a listener for securitypolicyviolation events, through an init script.
import { chromium, firefox, webkit } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ENGINES = { chromium, firefox, webkit };
export const HOST = 'app1.spa-rig.test';
export const PORTS = { proxy: Number(process.env.RIG_PROXY_PORT || 9080), front: 8443, standin: 8444, echo: 9081, vite: 5173, webpack: 8080 };
export const RIG = path.dirname(new URL(import.meta.url).pathname);
export const SCRATCH = process.env.RIG_SCRATCH || path.resolve(RIG, '..');
export const OUT = path.join(SCRATCH, 'out');
export const TLS = ['--cert', path.join(SCRATCH, 'tls/cert.pem'), '--key', path.join(SCRATCH, 'tls/key.pem')];
export const NODE_MODULES = path.join(SCRATCH, 'node_modules');

// Playwright's Firefox build would not start against this workstation's own Firefox application-data
// directory ("Could not find profile folder"); with Core Foundation's home pointed at a scratch
// directory it starts. The other two engines take no such setting.
export function launch(engine, { proxy = true } = {}) {
  const home = path.join(SCRATCH, 'tmp/browser-home');
  fs.mkdirSync(home, { recursive: true });
  return ENGINES[engine].launch({
    headless: true,
    ...(proxy ? { proxy: { server: `http://127.0.0.1:${PORTS.proxy}` } } : {}),
    ...(engine === 'firefox' ? { env: { ...process.env, CFFIXED_USER_HOME: home } } : {}),
  });
}

const started = [];

export function start(name, file, argv, { env = {}, cwd = SCRATCH, ready, timeout = 40000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [file, ...argv], { cwd, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const handle = { name, proc, output: '' };
    started.push(handle);
    const timer = setTimeout(() => reject(new Error(`${name} not ready: ${handle.output.slice(-600)}`)), timeout);
    const onData = (chunk) => {
      handle.output += chunk.toString();
      if (ready.test(handle.output)) { clearTimeout(timer); resolve(handle); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => { handle.exited = code; });
  });
}

export async function stop(handle) {
  if (!handle || handle.exited !== undefined) return;
  await new Promise((resolve) => {
    handle.proc.once('exit', resolve);
    handle.proc.kill('SIGTERM');
    setTimeout(() => handle.proc.kill('SIGKILL'), 3000).unref();
  });
}

export async function stopAll() {
  for (const handle of started.splice(0).reverse()) await stop(handle);
}
process.on('exit', () => { for (const handle of started) if (handle.exited === undefined) handle.proc.kill('SIGKILL'); });
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

export const rigScript = (name) => path.join(RIG, name);
export const bin = (relative) => path.join(NODE_MODULES, relative);

export function freshLog(name) {
  const file = path.join(OUT, name);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(file, '');
  return file;
}
export const readLog = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

// `target` is the loopback port that https://app1.spa-rig.test (port 443) reaches.
export function startProxy(target = PORTS.front) {
  return start('connect-proxy', rigScript('connect-proxy.mjs'),
    ['--listen', String(PORTS.proxy), '--map', `${HOST}:443=${target}`], { ready: /connect-proxy ready/ });
}

const short = (url) => {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return u.protocol;
    return u.origin + u.pathname + (u.search ? '?' + [...u.searchParams.keys()].join('&') : '');
  } catch { return String(url).slice(0, 80); }
};

// One visit. `act` runs after the page settled and may edit files to exercise hot reload.
export async function visit(engine, url, { proxy = true, settle = 2500, act } = {}) {
  const browser = await launch(engine, { proxy });
  const obs = { engine, url, console: [], pageErrors: [], failedRequests: [], sockets: [], badResponses: [], navigations: 0 };
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addInitScript(() => {
      window.__rigViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        const blocked = e.blockedURI || '';
        window.__rigViolations.push({
          effectiveDirective: e.effectiveDirective,
          disposition: e.disposition,
          blocked: /^(data|blob)/.test(blocked) ? blocked.slice(0, 5) : blocked.split('?')[0].slice(0, 80),
          sample: (e.sample || '').slice(0, 40),
        });
      });
    });
    const page = await context.newPage();
    page.on('console', (m) => obs.console.push(`${m.type()}: ${m.text().slice(0, 260)}`));
    page.on('pageerror', (e) => obs.pageErrors.push(String(e).slice(0, 260)));
    page.on('requestfailed', (r) => obs.failedRequests.push(`${short(r.url())} ${r.failure()?.errorText ?? ''}`));
    page.on('response', (r) => { if (r.status() >= 400) obs.badResponses.push(`${r.status()} ${short(r.url())}`); });
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) obs.navigations += 1; });
    page.on('websocket', (ws) => {
      const socket = { url: short(ws.url()), framesReceived: 0, closed: false };
      obs.sockets.push(socket);
      ws.on('framereceived', () => { socket.framesReceived += 1; });
      ws.on('close', () => { socket.closed = true; });
      ws.on('socketerror', (e) => { socket.error = String(e).slice(0, 160); });
    });
    try {
      const response = await page.goto(url, { waitUntil: 'load', timeout: 20000 });
      obs.document = { status: response?.status(), headerNames: Object.keys(response?.headers() ?? {}) };
      if (response && response.status() >= 400) obs.document.body = (await response.text()).slice(0, 300);
    } catch (error) {
      obs.document = { error: String(error).slice(0, 200) };
    }
    await page.waitForFunction(() => window.__rig && window.__rig.done, null, { timeout: 12000 }).catch(() => { obs.probesFinished = false; });
    await page.waitForTimeout(settle);
    const read = async () => ({
      rig: await page.evaluate(() => window.__rig ?? null).catch((e) => `evaluate failed: ${String(e).slice(0, 120)}`),
      violations: await page.evaluate(() => window.__rigViolations ?? null).catch(() => null),
      secureContext: await page.evaluate(() => window.isSecureContext).catch(() => null),
      hotText: await page.evaluate(() => document.querySelector('#hot')?.textContent ?? null).catch(() => null),
      hotCssColour: await page.evaluate(() => { const el = document.querySelector('#p-hot-css'); return el ? getComputedStyle(el).color : null; }).catch(() => null),
      overlay: await page.evaluate(() => Boolean(document.querySelector('vite-error-overlay, #webpack-dev-server-client-overlay'))).catch(() => null),
      loadId: await page.evaluate(() => window.__rigLoadId ?? null).catch(() => null),
    });
    obs.loaded = await read();
    if (act) {
      obs.act = await act(page, read);
    }
    obs.cookies = (await context.cookies()).map((c) => ({ name: c.name, domain: c.domain, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite }));
  } finally {
    await browser.close();
  }
  return obs;
}

// Violations as a compact set: "directive <- what was blocked (disposition)".
export function violationSet(violations) {
  if (!Array.isArray(violations)) return violations;
  const counts = new Map();
  for (const v of violations) {
    const key = `${v.effectiveDirective} <- ${v.blocked || 'inline'}${v.sample ? ` [${v.sample.slice(0, 24).replace(/\s+/g, ' ')}]` : ''} (${v.disposition})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => (n > 1 ? `${key} x${n}` : key));
}

export function save(name, data) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 1));
}
