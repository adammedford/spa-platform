// Items 1 and 2: a bundler's dev server behind the front, under another host name over https, with
// and without the gateway's response headers laid over its responses.
//   node dev.mjs <scenario> [engine,engine]
// Each scenario starts one dev server and one front, visits the page once per engine, edits two
// source files to exercise hot reload, and writes out/dev-<scenario>.json.
import fs from 'node:fs';
import path from 'node:path';
import { HOST, PORTS, SCRATCH, TLS, start, stop, stopAll, startProxy, rigScript, bin, freshLog, readLog, visit, violationSet, save } from './lib.mjs';

const FX = path.join(SCRATCH, 'fx');
const REACT = path.join(SCRATCH, 'fx-react');
const allowed = { RIG_ALLOWED: HOST };
const socket = { ...allowed, RIG_WS_URL: 'auto://0.0.0.0:0/ws' };
const vite = (env = {}, cwd = FX) => ({ kind: 'vite', cwd, env, port: PORTS.vite });
const webpack = (variant, env = {}) => ({ kind: 'webpack', cwd: FX, env: { RIG_WEBPACK: variant, ...env }, port: PORTS.webpack });

const SCENARIOS = {
  // Item 1: the host check, the socket, the dev server's own headers.
  'vite-stock': { server: vite(), front: [], engines: ['chromium'], hot: false },
  'vite-stock-host-rewritten': { server: vite(), front: ['--host-rewrite', `localhost:${PORTS.vite}`] },
  'vite-allowed': { server: vite(allowed), front: [] },
  'vite-socket-direct': { server: vite({ ...allowed, RIG_HMR_DIRECT: String(PORTS.vite) }), front: [] },
  'webpack-stock': { server: webpack('dev-default'), front: [], engines: ['chromium'], hot: false },
  'webpack-stock-host-rewritten': { server: webpack('dev-default'), front: ['--host-rewrite', `localhost:${PORTS.webpack}`] },
  'webpack-allowed': { server: webpack('dev-default', allowed), front: [] },
  // Item 2: the same under the baseline policy.
  'vite-allowed-report-only': { server: vite(allowed), front: ['--gateway', 'report-only'] },
  'vite-allowed-enforced': { server: vite(allowed), front: ['--gateway', 'enforce'] },
  'vite-allowed-enforced-style-inline': { server: vite(allowed), front: ['--gateway', 'enforce', '--csp-add', "style-src='unsafe-inline'"] },
  'vite-allowed-enforced-granted': { server: vite(allowed), front: ['--gateway', 'enforce', '--csp-add', "style-src='unsafe-inline';img-src=data:;font-src=data:;script-src=blob:"] },
  'vite-socket-direct-enforced': { server: vite({ ...allowed, RIG_HMR_DIRECT: String(PORTS.vite) }), front: ['--gateway', 'enforce'] },
  'vite-react-enforced': { server: vite(allowed, REACT), front: ['--gateway', 'enforce'], hot: false },
  'vite-react-off': { server: vite(allowed, REACT), front: [], hot: false },
  'webpack-allowed-report-only': { server: webpack('dev-default', allowed), front: ['--gateway', 'report-only'] },
  'webpack-allowed-enforced': { server: webpack('dev-default', allowed), front: ['--gateway', 'enforce'] },
  'webpack-min-enforced': { server: webpack('dev-min', allowed), front: ['--gateway', 'enforce'] },
  'webpack-min-enforced-granted': { server: webpack('dev-min', allowed), front: ['--gateway', 'enforce', '--csp-add', "img-src=data:;font-src=data:"] },
  'webpack-socket': { server: webpack('dev-default', socket), front: [] },
  'webpack-socket-enforced': { server: webpack('dev-default', socket), front: ['--gateway', 'enforce'] },
  'webpack-min-socket-enforced': { server: webpack('dev-min', socket), front: ['--gateway', 'enforce'] },
  'webpack-min-socket-enforced-granted': { server: webpack('dev-min', socket), front: ['--gateway', 'enforce', '--csp-add', "img-src=data:;font-src=data:"] },
  'webpack-min-style-loader-socket-enforced-style-inline': { server: webpack('dev-default', { ...socket, RIG_SOURCEMAP: 'source-map' }), front: ['--gateway', 'enforce', '--csp-add', "style-src='unsafe-inline'"] },
  'webpack-min-style-loader-enforced-style-inline': { server: webpack('dev-default', { ...allowed, RIG_SOURCEMAP: 'source-map' }), front: ['--gateway', 'enforce', '--csp-add', "style-src='unsafe-inline'"] },
};

const name = process.argv[2];
const scenario = SCENARIOS[name];
if (!scenario) { console.error('scenarios: ' + Object.keys(SCENARIOS).join(' ')); process.exit(2); }
const engines = (process.argv[3] || (scenario.engines ?? ['chromium', 'firefox', 'webkit']).join(',')).split(',');

