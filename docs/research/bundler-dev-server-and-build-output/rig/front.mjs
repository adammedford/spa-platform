// A plain TLS reverse proxy that answers under another host name and sends everything, the upgrade
// included, to one dev server on loopback. It stands in for a front; it splits no paths.
//   node front.mjs --listen 8443 --target 5173 --cert c.pem --key k.pem --log front.jsonl
//        [--gateway off|enforce|report-only] [--csp-add "style-src='unsafe-inline'"]
//        [--host-rewrite localhost:5173]
// Host is passed through unchanged unless --host-rewrite is given. With --gateway, the gateway's
// response headers are laid over what the dev server sent, as the gateway lays them over an
// upstream's. The log holds header names, and the values of Host, Origin, Sec-Fetch-*, Upgrade and
// the dev server's Access-Control-* only; a query string is logged as its keys.
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import { apply, parseAdditions, args } from './gateway-headers.mjs';

const a = args(process.argv);
const mode = a.gateway || 'off';
const additions = parseAdditions(a['csp-add']);
const log = (o) => fs.appendFileSync(a.log, JSON.stringify(o) + '\n');
const SHOWN = ['host', 'origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'upgrade', 'connection', 'sec-websocket-protocol'];

function redact(url) {
  const [path, query] = url.split('?');
  if (!query) return path;
  return path + '?' + query.split('&').map((kv) => kv.split('=')[0] + (kv.includes('=') ? '=<redacted>' : '')).join('&');
}
function shown(headers) {
  const out = {};
  for (const name of SHOWN) if (headers[name] !== undefined) out[name] = headers[name];
  return out;
}
function upstreamHeaders(headers) {
  const out = { ...headers };
  if (a['host-rewrite']) out.host = a['host-rewrite'];
  return out;
}

const server = https.createServer({ cert: fs.readFileSync(a.cert), key: fs.readFileSync(a.key) }, (req, res) => {
  const up = http.request({ host: 'localhost', port: Number(a.target), method: req.method, path: req.url, headers: upstreamHeaders(req.headers) }, (ur) => {
    const sent = Object.keys(ur.headers);
    const accessControl = Object.fromEntries(Object.entries(ur.headers).filter(([n]) => n.startsWith('access-control-')));
    log({ kind: 'request', method: req.method, url: redact(req.url), requestHeaderNames: Object.keys(req.headers), request: shown(req.headers), status: ur.statusCode, devServerHeaderNames: sent, devServerAccessControl: accessControl, devServerContentType: ur.headers['content-type'], devServerCacheControl: ur.headers['cache-control'] });
    const headers = apply({ ...ur.headers }, mode, additions);
    // Two cookies shaped like the gateway's pair, set on the document, so that the upgrade can be
    // seen to carry them or not. Their values say nothing.
    if (req.url === '/') headers['set-cookie'] = ['__Host-rig-lax=1; Path=/; Secure; HttpOnly; SameSite=Lax', '__Host-rig-strict=1; Path=/; Secure; HttpOnly; SameSite=Strict'];
    res.writeHead(ur.statusCode, headers);
    ur.pipe(res);
  });
  up.on('error', (e) => {
    log({ kind: 'request', method: req.method, url: redact(req.url), error: e.code });
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('front: target unreachable\n');
  });
  req.pipe(up);
});

server.on('upgrade', (req, socket, head) => {
  const entry = { kind: 'upgrade', url: redact(req.url), requestHeaderNames: Object.keys(req.headers), request: shown(req.headers), cookieNames: (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')[0]).filter(Boolean) };
  const up = net.connect(Number(a.target), 'localhost', () => {
    const headers = upstreamHeaders(req.headers);
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [name, value] of Object.entries(headers)) raw += `${name}: ${value}\r\n`;
    up.write(raw + '\r\n');
    if (head.length) up.write(head);
    up.once('data', (chunk) => {
      entry.devServerAnswer = chunk.toString('latin1').split('\r\n')[0];
      log(entry);
    });
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', (e) => { entry.error = e.code; log(entry); socket.destroy(); });
  socket.on('error', () => up.destroy());
});

server.listen(Number(a.listen), '127.0.0.1', () => console.log(`front ready ${a.listen} -> ${a.target} gateway=${mode}`));
