// The second front shape of #1882 (Chromium): a separate reverse proxy, nginx in a container, that
// answers as the app's host over TLS, sends the reserved paths on to the cell and everything else,
// the hot-reload socket included, to a plain-http dev server.
//   node shapeb.mjs [variant ...]
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { control, startFront, launch, watch, cookieShapes, settle, sleep, cellMark, cellSince, lineMark, linesSince, brief, APP, APP_HOST, here } from "./lib.mjs";

const IMAGE = process.env.RIG_NGINX_IMAGE || "public.ecr.aws/nginx/nginx-unprivileged:stable-alpine";
const DEV_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const FRONT_PORT = Number(process.env.RIG_FRONT_B_PORT || 5283);
const info = await control("/info");
const cellPort = info.tls.split(":")[1];
const scratch = process.env.RIG_NGINX_DIR;
const labelFile = path.join(here, "spa/src/label.js");

const RESERVED = "^/(bff(/|$)|api/|fragments/[^/]+/api/|signin-oidc(/|$)|signout-callback-oidc(/|$)|signout-oidc(/|$)|healthz$|readyz$)";

function conf({ cellHost = "proxy_set_header Host $http_host;", upgrade = true, serverName = true }) {
  return `
pid /tmp/nginx.pid;
events {}
http {
  access_log off;
  map $http_upgrade $connection_upgrade { default upgrade; '' close; }
  server {
    listen 8443 ssl;
    ssl_certificate /rig/front.crt;
    ssl_certificate_key /rig/front.key;

    # The paths the HTTP contract reserves outright: on to the cell, by address, unchanged.
    location ~ ${RESERVED} {
      proxy_pass https://host.docker.internal:${cellPort};
      proxy_http_version 1.1;
      ${cellHost}
      ${serverName ? `proxy_ssl_server_name on;\n      proxy_ssl_name ${APP_HOST};` : ""}
      proxy_ssl_verify off;
    }

    # Everything else, the hot-reload socket included: the dev server.
    location / {
      proxy_pass http://host.docker.internal:${DEV_PORT};
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      ${upgrade ? "proxy_set_header Upgrade $http_upgrade;\n      proxy_set_header Connection $connection_upgrade;" : ""}
    }
  }
}
`;
}

const variants = {
  "kept": { nginx: {}, allowedHosts: [APP_HOST] },
  "nginx-default-host": { nginx: { cellHost: "" }, allowedHosts: [APP_HOST] },
  "host-without-port": { nginx: { cellHost: "proxy_set_header Host $host;" }, allowedHosts: [APP_HOST] },
  "no-server-name": { nginx: { serverName: false }, allowedHosts: [APP_HOST] },
  "dev-server-host-check": { nginx: {}, allowedHosts: [] },
  "no-upgrade-headers": { nginx: { upgrade: false }, allowedHosts: [APP_HOST] },
};

function waitPort(port) {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port });
      socket.on("connect", () => { socket.destroy(); resolve(); });
      socket.on("error", () => (++tries > 50 ? reject(new Error("the front never listened")) : setTimeout(attempt, 200)));
    };
    attempt();
  });
}

const read = (page, expression, argument) => page.evaluate(expression, argument).catch((error) => ({ evaluateFailed: String(error.message).split("\n")[0].slice(0, 200) }));
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(variants);
const out = {};

for (const name of names) {
  const variant = variants[name];
  const record = (out[name] = {});
  fs.writeFileSync(path.join(scratch, "nginx.conf"), conf(variant.nginx));
  const dev = await startFront({ port: DEV_PORT, https: false, allowedHosts: variant.allowedHosts });
  let container = "";
  let browser;
  try {
    container = execFileSync("docker", ["run", "-d", "--rm", "-p", `127.0.0.1:${FRONT_PORT}:8443`,
      "-v", `${scratch}:/rig:ro`, IMAGE, "nginx", "-c", "/rig/nginx.conf", "-g", "daemon off;"], { encoding: "utf8" }).trim();
    await waitPort(FRONT_PORT);
    await sleep(500);
    const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
    browser = await launch("chromium", proxy.port);
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const log = watch(page);
    const mark = await cellMark();
    const lines = await lineMark();

    const response = await page.goto(APP + "/", { waitUntil: "load" }).catch((error) => ({ failed: String(error.message).split("\n")[0].slice(0, 200) }));
    await settle(page, 800);
    record.document = response.failed ? response : { status: response.status(), server: response.headers().server || null };
    record.bodyStart = await page.evaluate(() => document.body && document.body.innerText.slice(0, 100)).catch(() => null);
    record.spaSawFirst = await read(page, () => window.rigLog);
    await read(page, () => window.rig.login("/orders/42?tab=notes#line-3"));
    await page.waitForURL((url) => url.pathname === "/orders/42", { timeout: 8000 }).catch(() => {});
    await settle(page, 1000);
    const at = new URL(page.url());
    record.landed = at.pathname + at.search + at.hash;
    record.cookies = (await cookieShapes(context)).map((cookie) => `${cookie.name} sameSite=${cookie.sameSite}`);
    if (await page.evaluate(() => typeof window.rig === "object").catch(() => false)) {
      record.session = await read(page, () => window.rig.raw("/bff/session"));
      record.get = await read(page, () => window.rig.raw("/api/orders/whoami"));
      record.post = await read(page, () => window.rig.send("/api/echo/anything", "POST").catch((error) => ({ error: String(error.message) })));
      const boot = await read(page, () => window.rig.boot());
      const next = `label ${name} ${Date.now()}`;
      fs.writeFileSync(labelFile, `export const label = ${JSON.stringify(next)};\n`);
      record.hotUpdate = await page.waitForFunction((text) => document.getElementById("label").textContent === text, next, { timeout: 6000 })
        .then(async () => ({ applied: true, samePageInstance: boot === (await read(page, () => window.rig.boot())) }), () => ({ applied: false }));
      record.sockets = log.sockets.map((socket) => ({ ...socket }));
      await read(page, () => window.rig.logout());
      await sleep(2500);
      await settle(page, 800);
      record.logoutLanded = new URL(page.url()).pathname;
      record.cookiesAfter = (await cookieShapes(context)).map((cookie) => cookie.name);
    }
    await sleep(300);
    record.cell = (await cellSince(mark)).map(brief);
    record.requestLines = (await linesSince(lines)).map((line) => `${line.route} ${line.status} rule=${line.rule} app=${line.app_id}`);
    record.console = log.console.filter((line) => line.type !== "debug").map((line) => line.text.slice(0, 200));
    record.failedRequests = log.failed;
  } catch (error) {
    record.failed = String(error.message).split("\n")[0].slice(0, 300);
    if (container) record.containerLog = execFileSync("docker", ["logs", container], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).slice(-600);
  } finally {
    if (browser) await browser.close();
    if (container) execFileSync("docker", ["stop", "-t", "1", container], { encoding: "utf8" });
    await dev.close();
    fs.writeFileSync(labelFile, 'export const label = "label v1";\n');
  }
  console.log(`\n================ ${name}\n${JSON.stringify(record, null, 1)}`);
}
fs.mkdirSync(path.join(here, "results"), { recursive: true });
fs.writeFileSync(path.join(here, "results/shapeb.json"), JSON.stringify(out, null, 1));
process.exit(0);