const hotJs = path.join(scenario.server.cwd, 'src/hot.js');
const hotCss = path.join(scenario.server.cwd, 'src/hot.css');
const original = { js: fs.existsSync(hotJs) ? fs.readFileSync(hotJs, 'utf8') : null, css: fs.existsSync(hotCss) ? fs.readFileSync(hotCss, 'utf8') : null };
const restore = () => { if (original.js !== null) fs.writeFileSync(hotJs, original.js); if (original.css !== null) fs.writeFileSync(hotCss, original.css); };

async function until(read, test, ms = 6000) {
  const end = Date.now() + ms;
  let state;
  do { state = await read(); if (test(state)) return { state, held: true }; await new Promise((r) => setTimeout(r, 250)); } while (Date.now() < end);
  return { state, held: false };
}

// Edits a module, then a stylesheet, then breaks the module, and says how each reached the page.
async function hot(page, read) {
  const before = await read();
  const out = {};
  fs.writeFileSync(hotJs, original.js.replace('hot-v1', 'hot-v2'));
  const js = await until(read, (s) => s.hotText === 'hot-v2');
  out.moduleEdit = !js.held ? 'did not reach the page' : js.state.loadId === before.loadId ? 'applied in place' : 'applied by a full reload';
  const mid = await read();
  fs.writeFileSync(hotCss, original.css.replace('20, 20, 20', '21, 21, 21'));
  const css = await until(read, (s) => s.hotCssColour === 'rgb(21, 21, 21)');
  out.styleEdit = !css.held ? 'did not reach the page' : css.state.loadId === mid.loadId ? 'applied in place' : 'applied by a full reload';
  fs.writeFileSync(hotJs, "import './does-not-exist.js';\nexport const hotValue = 'hot-v3';\n");
  const broken = await until(read, (s) => s.overlay === true, 4000);
  out.errorOverlayShown = broken.held;
  out.violationsAfterOverlay = violationSet((await read()).violations);
  restore();
  await new Promise((r) => setTimeout(r, 1500));
  return out;
}

const result = { scenario: name, server: { kind: scenario.server.kind, env: scenario.server.env }, front: scenario.front, visits: [] };
try {
  await startProxy();
  const frontLog = freshLog(`front-${name}.jsonl`);
  const server = scenario.server.kind === 'vite'
    ? await start('vite', bin('vite/bin/vite.js'), ['--strictPort'], { cwd: scenario.server.cwd, env: scenario.server.env, ready: /ready in|Local:/ })
    : await start('webpack', bin('webpack/bin/webpack.js'), ['serve'], { cwd: scenario.server.cwd, env: scenario.server.env, ready: /compiled (successfully|with)/, timeout: 60000 });
  await start('front', rigScript('front.mjs'), ['--listen', String(PORTS.front), '--target', String(scenario.server.port), ...TLS, '--log', frontLog, ...scenario.front], { ready: /front ready/ });

  for (const engine of engines) {
    fs.writeFileSync(frontLog, '');
    const obs = await visit(engine, `https://${HOST}/`, { act: scenario.hot === false ? undefined : hot });
    const log = readLog(frontLog);
    const requests = log.filter((e) => e.kind === 'request');
    result.visits.push({
      engine,
      document: obs.document,
      secureContext: obs.loaded.secureContext,
      probes: obs.loaded.rig?.results ?? obs.loaded.rig,
      probesFinished: obs.probesFinished !== false,
      violations: violationSet(obs.loaded.violations),
      hotReload: obs.act,
      socketsThePageOpened: obs.sockets,
      upgradesAtTheFront: log.filter((e) => e.kind === 'upgrade'),
      cookiesTheFrontSet: obs.cookies,
      devServerHeaderNames: [...new Set(requests.flatMap((e) => e.devServerHeaderNames ?? []))].sort(),
      devServerAccessControl: [...new Set(requests.map((e) => JSON.stringify(e.devServerAccessControl ?? {})))],
      devServerCacheControl: [...new Set(requests.map((e) => e.devServerCacheControl))],
      devServerContentTypes: [...new Set(requests.map((e) => e.devServerContentType))],
      refusedAtTheFront: requests.filter((e) => e.status >= 400).map((e) => `${e.status} ${e.url}`),
      requestCount: requests.length,
      pageErrors: obs.pageErrors,
      console: obs.console.filter((line) => !line.startsWith('debug:')).slice(0, 14),
      failedRequests: obs.failedRequests.slice(0, 8),
      badResponses: obs.badResponses.slice(0, 8),
    });
  }
  result.devServerOutput = server.output.split('\n').filter((l) => l.trim()).slice(-14);
} finally {
  restore();
  await stopAll();
}
save(`dev-${name}.json`, result);
console.log(JSON.stringify(result, null, 1));
process.exit(0);
