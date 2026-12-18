// A plain echo server that stands in for an upstream behind a dev-server proxy table.
//   node echo.mjs --listen 9081 --log echo.jsonl --canary <value made at run time>
// It answers with what it received, as header names, the values of the headers a gate would read,
// and whether the canary was in Cookie or Authorization (never the value). It sends two Set-Cookie
// headers and three Access-Control-* headers, to see what a browser does with them through a proxy.
import http from 'node:http';
import fs from 'node:fs';
import { args } from './gateway-headers.mjs';

const a = args(process.argv);
const SHOWN = ['host', 'origin', 'referer', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'via', 'connection', 'x-csrf-token'];

http.createServer((req, res) => {
  const seen = {
    method: req.method,
    url: req.url,
    headerNames: Object.keys(req.headers),
    shown: Object.fromEntries(SHOWN.filter((n) => req.headers[n] !== undefined).map((n) => [n, req.headers[n]])),
    cookieNames: (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')[0]).filter(Boolean),
    canaryInCookie: (req.headers.cookie || '').includes(a.canary),
    authorizationScheme: req.headers.authorization ? req.headers.authorization.split(' ')[0] : null,
    canaryInAuthorization: (req.headers.authorization || '').includes(a.canary),
  };
  fs.appendFileSync(a.log, JSON.stringify(seen) + '\n');
  const body = JSON.stringify(seen);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Set-Cookie', [`__Host-rig-session=${a.canary}; Path=/; Secure; HttpOnly; SameSite=Lax`, 'rig-plain=set-by-target; Path=/']);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Expose-Headers', 'X-Rig');
  res.setHeader('X-Rig', 'from-target');
  res.writeHead(200);
  res.end(body);
}).listen(Number(a.listen), '127.0.0.1', () => console.log(`echo ready ${a.listen}`));
