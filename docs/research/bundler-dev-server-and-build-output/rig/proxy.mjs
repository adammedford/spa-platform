// Item 7: a stock dev-server proxy table in front of the echo server, called from a page on the dev
// server's own origin, http://localhost:<port>, with no front.
//   node proxy.mjs vite|webpack
// The canary is made at run time and is never written: only whether it was seen, and where.
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { PORTS, SCRATCH, start, stop, stopAll, rigScript, bin, freshLog, readLog, launch, save } from './lib.mjs';

const bundler = process.argv[2];
const FX = path.join(SCRATCH, 'fx');
const port = bundler === 'vite' ? PORTS.vite : PORTS.webpack;
const canary = 'rig' + crypto.randomBytes(12).toString('hex');
const target = `http://127.0.0.1:${PORTS.echo}`;
const scrub = (text) => text.split(canary).join('<canary>').split(SCRATCH).join('<scratch>');

function devServer(env) {
  return bundler === 'vite'
    ? start('vite', bin('vite/bin/vite.js'), ['--strictPort', ...(env.RIG_VERBOSE ? ['--debug'] : [])], { cwd: FX, env, ready: /ready in|Local:/ })
    : start('webpack', bin('webpack/bin/webpack.js'), ['serve'], { cwd: FX, env: { RIG_WEBPACK: 'dev-default', ...env }, ready: /compiled (successfully|with)/, timeout: 60000 });
}
const startEcho = (log) => start('echo', rigScript('echo.mjs'), ['--listen', String(PORTS.echo), '--log', log, '--canary', canary], { ready: /echo ready/ });

// What the dev server answers a request that names an Origin, asked directly, with no browser.
function originProbe(origin, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request({ host: 'localhost', port, path: '/', method, headers: { Origin: origin, ...(method === 'OPTIONS' ? { 'Access-Control-Request-Method': 'POST' } : {}) } }, (res) => {
      res.resume();
      resolve({ origin, method, status: res.statusCode, accessControl: Object.fromEntries(Object.entries(res.headers).filter(([n]) => n.startsWith('access-control-') || n === 'vary')) });
    });
    req.on('error', (e) => resolve({ origin, method, error: e.code }));
    req.end();
  });
}

async function call(page, url, init = {}) {
  return page.evaluate(async ([u, i, c]) => {
    try {
      const response = await fetch(u, { ...i, headers: { Authorization: 'Bearer ' + c, 'X-CSRF-TOKEN': 'rig', ...(i.headers || {}) } });
      const text = await response.text();
      let seen = null;
      try { seen = JSON.parse(text); } catch { /* not the echo */ }
      return {
        status: response.status,
        contentType: response.headers.get('content-type'),
        accessControlAllowOrigin: response.headers.get('access-control-allow-origin'),
        accessControlAllowCredentials: response.headers.get('access-control-allow-credentials'),
        xRig: response.headers.get('x-rig'),
        targetSaw: seen,
        body: seen ? null : text.slice(0, 160),
      };
    } catch (error) {
      return { threw: String(error).slice(0, 160) };
    }
  }, [url, init, canary]);
}

const result = { bundler, table: `'/api' -> ${target}, nothing else set`, engines: {} };
try {
  const echoLog = freshLog(`echo-${bundler}.jsonl`);
  let echo = await startEcho(echoLog);
  let server = await devServer({ RIG_PROXY: target });

  result.originProbes = [];
  for (const origin of [`http://localhost:${port}`, 'http://localhost:3000', 'https://app1.spa-rig.test', 'https://other.example']) {
    result.originProbes.push(await originProbe(origin));
  }
  result.originProbes.push(await originProbe('https://other.example', 'OPTIONS'));

  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const browser = await launch(engine, { proxy: false });
    const context = await browser.newContext();
    await context.addCookies([{ name: 'rig-browser-cookie', value: canary, url: `http://localhost:${port}` }]);
    const page = await context.newPage();
    const e = (result.engines[engine] = {});
    try {
      await page.goto(`http://localhost:${port}/`, { waitUntil: 'load', timeout: 20000 });
      e.get = await call(page, '/api/echo/items?x=1');
      e.post = await call(page, '/api/echo/items', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
      e.cookiesAfter = (await context.cookies()).map((c) => ({ name: c.name, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, valueIsCanary: c.value === canary }));
      e.cookieNamesScriptCanRead = await page.evaluate(() => document.cookie.split(';').map((c) => c.trim().split('=')[0]).filter(Boolean));
      e.secondCallCookieNames = (await call(page, '/api/echo/again')).targetSaw?.cookieNames;
    } catch (error) {
      e.error = String(error).slice(0, 200);
    }
    if (engine === 'chromium') {
      // The target goes away: what the page sees, and what the dev server says.
      await stop(echo);
      const before = server.output.length;
      e.targetUnreachable = await call(page, '/api/echo/items');
      await new Promise((r) => setTimeout(r, 500));
      e.devServerSaidOnUnreachable = scrub(server.output.slice(before)).split('\n').filter((l) => l.trim()).slice(0, 6);
      echo = await startEcho(echoLog);
    }
    await browser.close();
  }
  result.canaryInDevServerOutputAtDefaultLevel = server.output.includes(canary);
  result.devServerOutputAtDefaultLevel = scrub(server.output).split('\n').filter((l) => l.trim()).slice(0, 12);
  await stop(server);

  // The same call with the dev server at its most verbose.
  server = await devServer({ RIG_PROXY: target, RIG_VERBOSE: '1', DEBUG: '*' });
  const browser = await launch('chromium', { proxy: false });
  const context = await browser.newContext();
  await context.addCookies([{ name: 'rig-browser-cookie', value: canary, url: `http://localhost:${port}` }]);
  const page = await context.newPage();
  await page.goto(`http://localhost:${port}/`, { waitUntil: 'load', timeout: 20000 });
  await call(page, '/api/echo/verbose');
  await new Promise((r) => setTimeout(r, 800));
  await browser.close();
  result.canaryInDevServerOutputAtVerboseLevel = server.output.includes(canary);
  result.verboseLinesNamingTheCall = scrub(server.output).split('\n').filter((l) => /api\/echo|proxy/i.test(l)).map((l) => l.slice(0, 220)).slice(0, 8);
  await stop(server);

  // The prefix removed by the table's own rewrite setting.
  server = await devServer({ RIG_PROXY: target, RIG_PROXY_REWRITE: '1' });
  const b2 = await launch('chromium', { proxy: false });
  const p2 = await (await b2.newContext()).newPage();
  await p2.goto(`http://localhost:${port}/`, { waitUntil: 'load', timeout: 20000 });
  result.withRewrite = (await call(p2, '/api/echo/items?x=1')).targetSaw?.url;
  await b2.close();
  await stop(server);
  result.echoLogHoldsCanary = readLog(echoLog).some((line) => JSON.stringify(line).includes(canary));
} finally {
  await stopAll();
}
save(`proxy-${bundler}.json`, result);
console.log(JSON.stringify(result, null, 1));
process.exit(0);
