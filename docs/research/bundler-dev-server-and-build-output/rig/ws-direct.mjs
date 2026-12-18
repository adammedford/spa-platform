// The second pass's check of the handshake: a bare WebSocket from a page on https://localhost:8443
// with NO forward proxy, per engine, and in Chromium twice (Playwright's headless shell, and its
// full build in the new headless mode, where that build is installed).
//   node ws-direct.mjs
// The server prints header names, the Sec-Fetch-* values and cookie names; never a cookie value.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { chromium, firefox, webkit } from 'playwright';
import { PORTS, SCRATCH } from './lib.mjs';

const seen = [];
const server = https.createServer({ cert: fs.readFileSync(path.join(SCRATCH, 'tls/cert.pem')), key: fs.readFileSync(path.join(SCRATCH, 'tls/key.pem')) }, (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['__Host-rig-lax=1; Path=/; Secure; HttpOnly; SameSite=Lax', '__Host-rig-strict=1; Path=/; Secure; HttpOnly; SameSite=Strict'] });
  res.end('<!doctype html><meta charset="utf-8"><title>direct</title><p>direct</p>');
});
const wss = new WebSocketServer({ server });
wss.on('connection', (socket, req) => {
  seen.push({
    origin: req.headers.origin,
    secFetch: Object.keys(req.headers).filter((n) => n.startsWith('sec-fetch-')).map((n) => `${n}=${req.headers[n]}`),
    cookieNames: (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')[0]).filter(Boolean),
  });
  socket.send('hello');
});
await new Promise((resolve) => server.listen(PORTS.front, '127.0.0.1', resolve));

const home = path.join(SCRATCH, 'tmp/browser-home');
fs.mkdirSync(home, { recursive: true });
const RUNS = [
  ['chromium, headless shell', () => chromium.launch({ headless: true })],
  ['chromium, full build, new headless', () => chromium.launch({ headless: true, channel: 'chromium' })],
  ['firefox', () => firefox.launch({ headless: true, env: { ...process.env, CFFIXED_USER_HOME: home } })],
  ['webkit', () => webkit.launch({ headless: true })],
];
for (const [name, launch] of RUNS) {
  let browser;
  try { browser = await launch(); } catch (error) { console.log(name, 'did not start:', String(error).split('\n')[0].slice(0, 160)); continue; }
  try {
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    await page.goto(`https://localhost:${PORTS.front}/`);
    const before = seen.length;
    const outcome = await page.evaluate(() => new Promise((resolve) => {
      const ws = new WebSocket(`wss://${location.host}/direct`);
      ws.onmessage = () => resolve('open');
      ws.onerror = () => resolve('error');
      setTimeout(() => resolve('timeout'), 5000);
    }));
    console.log(name, browser.version(), outcome, JSON.stringify(seen.slice(before)));
  } finally {
    await browser.close();
  }
}
wss.close();
server.close();
process.exit(0);
