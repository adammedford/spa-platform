// Items 3 and 5: each bundler's production build, read against contracts/s3-layout.md.
//   node builds.mjs
// It copies the fixture to two directories at different depths, builds it there in fresh processes,
// changes the source in stated ways, and compares the builds file by file by SHA-256. The question
// it puts to every pair of builds: is there an assets/ path that both hold with different bytes?
// That is the case the write-once claim would refuse.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { SCRATCH, bin, save } from './lib.mjs';

const FX = path.join(SCRATCH, 'fx');
const ONE = path.join(SCRATCH, 'build-one');
const TWO = path.join(SCRATCH, 'build-two/a/deeper/checkout');
const ORIGINAL_HOT = "export const hotValue = 'hot-v1';\n";
const ORIGINAL_HOT_CSS = '.probe-hot-css { color: rgb(20, 20, 20); }\n';

function copyFixture(to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const entry of ['index.html', 'webpack.index.html', 'vite.config.mjs', 'webpack.config.cjs', 'src', 'public']) {
    fs.cpSync(path.join(FX, entry), path.join(to, entry), { recursive: true });
  }
  // The dev scenarios edit these two in the fixture while they run; a copy starts from the originals.
  fs.writeFileSync(path.join(to, 'src/hot.js'), ORIGINAL_HOT);
  fs.writeFileSync(path.join(to, 'src/hot.css'), ORIGINAL_HOT_CSS);
}

