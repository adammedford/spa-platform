// The workstation front of this rig (#1900): one process that answers TLS as the app's host, sends
// the paths the HTTP contract reserves on to the cell untouched, and serves everything else itself,
// from a bundler's dev server or from a build output directory. On what it serves itself it lays the
// response-header set it read from an answer the cell gave for the app's host: the replay.
//
// Research only. It is not a reference, and nothing here is a recommendation of its form.
//
// By hand:
//   node front.mjs --serve dev:5173 --mode report-only --cell 127.0.0.1:5190
//   node front.mjs --serve dir:fx/dist-vite --mode enforce --cell 127.0.0.1:5190
// with RIG_KEY and RIG_CERT naming the front's key and certificate. Options are the fields of
// startFront() below, as --name value.
//
// What it never does: rewrite Host or Origin on the way to the cell, set a Sec-Fetch-* header, hold
// or add a cookie, add a forwarded header, add an Access-Control-* header, or change a header on an
// answer the cell gave. What it adds to the must-never list's picture: under the "own" sources it
// originates a request of its own to the cell, with the app's Host and nothing a browser would add.
//
// It prints and records header names, statuses and the values of the six response headers it
// replays (none is a credential). It never records a cookie, a query value or a body.
import https from "node:https";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The paths contracts/http-contract.md reserves outright, each key ending at a segment boundary
// (the path-split finding, answer 8: a plain prefix sends /bff-client.js to the cell).
export const RESERVED = [
  /^\/bff(\/|$|\?)/, /^\/api\//, /^\/fragments\/[^/]+\/api\//, /^\/signin-oidc(\/|$|\?)/,
  /^\/signout-callback-oidc(\/|$|\?)/, /^\/signout-oidc(\/|$|\?)/, /^\/healthz$/, /^\/readyz$/,
];

// The gateway's response-header set (contracts/http-contract.md -> Response headers). The replay
// copies these six names and no other header of the cell's answer.
export const REPLAYED = [
  "content-security-policy", "x-content-type-options", "referrer-policy",
  "cross-origin-opener-policy", "cross-origin-resource-policy", "strict-transport-security",
];

// A computed policy for the contrast runs: the contract's baseline with no identity provider origin,
// which is the one source a team cannot compute from its own app definition.
export const BASELINE_NO_PROVIDER =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".map": "text/plain",
  ".woff2": "font/woff2", ".txt": "text/plain", ".ico": "image/x-icon",
};

function pairs(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i += 2) out.push([raw[i], raw[i + 1]]);
  return out;
}
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);
const keep = (raw) => pairs(raw).filter(([name]) => !HOP.has(name.toLowerCase())).flat();

/**
 * @param {object} o
 * @param {number} o.port            the front's loopback port
 * @param {string} o.appAuthority    the app's host as the registry has it, port included
 * @param {{host:string,port:number}} o.cell   where the cell's load balancer answers (an address)
 * @param {{kind:"dev",port:number,hostRewrite?:string}|{kind:"dir",root:string}} o.serve
 * @param {"report-only"|"enforce"|"off"} o.mode   how the policy is laid on what the front serves
 * @param {"own"|"ask-first"|"passive"|"computed"|"none"} o.source   where the header set comes from
 * @param {{method:string,path:string}} o.probe   the front's own request, for source "own"
 * @param {"start"|"first-document"} o.when       when source "own" first asks
 * @param {"hold"|"document"|"passive"} o.refresh hold the first copy, ask again per document, or follow
 *                                                the set on every cell answer that passes through
 * @param {"refuse"|"bare"} o.onMissing           with no copy: answer 503, or serve with no set
 */
