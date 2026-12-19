// The front (#1899): a bundler's dev server answering as the app's host, as an SPA author would
// write it in a configuration file. It ends TLS for app1.spa-poc.test on the registry host's own
// port with a leaf the engines trust, serves the document, the modules and the hot-reload socket
// itself, and sends the paths contracts/http-contract.md reserves outright on to the cell.
//
// The hop to the cell, as four separate settings:
//   the address it connects to      RIG_CELL_TARGET   (default https://cell.rig.internal:8443, the
//                                                     container's name for 127.0.0.2; the cell's
//                                                     certificate does not name it)
//   the TLS server name it sends    not set here: with changeOrigin off, Node's agent takes it
//                                   from the Host header the dev-server proxy keeps
//   what it verifies against        RIG_CELL_CA       (a PEM file given as the target's `ca`, which
//                                                     replaces Node's bundled roots for this hop);
//                                   `secure` stays true unless RIG_SECURE=0, which no saved run sets
//   the Host it sends               the browser's, kept: changeOrigin is false unless
//                                   RIG_CHANGE_ORIGIN=1
//
// The one plugin is the rig's: it appends, for every request the dev server receives, the path
// without its query and the names of the cookies on it, to RIG_SEEN. It writes no value.
import fs from "node:fs";
import { defineConfig } from "vite";

const env = process.env;
const target = new URL(env.RIG_CELL_TARGET || "https://cell.rig.internal:8443");
const to = { protocol: target.protocol, host: target.hostname, port: Number(target.port) };
if (env.RIG_CELL_CA) to.ca = fs.readFileSync(env.RIG_CELL_CA);
const entry = { target: to, changeOrigin: env.RIG_CHANGE_ORIGIN === "1", secure: env.RIG_SECURE !== "0" };

const cookieName = (name) => (name.indexOf(".") < 0 ? name : name.slice(0, name.indexOf(".")) + ".*");

export default defineConfig({
  root: "/rig/spa",
  clearScreen: false,
  plugins: [{
    name: "rig-seen",
    configureServer(server) {
      // Runs before the dev server's own handlers and before its proxy table.
      server.middlewares.use((request, response, next) => {
        if (env.RIG_SEEN) {
          const header = request.headers.cookie;
          fs.appendFileSync(env.RIG_SEEN, JSON.stringify({
            method: request.method,
            path: (request.url || "").split("?")[0],
            cookies: header ? header.split(";").map((pair) => cookieName(pair.split("=")[0].trim())).sort() : [],
          }) + "\n");
        }
        next();
      });
    },
  }],
  server: {
    host: "127.0.0.1",
    port: 8443,
    strictPort: true,
    allowedHosts: ["app1.spa-poc.test"],
    https: { key: fs.readFileSync(env.RIG_FRONT_KEY), cert: fs.readFileSync(env.RIG_FRONT_CERT) },
    // contracts/http-contract.md's reserved paths, each key ending at a segment boundary.
    proxy: {
      "^/bff(/|$|\\?)": entry,
      "^/api/": entry,
      "^/fragments/[^/]+/api/": entry,
      "^/signin-oidc(/|$|\\?)": entry,
      "^/signout-callback-oidc(/|$|\\?)": entry,
      "^/signout-oidc(/|$|\\?)": entry,
      "^/healthz$": entry,
      "^/readyz$": entry,
    },
  },
});
