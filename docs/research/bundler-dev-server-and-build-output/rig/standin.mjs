// A static server that stands in for the deployed document: it answers a release directory the way
// src/Platform.Hosting/Assets.cs answers a release prefix, under the gateway's response headers.
//   node standin.mjs --listen 8444 --root dist --cert c.pem --key k.pem --types content-types.json
//        --log standin.jsonl [--gateway enforce|report-only] [--csp-add "img-src=data:"]
//        [--fragment frag-one=dist-fragment]
// What it reproduces: GET and HEAD only; /bff, /api and /signin-oidc are never files; a path with no
// extension that accepts HTML answers index.html; a missing file is 404 not_found, no-store; the
// content type comes from the extension alone, from the table the scratch dotnet program printed
// (FileExtensionContentTypeProvider), with no charset; files under assets/ get a year and immutable,
// the rest no-cache; /fragments/{id}/{rest} maps to that fragment's directory with no index.html
// fallback. What it does not: a session, the request gate, path normalisation rules, ETag
// revalidation.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { apply, parseAdditions, args } from './gateway-headers.mjs';

const a = args(process.argv);
const mode = a.gateway || 'enforce';
const additions = parseAdditions(a['csp-add']);
const types = JSON.parse(fs.readFileSync(a.types, 'utf8'));
const fragments = new Map((a.fragment || '').split(',').filter(Boolean).map((m) => m.split('=')));
const log = (o) => fs.appendFileSync(a.log, JSON.stringify(o) + '\n');

function contentType(file) {
  const dot = file.lastIndexOf('.');
  const ext = dot < 0 ? '' : file.slice(dot).toLowerCase();
  return types[ext] ?? 'application/octet-stream';
}
function acceptsHtml(req) {
  const accept = req.headers.accept;
  if (!accept) return true;
  return /(^|,)\s*(text\/html|text\/\*|\*\/\*)\s*(;|,|$)/.test(accept) && !/text\/html\s*;\s*q=0(\.0+)?\s*(,|$)/.test(accept);
}
function problem(res, status, code, extra = {}) {
  const headers = apply({ 'content-type': 'application/problem+json', 'cache-control': 'private, no-store', ...extra }, mode, additions);
  res.writeHead(status, headers);
  res.end(JSON.stringify({ status, code }));
}

https.createServer({ cert: fs.readFileSync(a.cert), key: fs.readFileSync(a.key) }, (req, res) => {
  const url = new URL(req.url, 'https://x');
  const entry = { method: req.method, path: url.pathname, dest: req.headers['sec-fetch-dest'], mode: req.headers['sec-fetch-mode'] };
  const done = (status, type, cache) => log({ ...entry, status, type, cache });
  if (req.method !== 'GET' && req.method !== 'HEAD') { problem(res, 405, 'method_not_allowed', { allow: 'GET, HEAD' }); return done(405); }
  if (/^\/(bff|api|signin-oidc|signout-callback-oidc)(\/|$)/i.test(url.pathname)) { problem(res, 404, 'not_found'); return done(404); }

  let root = a.root;
  let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let fallback = true;
  const fragment = /^fragments\/([^/]+)\/(.*)$/.exec(relative);
  if (fragment) {
    if (!fragments.has(fragment[1])) { problem(res, 404, 'not_found'); return done(404); }
    root = fragments.get(fragment[1]);
    relative = fragment[2];
    fallback = false;
  }
  if (relative.split('/').includes('..')) { problem(res, 400, 'invalid_request'); return done(400); }
  const hasExtension = path.posix.basename(relative).includes('.');
  if (fallback && (relative === '' || (!hasExtension && acceptsHtml(req)))) relative = 'index.html';

  const file = path.join(root, relative);
  if (!relative || !fs.existsSync(file) || !fs.statSync(file).isFile()) { problem(res, 404, 'not_found'); return done(404); }
  const body = fs.readFileSync(file);
  const cache = relative.startsWith('assets/') ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  const type = contentType(relative);
  const headers = apply({
    'content-type': type,
    'content-length': String(body.length),
    'cache-control': cache,
    etag: '"' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 32) + '"',
  }, mode, additions);
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  done(200, type, cache);
}).listen(Number(a.listen), '127.0.0.1', () => console.log(`standin ready ${a.listen} root=${a.root} gateway=${mode}`));
