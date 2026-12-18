// Added by the verifier of #1882: which platform cookies the dev server itself receives on the
// requests it serves (the document and the modules), read at the dev server by a middleware that
// keeps the path and the cookie names only. One page load after sign-in, in each engine named.
import fs from "node:fs";
import path from "node:path";
import { createServer } from "vite";
import { control, reserved, launch, settle, APP, APP_HOST, here } from "./lib.mjs";

const names = process.argv.slice(2).length ? process.argv.slice(2) : ["chromium", "firefox", "webkit"];
const FRONT_PORT = Number(process.env.RIG_FRONT_PORT || 5273);
const info = await control("/info");
const seen = [];
const cookieName = (name) => (name.indexOf(".") < 0 ? name : name.slice(0, name.indexOf(".")) + ".*");

const front = await createServer({
  configFile: false,
  root: path.join(here, "spa"),
  logLevel: "warn",
  clearScreen: false,
  plugins: [{
    name: "rig-cookie-names",
    configureServer(server) {
      // Runs before the dev server's own handlers and before its proxy table.
      server.middlewares.use((request, response, next) => {
        const header = request.headers.cookie;
        seen.push({
          path: (request.url || "").split("?")[0],
          cookies: header ? header.split(";").map((pair) => cookieName(pair.split("=")[0].trim())).sort() : [],
        });
        next();
      });
    },
  }],
  server: {
    host: "127.0.0.1",
    port: FRONT_PORT,
    strictPort: true,
    allowedHosts: [APP_HOST],
    https: { key: fs.readFileSync(process.env.RIG_KEY), cert: fs.readFileSync(process.env.RIG_CERT) },
    proxy: reserved(`https://${info.tls}`),
  },
});
await front.listen();
const proxy = await control(`/proxy?port=${FRONT_PORT}`, "POST");
const RESERVED = /^\/(bff(\/|$)|api\/|signin-oidc|signout-callback-oidc|signout-oidc|healthz$|readyz$)/;
const out = {};

for (const name of names) {
  const browser = await launch(name, proxy.port);
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(APP + "/", { waitUntil: "load" });
    await settle(page, 500);
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/orders/42", { timeout: 30000 }),
      page.evaluate(() => window.rig.login("/orders/42?tab=notes#line-3")),
    ]);
    await settle(page, 800);
    await page.evaluate(() => window.rig.session()); // the csrf cookie is set by now

    // The landing after the provider's redirect, then a reload of the same page: a same-site navigation.
    const landing = seen.splice(0).filter((entry) => !RESERVED.test(entry.path));
    await page.reload({ waitUntil: "load" });
    await settle(page, 800);
    const reload = seen.splice(0).filter((entry) => !RESERVED.test(entry.path));
    const show = (entries) => entries.map((entry) => `${entry.path} cookies=[${entry.cookies.join(",")}]`);
    out[name] = { version: browser.version(), servedByTheDevServerDuringSignIn: show(landing), servedByTheDevServerOnReload: show(reload) };
  } finally {
    await browser.close();
  }
}
console.log(JSON.stringify(out, null, 1));
fs.mkdirSync(path.join(here, "results"), { recursive: true });
fs.writeFileSync(path.join(here, "results/modules.json"), JSON.stringify(out, null, 1));
await front.close();
process.exit(0);