export async function startFront(o) {
  const opt = {
    port: 8443, appAuthority: "app1.spa-poc.test:8443", mode: "report-only", source: "own",
    probe: { method: "HEAD", path: "/" }, when: "start", refresh: "hold", onMissing: "refuse",
    key: fs.readFileSync(process.env.RIG_KEY), cert: fs.readFileSync(process.env.RIG_CERT), quiet: false, ...o,
  };
  const appHost = opt.appAuthority.split(":")[0];
  const events = [];
  let copy = opt.source === "computed" ? { via: "computed", status: null, at: Date.now(), headers: { "content-security-policy": opt.computed ?? BASELINE_NO_PROVIDER } } : null;
  const say = (event) => {
    events.push({ t: Date.now(), ...event });
    if (!opt.quiet) console.log("[front] " + event.line);
  };

  const six = (headers) => Object.fromEntries(REPLAYED.filter((name) => headers[name] !== undefined).map((name) => [name, String(headers[name])]));
  const same = (a, b) => REPLAYED.every((name) => a[name] === b[name]);

  function take(headers, via, status) {
    const next = six(headers);
    if (!next["content-security-policy"]) {
      say({ kind: "no-set", via, status, line: `${via} -> ${status}: the answer carries no content security policy, nothing taken` });
      return false;
    }
    if (!copy) {
      copy = { via, status, at: Date.now(), headers: next };
      say({ kind: "taken", via, status, names: Object.keys(next), line: `header set taken from the cell: ${via} -> ${status}, ${Object.keys(next).length} headers` });
    } else if (!same(copy.headers, next)) {
      const changed = REPLAYED.filter((name) => copy.headers[name] !== next[name]);
      copy = { via, status, at: Date.now(), headers: next };
      say({ kind: "replaced", via, status, changed, line: `the cell's header set changed (${changed.join(", ")}): the copy is replaced, ${via} -> ${status}` });
    }
    return true;
  }

  // A request of the front's own: the app's Host, and nothing a browser would add.
  function ownRequest() {
    return new Promise((resolve) => {
      const request = https.request({
        host: opt.cell.host, port: opt.cell.port, servername: appHost, rejectUnauthorized: false, agent: false,
        method: opt.probe.method, path: opt.probe.path, headers: { Host: opt.appAuthority, Accept: "*/*", ...(opt.probe.headers ?? {}) }, timeout: 4000,
      }, (response) => {
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, setCookie: (response.headers["set-cookie"] ?? []).length }));
      });
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", (error) => resolve({ error: error.code || error.message }));
      request.end();
    });
  }

  async function ask(why) {
    const via = `own ${opt.probe.method} ${opt.probe.path}`;
    const answer = await ownRequest();
    if (answer.error) {
      say({ kind: "unreachable", via, why, error: answer.error, held: Boolean(copy), line: `the cell did not answer (${answer.error}) at ${why}; ${copy ? "the copy held is kept" : "no copy is held"}` });
      return false;
    }
    return take(answer.headers, via, answer.status);
  }

  // Sends a browser's request on to the cell exactly as it came. `sink` gets the answer.
  function sendOn(req, onAnswer, onError) {
    const up = https.request({
      host: opt.cell.host, port: opt.cell.port, servername: appHost, rejectUnauthorized: false, agent: false,
      method: req.method, path: req.url, headers: keep(req.rawHeaders),
    }, onAnswer);
    up.on("error", onError);
    return up;
  }

  function lay(headers) {
    if (opt.mode === "off" || !copy) return headers;
    const out = {};
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase();
      if (lower.startsWith("access-control-")) continue; // as the gateway strips an upstream's
      if (lower === "content-security-policy" || lower === "content-security-policy-report-only") continue;
      out[lower] = value;
    }
    for (const name of REPLAYED) {
      if (copy.headers[name] === undefined) continue;
      if (name === "content-security-policy") {
        out[opt.mode === "report-only" ? "content-security-policy-report-only" : "content-security-policy"] = copy.headers[name];
      } else {
        out[name] = copy.headers[name];
      }
    }
    return out;
  }

  function own(res, status, type, body) {
    res.writeHead(status, lay({ "content-type": type, "cache-control": "no-store", "content-length": String(Buffer.byteLength(body)) }));
    res.end(body);
  }

  const isDocument = (req) => req.headers["sec-fetch-dest"] === "document" || (req.headers["sec-fetch-dest"] === undefined && /text\/html/.test(req.headers.accept ?? ""));
  let documents = 0;

  async function serveOwn(req, res) {
    const document = isDocument(req);
    if (document) documents += 1;
    if (opt.source === "ask-first" && document) {
      // The browser's own navigation request, sent on first; its answer's headers are the set, its
      // body and any cookie it sets are dropped here.
      await new Promise((resolve) => {
        const up = sendOn(req, (answer) => {
          answer.resume();
          const names = (answer.headers["set-cookie"] ?? []).map((cookie) => cookie.split("=")[0].replace(/\..*$/, ".*"));
          say({ kind: "asked-first", status: answer.statusCode, droppedSetCookie: names, hadLocation: answer.headers.location !== undefined, line: `asked the cell first: ${req.method} ${req.url.split("?")[0]} -> ${answer.statusCode}${names.length ? `, dropped Set-Cookie [${names.join(", ")}]` : ""}` });
          take(answer.headers, "the browser's own navigation, sent on first", answer.statusCode);
          answer.on("end", resolve);
        }, (error) => {
          say({ kind: "unreachable", why: "ask-first", error: error.code, held: Boolean(copy), line: `the cell did not answer (${error.code}) when asked first` });
          resolve();
        });
        up.end();
      });
    } else if (opt.source === "own" && (!copy || (opt.refresh === "document" && document))) {
      await ask(copy ? "a document request" : "the first request with no copy");
    }
    if (!copy && opt.mode !== "off" && opt.onMissing === "refuse" && opt.source !== "none" && opt.source !== "passive") {
      const body = "<!doctype html><title>front: no header set</title><h1>The front holds no response-header set</h1>" +
        "<p>The cell did not answer, and the front serves nothing without the set it replays. Start the cell, or the tunnel to it, and reload.</p>";
      res.writeHead(503, { "content-type": "text/html", "cache-control": "no-store", "content-length": String(Buffer.byteLength(body)) });
      res.end(body);
      say({ kind: "refused", path: req.url.split("?")[0], line: `503 for ${req.url.split("?")[0]}: no header set is held` });
      return;
    }
    if (!copy && opt.mode !== "off" && document) {
      say({ kind: "bare", path: req.url.split("?")[0], line: `served ${req.url.split("?")[0]} with no header set: none is held` });
    }
    if (opt.serve.kind === "dev") return serveDev(req, res);
    return serveDir(req, res);
  }

  function serveDev(req, res) {
    const headers = keep(req.rawHeaders);
    if (opt.serve.hostRewrite) for (let i = 0; i < headers.length; i += 2) if (headers[i].toLowerCase() === "host") headers[i + 1] = opt.serve.hostRewrite;
    const up = http.request({ host: "127.0.0.1", port: opt.serve.port, method: req.method, path: req.url, headers, agent: false }, (answer) => {
      const sent = answer.headers;
      seen.push({ path: req.url.split("?")[0], status: answer.statusCode, devServerHeaderNames: Object.keys(sent), devServerOwn: Object.fromEntries(Object.entries(sent).filter(([name]) => name.startsWith("access-control-") || name === "cache-control" || name === "x-powered-by" || REPLAYED.includes(name) || name === "content-security-policy-report-only")) });
      res.writeHead(answer.statusCode, lay(sent));
      answer.pipe(res);
    });
    up.on("error", (error) => {
      say({ kind: "dev-server-unreachable", error: error.code, line: `the dev server did not answer (${error.code})` });
      own(res, 502, "text/plain", "front: the dev server did not answer\n");
    });
    req.pipe(up);
  }

  // The one rule of the asset endpoint this mode restates: a path with no extension answers the
  // document. A missing file with an extension is the front's own 404. It claims nothing of the
  // endpoint's content types or cache rules: the types are a short table of its own, and everything
  // is no-store so that a rebuild is seen on the next load.
  function serveDir(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") return own(res, 405, "text/plain", "front: GET and HEAD only\n");
    let relative = decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "");
    if (relative.split("/").includes("..")) return own(res, 400, "text/plain", "front: bad path\n");
    const extension = path.posix.extname(relative);
    if (relative === "" || extension === "") relative = "index.html";
    const file = path.join(opt.serve.root, relative);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      seen.push({ path: req.url.split("?")[0], status: 404, served: "front 404" });
      return own(res, 404, "text/plain", "front: no such file in the build directory\n");
    }
    const body = fs.readFileSync(file);
    seen.push({ path: req.url.split("?")[0], status: 200, served: relative });
    res.writeHead(200, lay({ "content-type": TYPES[path.posix.extname(relative)] ?? "application/octet-stream", "content-length": String(body.length), "cache-control": "no-store" }));
    res.end(req.method === "HEAD" ? undefined : body);
  }

  const seen = [];
  const passed = [];
  const server = https.createServer({ key: opt.key, cert: opt.cert }, (req, res) => {
    if (req.headers.host !== opt.appAuthority) {
      res.writeHead(421, { "content-type": "text/plain" });
      res.end("front: this listener answers as " + opt.appAuthority + " only\n");
      say({ kind: "wrong-authority", host: req.headers.host, line: `421 for Host ${req.headers.host}` });
      return;
    }
    if (RESERVED.some((key) => key.test(req.url))) {
      const up = sendOn(req, (answer) => {
        passed.push({ method: req.method, path: req.url.split("?")[0], status: answer.statusCode });
        if (opt.source === "passive" || opt.refresh === "passive") take(answer.headers, `the cell's answer to ${req.method} ${req.url.split("?")[0]}, passing through`, answer.statusCode);
        else if (copy && opt.source !== "computed") {
          const now = six(answer.headers);
          if (now["content-security-policy"] && !same(copy.headers, now) && !copy.warned) {
            copy.warned = true;
            say({ kind: "differs", changed: REPLAYED.filter((name) => copy.headers[name] !== now[name]), line: "the cell's header set differs from the copy held; the copy is kept (refresh: " + opt.refresh + ")" });
          }
        }
        res.writeHead(answer.statusCode, answer.statusMessage, keep(answer.rawHeaders)); // every end-to-end header as the cell sent it
        answer.pipe(res);
      }, (error) => {
        say({ kind: "unreachable", why: "a gateway path", path: req.url.split("?")[0], error: error.code, held: Boolean(copy), line: `502 for ${req.url.split("?")[0]}: the cell did not answer (${error.code})` });
        res.writeHead(502, { "content-type": "text/plain", "cache-control": "no-store" });
        res.end("front: the cell did not answer\n");
      });
      req.pipe(up);
      return;
    }
    serveOwn(req, res).catch((error) => {
      say({ kind: "error", line: "front error: " + String(error.message).slice(0, 200) });
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("front: error\n");
    });
  });

  // The hot-reload socket: an upgrade on a path that is not reserved goes to the dev server as it came.
  const upgrades = [];
  server.on("upgrade", (req, socket, head) => {
    const entry = { path: req.url.split("?")[0], queryKeys: (req.url.split("?")[1] ?? "").split("&").filter(Boolean).map((pair) => pair.split("=")[0]), host: req.headers.host, origin: req.headers.origin, cookieNames: (req.headers.cookie ?? "").split(";").map((cookie) => cookie.trim().split("=")[0].replace(/\..*$/, ".*")).filter(Boolean) };
    upgrades.push(entry);
    if (req.headers.host !== opt.appAuthority || opt.serve.kind !== "dev" || RESERVED.some((key) => key.test(req.url))) {
      entry.answer = "refused by the front";
      socket.end("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const up = net.connect(opt.serve.port, "127.0.0.1", () => {
      let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [name, value] of pairs(req.rawHeaders)) raw += `${name}: ${name.toLowerCase() === "host" && opt.serve.hostRewrite ? opt.serve.hostRewrite : value}\r\n`;
      up.write(raw + "\r\n");
      if (head.length) up.write(head);
      up.once("data", (chunk) => {
        const lines = chunk.toString("latin1").split("\r\n\r\n")[0].split("\r\n");
        entry.answer = lines[0];
        entry.answerHeaderNames = lines.slice(1).map((line) => line.split(":")[0].toLowerCase());
      });
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", (error) => { entry.answer = "dev server: " + error.code; socket.destroy(); });
    socket.on("error", () => up.destroy());
  });

  if (opt.source === "own" && opt.when === "start") await ask("start");
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(opt.port, "127.0.0.1", resolve); });
  say({ kind: "listening", line: `answering as https://${opt.appAuthority} on 127.0.0.1:${opt.port}; serve=${opt.serve.kind} mode=${opt.mode} source=${opt.source} refresh=${opt.refresh} onMissing=${opt.onMissing}` });

  return {
    events, seen, passed, upgrades,
    get copy() { return copy ? { via: copy.via, status: copy.status, headers: { ...copy.headers } } : null; },
    get documents() { return documents; },
    ask,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = {};
  for (let i = 2; i < process.argv.length; i += 2) a[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  const [kind, where] = (a.serve ?? "dev:5173").split(":");
  const [host, port] = (a.cell ?? "127.0.0.1:5190").split(":");
  await startFront({
    port: Number(a.port ?? 8443), cell: { host, port: Number(port) },
    serve: kind === "dev" ? { kind, port: Number(where) } : { kind: "dir", root: path.resolve(where) },
    mode: a.mode ?? "report-only", source: a.source ?? "own", when: a.when ?? "start", refresh: a.refresh ?? "hold", onMissing: a["on-missing"] ?? "refuse",
  });
}
