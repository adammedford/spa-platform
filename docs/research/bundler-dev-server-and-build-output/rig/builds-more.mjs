// The second pass's extra build comparisons: six more changes of one file each, for both bundlers,
// without maps and with hidden maps, each compared with a first build file by file by SHA-256.
//   node builds-more.mjs
// The question is builds.mjs's: is there an assets/ path that both builds hold with other bytes?
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { SCRATCH, bin } from './lib.mjs';

const FX = path.join(SCRATCH, 'fx');
const WORK = path.join(SCRATCH, 'build-more');

function copyFixture() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  for (const entry of ['index.html', 'webpack.index.html', 'vite.config.mjs', 'webpack.config.cjs', 'src', 'public']) fs.cpSync(path.join(FX, entry), path.join(WORK, entry), { recursive: true });
  fs.writeFileSync(path.join(WORK, 'src/hot.js'), "export const hotValue = 'hot-v1';\n");
  fs.writeFileSync(path.join(WORK, 'src/hot.css'), '.probe-hot-css { color: rgb(20, 20, 20); }\n');
}
function build(bundler, env) {
  execFileSync(process.execPath, bundler === 'vite' ? [bin('vite/bin/vite.js'), 'build'] : [bin('webpack/bin/webpack.js')],
    { cwd: WORK, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...(bundler === 'vite' ? {} : { RIG_WEBPACK: 'build' }), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const dir = path.join(WORK, bundler === 'vite' ? 'dist' : 'dist-webpack');
  const files = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return files;
}
function compare(first, next) {
  const out = { samePathSameBytes: 0, assetsSamePathOtherBytes: [], otherSamePathOtherBytes: [], onlyInFirst: [], onlyInNext: [] };
  for (const [file, hash] of Object.entries(first)) {
    if (!(file in next)) out.onlyInFirst.push(file);
    else if (next[file] === hash) out.samePathSameBytes += 1;
    else (file.startsWith('assets/') ? out.assetsSamePathOtherBytes : out.otherSamePathOtherBytes).push(file);
  }
  for (const file of Object.keys(next)) if (!(file in first)) out.onlyInNext.push(file);
  return out;
}

// null: one byte appended to a binary file.
const EDITS = {
  "a lazy chunk's stylesheet": ['src/lazy.css', (text) => text.replace(/\}\s*$/, ' margin: 1px; }\n')],
  "the entry's stylesheet": ['src/style.css', (text) => `${text}\n.more { margin: 2px; }\n`],
  'a lazy module': ['src/lazy.js', (text) => text.replace('lazy-loaded', 'lazy-changed')],
  'the worker': ['src/worker.js', (text) => `${text}\nself.more = 1;\n`],
  'the large image': ['src/big.png', null],
  'white space alone in a module': ['src/lazy.js', (text) => `\n\n${text.replace(/;/g, ' ;')}`],
};

for (const bundler of ['vite', 'webpack']) {
  for (const env of [{}, { RIG_SOURCEMAP: bundler === 'vite' ? 'hidden' : 'hidden-source-map' }]) {
    copyFixture();
    const first = build(bundler, env);
    for (const [name, [file, edit]] of Object.entries(EDITS)) {
      const full = path.join(WORK, file);
      const original = fs.readFileSync(full);
      fs.writeFileSync(full, edit ? edit(original.toString()) : Buffer.concat([original, Buffer.from([0])]));
      let outcome;
      try { outcome = compare(first, build(bundler, env)); } catch (error) { outcome = `build failed: ${String(error.stderr).split('\n').find((l) => l.trim()) ?? ''}`.slice(0, 160); }
      fs.writeFileSync(full, original);
      console.log(`${bundler} ${JSON.stringify(env)} | ${name} | ${JSON.stringify(outcome)}`);
    }
  }
}
fs.rmSync(WORK, { recursive: true, force: true });
