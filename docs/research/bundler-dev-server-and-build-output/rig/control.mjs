// The control: before anything is measured, each engine must reach the stand-in under the app's
// name, find itself in a secure context, and open a wss socket through the forward proxy.
import https from 'node:https';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import { ENGINES, HOST, PORTS, SCRATCH, launch, startProxy, stopAll, save } from './lib.mjs';
import path from 'node:path';

const server = https.createServer({ cert: fs.readFileSync(path.join(SCRATCH, 'tls/cert.pem')), key: fs.readFileSync(path.join(SCRATCH, 'tls/key.pem')) }, (req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><meta charset="utf-8"><title>control</title><p>control</p>');
});
const seen = [];
const wss = new WebSocketServer({ server });
wss.on('connection', (socket, req) => {
  seen.push({ host: req.headers.host, origin: req.headers.origin, headerNames: Object.keys(req.headers) });
  socket.send('hello');
});
await new Promise((resolve) => server.listen(PORTS.front, '127.0.0.1', resolve));
await startProxy();

const results = {};
for (const name of Object.keys(ENGINES)) {
  const browser = await launch(name);
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const response = await page.goto(`https://${HOST}/`);
  results[name] = {
    version: browser.version(),
    status: response.status(),
    locationOrigin: await page.evaluate(() => location.origin),
    secureContext: await page.evaluate(() => window.isSecureContext),
    wss: await page.evaluate(() => new Promise((resolve) => {
      const ws = new WebSocket(`wss://${location.host}/control`);
      ws.onmessage = (e) => resolve('message: ' + e.data);
      ws.onerror = () => resolve('error');
      setTimeout(() => resolve('timeout'), 5000);
    })),
  };
  await browser.close();
}
results.serverSaw = seen;
save('control.json', results);
console.log(JSON.stringify(results, null, 1));
server.close();
wss.close();
await stopAll();
process.exit(0);
