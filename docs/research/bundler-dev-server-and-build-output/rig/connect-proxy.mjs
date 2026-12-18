// A forward proxy for the browsers under test, so that a name no resolver knows reaches a loopback
// listener without a hosts-file line. It answers CONNECT only, and only for the names it was given:
//   node connect-proxy.mjs --listen 9080 --map app1.spa-rig.test:443=8443,app1.spa-rig.test:8444=8444
// The browser still sends the name in SNI and in Host; the proxy sees neither.
import http from 'node:http';
import net from 'node:net';
import { args } from './gateway-headers.mjs';

const a = args(process.argv);
const map = new Map((a.map || '').split(',').filter(Boolean).map((m) => m.split('=')));

const server = http.createServer((req, res) => {
  res.writeHead(502, { 'content-type': 'text/plain' });
  res.end('connect-proxy: CONNECT only\n');
});
server.on('connect', (req, client, head) => {
  // A loopback name goes where it says: the browsers send a socket to ws://localhost:<port> through
  // the proxy too, and refusing it would hide what the engine itself decides.
  const loopback = /^(localhost|127\.0\.0\.1):(\d+)$/.exec(req.url);
  const port = map.get(req.url) ?? (loopback ? loopback[2] : undefined);
  if (!port) {
    client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    return;
  }
  const upstream = net.connect(Number(port), loopback ? 'localhost' : '127.0.0.1', () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
});
server.listen(Number(a.listen), '127.0.0.1', () => console.log(`connect-proxy ready ${a.listen}`));
