// Items 4 and 5: a production build served by the stand-in under the gateway's response headers,
// visited in three engines.
//   RIG_PROXY_PORT=9082 node served.mjs <scenario> [engine,engine]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HOST, PORTS, SCRATCH, TLS, start, stopAll, startProxy, rigScript, bin, freshLog, readLog, visit, violationSet, save } from './lib.mjs';

const FX = path.join(SCRATCH, 'fx');
const WORK = path.join(SCRATCH, 'build-served');
const GRANTS = "style-src='unsafe-inline';img-src=data:;font-src=data:;script-src=blob:,'wasm-unsafe-eval'";

const { cspHashes } = await import(path.join(SCRATCH, 'node_modules/@vitejs/plugin-legacy/dist/index.js')).catch(() => ({ cspHashes: [] }));
const LEGACY_HASHES = cspHashes.map((hash) => `'sha256-${hash}'`).join(',');

const vite = (env = {}) => ({ bundler: 'vite', env, out: 'dist' });
const webpack = (variant, env = {}) => ({ bundler: 'webpack', env: { RIG_WEBPACK: variant, ...env }, out: 'dist-webpack' });
const SCENARIOS = {
  'vite-enforced': { build: vite(), standin: ['--gateway', 'enforce'] },
  'vite-report-only': { build: vite(), standin: ['--gateway', 'report-only'] },
  'vite-enforced-granted': { build: vite(), standin: ['--gateway', 'enforce', '--csp-add', GRANTS] },
  'vite-legacy-report-only': { build: vite({ RIG_LEGACY: '1' }), standin: ['--gateway', 'report-only'] },
  'vite-legacy-enforced': { build: vite({ RIG_LEGACY: '1' }), standin: ['--gateway', 'enforce'] },
  // The plugin's own published hashes for its inline scripts, read from the installed package.
  'vite-legacy-enforced-hashes': { build: vite({ RIG_LEGACY: '1' }), standin: ['--gateway', 'enforce', '--csp-add', `script-src=${LEGACY_HASHES}`] },
  'vite-map-enforced': { build: vite({ RIG_SOURCEMAP: 'true' }), standin: ['--gateway', 'enforce'], fetchMap: true },
  'vite-deep-link': { build: vite(), standin: ['--gateway', 'enforce'], path: '/orders/42' },
  'vite-relative-base-deep-link': { build: vite({ RIG_BASE: './' }), standin: ['--gateway', 'enforce'], path: '/orders/42' },
  'webpack-enforced': { build: webpack('build'), standin: ['--gateway', 'enforce'] },
  'webpack-report-only': { build: webpack('build'), standin: ['--gateway', 'report-only'] },
  'webpack-enforced-granted': { build: webpack('build'), standin: ['--gateway', 'enforce', '--csp-add', GRANTS] },
  'webpack-style-loader-enforced': { build: webpack('build-style'), standin: ['--gateway', 'enforce'] },
  'webpack-style-loader-enforced-style-inline': { build: webpack('build-style'), standin: ['--gateway', 'enforce', '--csp-add', "style-src='unsafe-inline'"] },
  'webpack-auto-public-path-deep-link': { build: webpack('build', { RIG_BASE: 'auto' }), standin: ['--gateway', 'enforce'], path: '/orders/42' },
};

const name = process.argv[2];
const scenario = SCENARIOS[name];
if (!scenario) { console.error('scenarios: ' + Object.keys(SCENARIOS).join(' ')); process.exit(2); }
const engines = (process.argv[3] || 'chromium,firefox,webkit').split(',');

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
for (const entry of ['index.html', 'webpack.index.html', 'vite.config.mjs', 'webpack.config.cjs', 'src', 'public']) fs.cpSync(path.join(FX, entry), path.join(WORK, entry), { recursive: true });
fs.writeFileSync(path.join(WORK, 'src/hot.js'), "export const hotValue = 'hot-v1';\n");
fs.writeFileSync(path.join(WORK, 'src/hot.css'), '.probe-hot-css { color: rgb(20, 20, 20); }\n');
const buildOutput = execFileSync(process.execPath, scenario.build.bundler === 'vite' ? [bin('vite/bin/vite.js'), 'build'] : [bin('webpack/bin/webpack.js')],
  { cwd: WORK, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...scenario.build.env }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const root = path.join(WORK, scenario.build.out);
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const result = {
  scenario: name, build: scenario.build, front: scenario.standin,
  inlineScriptsInIndexHtml: [...indexHtml.matchAll(/<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ attributes: m[1].trim(), length: m[2].length })),
  inlineStylesInIndexHtml: [...indexHtml.matchAll(/<style[^>]*>/g)].length,
  buildWarnings: buildOutput.split('\n').filter((l) => /warn|\(!\)/i.test(l)).slice(0, 6),
  visits: [],
};
try {
  await startProxy(PORTS.standin);
  const log = freshLog(`standin-${name}.jsonl`);
  await start('standin', rigScript('standin.mjs'), ['--listen', String(PORTS.standin), '--root', root, ...TLS, '--types', rigScript('content-types.json'), '--log', log, ...scenario.standin], { ready: /standin ready/ });
  for (const engine of engines) {
    fs.writeFileSync(log, '');
    const act = scenario.fetchMap ? async (page) => page.evaluate(async () => {
      const script = [...document.scripts].find((s) => s.type === 'module');
      const response = await fetch(script.src + '.map');
      return { status: response.status, contentType: response.headers.get('content-type'), cacheControl: response.headers.get('cache-control'), hasSourcesContent: (await response.text()).includes('sourcesContent') };
    }) : undefined;
    const obs = await visit(engine, `https://${HOST}${scenario.path ?? '/'}`, { act });
    const served = readLog(log);
    result.visits.push({
      engine,
      document: obs.document,
      probes: obs.loaded.rig?.results ?? obs.loaded.rig,
      probesFinished: obs.probesFinished !== false,
      violations: violationSet(obs.loaded.violations),
      mapFetch: obs.act,
      served: served.map((e) => `${e.status} ${e.path.replace(/[-.][A-Za-z0-9_-]{8,}\./, '.<hash>.')} ${e.type ?? ''} [${e.cache ?? ''}] dest=${e.dest ?? ''} mode=${e.mode ?? ''}`),
      pageErrors: obs.pageErrors,
      console: obs.console.filter((line) => !/font|OTS/.test(line)).map((l) => l.slice(0, 200)).slice(0, 10),
      failedRequests: obs.failedRequests.slice(0, 8),
      badResponses: obs.badResponses.slice(0, 8),
      socketsThePageOpened: obs.sockets,
    });
  }
} finally {
  await stopAll();
}
save(`served-${name}.json`, result);
console.log(JSON.stringify(result, null, 1));
process.exit(0);
