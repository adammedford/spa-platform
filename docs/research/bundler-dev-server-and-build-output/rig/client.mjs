// Item 6: what each bundler does with the reference client as it stands, in the build and in dev.
//   RIG_PROXY_PORT=9082 node client.mjs build     builds every variant, serves each under the stand-in, visits in Chromium
//   node client.mjs dev                           starts each dev server behind the front, visits in Chromium
// One engine only: what a bundler emits does not depend on the engine that loads it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { HOST, PORTS, SCRATCH, TLS, start, stop, stopAll, startProxy, rigScript, bin, freshLog, readLog, visit, violationSet, save } from './lib.mjs';

const FX = path.join(SCRATCH, 'fx-client');
const { VARIANTS } = await import(path.join(FX, 'variants.mjs'));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const reference = sha(path.join(FX, 'src/bff-client.js'));
const clean = (text) => text.split(SCRATCH).join('<scratch>').split('\n').filter((l) => l.trim()).filter((l) => /warn|error|not exported|not found|can't|cannot|export |MISSING|fail/i.test(l)).slice(0, 6);
const list = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).map((f) => String(f)) : [];
const mode = process.argv[2];
const result = {};

try {
  if (mode === 'build') {
    await startProxy(PORTS.standin);
    for (const [name, variant] of Object.entries(VARIANTS)) {
      for (const bundler of variant.viteOnly ? ['vite'] : ['vite', 'webpack']) {
        const out = path.join(FX, bundler === 'vite' ? 'dist' : 'dist-webpack');
        fs.rmSync(out, { recursive: true, force: true });
        const entry = (result[`${bundler} ${name}`] = {});
        let output;
        try {
          output = execFileSync(process.execPath, bundler === 'vite' ? [bin('vite/bin/vite.js'), 'build'] : [bin('webpack/bin/webpack.js')], { cwd: FX, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', RIG_VARIANT: name }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
          entry.build = 'succeeded';
        } catch (error) {
          output = (error.stdout?.toString() ?? '') + (error.stderr?.toString() ?? '');
          entry.build = 'failed';
        }
        entry.messages = clean(output);
        const files = list(out);
        entry.files = files.map((f) => f.replace(/[-.][A-Za-z0-9_-]{8,}\./, '.<hash>.')).sort();
        entry.clientCopies = files.filter((f) => /bff-client/.test(f)).map((f) => ({ file: f.replace(/[-.][A-Za-z0-9_-]{8,}\./, '.<hash>.'), sameBytesAsReference: sha(path.join(out, f)) === reference }));
        const bundles = files.filter((f) => f.endsWith('.js') && !/bff-client/.test(f)).map((f) => fs.readFileSync(path.join(out, f), 'utf8'));
        entry.clientInsideABundle = bundles.some((text) => /BffClient\s*=/.test(text));
        if (entry.build !== 'succeeded' || !files.includes('index.html')) continue;
        const log = freshLog('standin-client.jsonl');
        const standin = await start('standin', rigScript('standin.mjs'), ['--listen', String(PORTS.standin), '--root', out, ...TLS, '--types', rigScript('content-types.json'), '--log', log, '--gateway', 'enforce'], { ready: /standin ready/ });
        const obs = await visit('chromium', `https://${HOST}/`, { settle: 800 });
        entry.page = obs.loaded.rig?.results ?? null;
        entry.violations = violationSet(obs.loaded.violations);
        entry.notFound = readLog(log).filter((e) => e.status !== 200).map((e) => `${e.status} ${e.path}`);
        entry.pageErrors = obs.pageErrors.concat(obs.console.filter((c) => c.startsWith('error'))).map((t) => t.slice(0, 200)).slice(0, 3);
        await stop(standin);
      }
    }
  } else {
    await startProxy(PORTS.front);
    for (const [name, variant] of Object.entries(VARIANTS)) {
      for (const bundler of variant.viteOnly ? ['vite'] : ['vite', 'webpack']) {
        const entry = (result[`${bundler} ${name}`] = {});
        const env = { RIG_VARIANT: name, RIG_ALLOWED: HOST, RIG_MODE: 'development' };
        let server;
        try {
          server = bundler === 'vite'
            ? await start('vite', bin('vite/bin/vite.js'), ['--strictPort'], { cwd: FX, env, ready: /ready in|Local:/ })
            : await start('webpack', bin('webpack/bin/webpack.js'), ['serve'], { cwd: FX, env, ready: /compiled (successfully|with)|ERROR/, timeout: 60000 });
        } catch (error) {
          entry.devServer = 'did not start: ' + String(error).slice(0, 200);
          continue;
        }
        const log = freshLog('front-client.jsonl');
        const front = await start('front', rigScript('front.mjs'), ['--listen', String(PORTS.front), '--target', String(bundler === 'vite' ? PORTS.vite : PORTS.webpack), ...TLS, '--log', log, '--gateway', 'enforce'], { ready: /front ready/ });
        const obs = await visit('chromium', `https://${HOST}/`, { settle: 1200 });
        entry.page = obs.loaded.rig?.results ?? null;
        entry.violations = violationSet(obs.loaded.violations);
        entry.clientRequests = readLog(log).filter((e) => e.kind === 'request' && /bff-client/.test(e.url)).map((e) => `${e.status} ${e.url} ${e.devServerContentType ?? ''}`);
        entry.pageErrors = obs.pageErrors.concat(obs.console.filter((c) => c.startsWith('error'))).map((t) => t.slice(0, 220)).slice(0, 3);
        entry.devServerMessages = clean(server.output);
        await stop(front);
        await stop(server);
      }
    }
  }
} finally {
  await stopAll();
}
save(`client-${mode}.json`, result);
console.log(JSON.stringify(result, null, 1));
process.exit(0);
