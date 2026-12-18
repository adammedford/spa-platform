// Which response headers of the cell reach the browser's side of the front, by name.
import { control, reserved, startFront, rawRequest, statusOf, headerNames, APP_HOST } from "./lib.mjs";
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const front = await startFront({ port: FRONT_PORT, proxy: reserved(`https://${info.tls}`) });
const mark = (await control("/exchanges?from=1000000")).count;
const viaFront = await rawRequest({ host: "127.0.0.1", port: FRONT_PORT, secure: true, servername: APP_HOST, head: `GET /bff/session HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n` });
const document = await rawRequest({ host: "127.0.0.1", port: FRONT_PORT, secure: true, servername: APP_HOST, head: `GET / HTTP/1.1\r\nHost: ${APP_HOST}:8443\r\nAccept: text/html\r\nConnection: close\r\n\r\n` });
const atCell = (await control(`/exchanges?from=${mark}`)).exchanges[0];
console.log(JSON.stringify({ status: statusOf(viaFront), browserSide: headerNames(viaFront).sort(), cellSent: atCell.responseHeaderNames, devServerDocument: headerNames(document).sort(), cellRequestHeaderNames: atCell.requestHeaderNames }, null, 1));
await front.close();
process.exit(0);