function build(bundler, cwd, env = {}) {
  const out = bundler === 'vite' ? 'dist' : 'dist-webpack';
  const file = bundler === 'vite' ? bin('vite/bin/vite.js') : bin('webpack/bin/webpack.js');
  const argv = bundler === 'vite' ? ['build'] : [];
  const baseEnv = bundler === 'vite' ? {} : { RIG_WEBPACK: 'build' };
  let output;
  try {
    output = execFileSync(process.execPath, [file, ...argv], { cwd, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  } catch (error) {
    output = 'BUILD FAILED\n' + (error.stdout?.toString() ?? '') + (error.stderr?.toString() ?? '');
  }
  return { dir: path.join(cwd, env.RIG_OUT || out), output };
}

function manifest(dir) {
  const files = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files;
}

// What a publish of `next` after `first` would meet.
function compare(first, next) {
  const out = { samePathSameBytes: [], assetsSamePathOtherBytes: [], otherSamePathOtherBytes: [], onlyInFirst: [], onlyInNext: [] };
  for (const [file, hash] of Object.entries(first)) {
    if (!(file in next)) out.onlyInFirst.push(file);
    else if (next[file] === hash) out.samePathSameBytes.push(file);
    else (file.startsWith('assets/') ? out.assetsSamePathOtherBytes : out.otherSamePathOtherBytes).push(file);
  }
  for (const file of Object.keys(next)) if (!(file in first)) out.onlyInNext.push(file);
  out.samePathSameBytes = out.samePathSameBytes.length;
  return out;
}

const hashed = (file) => /[-.][A-Za-z0-9_-]{8,}\.[a-z0-9.]+$/.test(file);
function layout(files) {
  const names = Object.keys(files).sort();
  return {
    root: names.filter((f) => !f.includes('/')),
    assetsHashed: names.filter((f) => f.startsWith('assets/') && hashed(f)),
    assetsUnhashed: names.filter((f) => f.startsWith('assets/') && !hashed(f)),
    elsewhere: names.filter((f) => f.includes('/') && !f.startsWith('assets/')),
  };
}

function leaks(dir) {
  const found = [];
  for (const file of Object.keys(manifest(dir))) {
    const text = fs.readFileSync(path.join(dir, file)).toString('latin1');
    if (text.includes(SCRATCH) || text.includes(os.homedir())) found.push(file);
  }
  return found;
}

function maps(dir) {
  const out = [];
  for (const file of Object.keys(manifest(dir)).sort()) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    if (file.endsWith('.map')) {
      const map = JSON.parse(text);
      out.push({ file, sources: map.sources, hasSourcesContent: Array.isArray(map.sourcesContent) && map.sourcesContent.some(Boolean), sourceRoot: map.sourceRoot ?? null });
    } else if (/\.(js|css)$/.test(file)) {
      const comment = /sourceMappingURL=([^\s*]+)\s*(\*\/)?\s*$/.exec(text);
      if (comment) out.push({ file, sourceMappingURL: comment[1].startsWith('data:') ? 'data: (inline map)' : comment[1] });
    }
  }
  return out;
}

const result = {};
for (const bundler of ['vite', 'webpack']) {
  const r = (result[bundler] = {});
  copyFixture(ONE);
  copyFixture(TWO);

  const a = build(bundler, ONE);
  r.buildOutputTail = a.output.split('\n').filter((l) => l.trim()).slice(-16);
  const first = manifest(a.dir);
  r.layout = layout(first);
  r.indexHtml = fs.readFileSync(path.join(a.dir, 'index.html'), 'utf8');
  r.absolutePathsIn = leaks(a.dir);

  r.sameSourceSameDirectory = compare(first, manifest(build(bundler, ONE).dir));
  r.sameSourceOtherDirectory = compare(first, manifest(build(bundler, TWO).dir));

  // A changed module.
  fs.writeFileSync(path.join(ONE, 'src/hot.js'), "export const hotValue = 'hot-changed';\n");
  r.changedModule = compare(first, manifest(build(bundler, ONE).dir));
  fs.writeFileSync(path.join(ONE, 'src/hot.js'), ORIGINAL_HOT);

  // A changed file that is copied in unhashed under assets/.
  const logo = path.join(ONE, 'public/assets/logo.svg');
  const logoText = fs.readFileSync(logo, 'utf8');
  fs.writeFileSync(logo, logoText.replace('#462', '#264'));
  r.changedCopiedFileUnderAssets = compare(first, manifest(build(bundler, ONE).dir));
  fs.writeFileSync(logo, logoText);

  // Source maps: where they land, and a change that alters only what the map holds.
  const mapSettings = bundler === 'vite' ? ['true', 'hidden', 'inline'] : ['source-map', 'hidden-source-map', 'nosources-source-map'];
  r.sourceMaps = {};
  for (const setting of mapSettings) {
    const withMap = build(bundler, ONE, { RIG_SOURCEMAP: setting });
    const before = manifest(withMap.dir);
    const entry = { files: Object.keys(before).sort(), maps: maps(withMap.dir), absolutePathsIn: leaks(withMap.dir) };
    entry.sameSourceOtherDirectory = compare(before, manifest(build(bundler, TWO, { RIG_SOURCEMAP: setting }).dir));
    const lazy = path.join(ONE, 'src/lazy.js');
    const lazyText = fs.readFileSync(lazy, 'utf8');
    fs.writeFileSync(lazy, '// A comment only: the minified chunk cannot differ, the map can.\n' + lazyText);
    entry.commentOnlyChange = compare(before, manifest(build(bundler, ONE, { RIG_SOURCEMAP: setting }).dir));
    fs.writeFileSync(lazy, lazyText);
    r.sourceMaps[setting] = entry;
  }

  // A base path other than '/'.
  r.base = {};
  for (const base of bundler === 'vite' ? ['/sub/', './', '/fragments/frag-one/'] : ['/sub/', 'auto', '/fragments/frag-one/']) {
    const based = build(bundler, ONE, { RIG_BASE: base, RIG_OUT: 'dist-base-' + base.replace(/[^a-z]/g, '') });
    const files = manifest(based.dir);
    const html = fs.existsSync(path.join(based.dir, 'index.html')) ? fs.readFileSync(path.join(based.dir, 'index.html'), 'utf8') : '';
    r.base[base] = {
      failed: based.output.startsWith('BUILD FAILED') ? based.output.slice(0, 400) : false,
      layout: layout(files),
      referencesInIndexHtml: [...html.matchAll(/(?:src|href)=["']?([^"' >]+)/g)].map((m) => m[1].replace(/[-.][A-Za-z0-9_-]{8,}\./, '.<hash>.')),
    };
  }
}

// webpack with no configuration file at all.
const STOCK = path.join(SCRATCH, 'build-stock');
fs.rmSync(STOCK, { recursive: true, force: true });
fs.mkdirSync(path.join(STOCK, 'src'), { recursive: true });
fs.writeFileSync(path.join(STOCK, 'src/index.js'), "import('./lazy.js').then((m) => console.log(m.value));\n");
fs.writeFileSync(path.join(STOCK, 'src/lazy.js'), "export const value = 'lazy';\n");
let stockOutput;
try { stockOutput = execFileSync(process.execPath, [bin('webpack/bin/webpack.js')], { cwd: STOCK, env: { ...process.env, NO_COLOR: '1' } }).toString(); } catch (e) { stockOutput = 'FAILED ' + e.stdout + e.stderr; }
result.webpackNoConfiguration = { files: Object.keys(manifest(path.join(STOCK, 'dist'))).sort(), outputTail: stockOutput.split('\n').filter((l) => l.trim()).slice(-8) };

save('builds.json', result);
console.log(JSON.stringify(result, null, 1));
