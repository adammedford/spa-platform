// Item 4 of #1900: with the replayed policy laid as Content-Security-Policy-Report-Only on what a
// dev server serves, what each engine's console prints, for Vite and for webpack-dev-server.
//   node q4-report-only.mjs [scenario ...]
// The console is recorded in full (query values and loopback ports removed), identical lines counted.
// securitypolicyviolation events are kept apart: an SPA author has no such listener, and they are here
// only to say what the engine itself registered. Two controls stand beside the report-only runs:
// the same dev page with the policy enforced, through the same Playwright channel, so that a silent
// console can be told from a channel that carries nothing; and each bundler's build with the policy
// enforced, which is what the report is meant to foretell.
import { startRelay, routingProxy, launch, newContext, watch, setOn, settle, grouped, violations, probes,
  startVite, startWebpack, build, stopAll, save, phase, APP, APP_HOST, ENGINE_NAMES, PORTS } from "./lib.mjs";
import { startFront } from "./front.mjs";

const allowed = { RIG_ALLOWED: APP_HOST };
const SCENARIOS = {
  "vite-dev-report-only": { server: () => startVite(allowed), port: PORTS.vite, mode: "report-only" },
  "vite-dev-enforced": { server: () => startVite(allowed), port: PORTS.vite, mode: "enforce" },
  "vite-dev-no-policy": { server: () => startVite(allowed), port: PORTS.vite, mode: "off" },
  "webpack-dev-report-only": { server: () => startWebpack("dev-default", allowed), port: PORTS.webpack, mode: "report-only" },
  "webpack-dev-enforced": { server: () => startWebpack("dev-default", allowed), port: PORTS.webpack, mode: "enforce" },
  "webpack-dev-no-policy": { server: () => startWebpack("dev-default", allowed), port: PORTS.webpack, mode: "off" },
  "webpack-dev-source-map-report-only": { server: () => startWebpack("dev-default", { ...allowed, RIG_DEVTOOL: "source-map" }), port: PORTS.webpack, mode: "report-only" },
  "vite-build-enforced": { dir: () => build("vite", "dist-vite"), mode: "enforce" },
  "vite-build-report-only": { dir: () => build("vite", "dist-vite"), mode: "report-only" },
  "webpack-build-enforced": { dir: () => build("webpack", "dist-webpack"), mode: "enforce" },
};
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
const relay = await startRelay();
const proxyPort = await routingProxy();
const out = {};

for (const name of names) {
  const scenario = SCENARIOS[name];
  out[name] = {};
  const server = scenario.server ? await scenario.server() : null;
  const serve = scenario.server ? { kind: "dev", port: scenario.port } : { kind: "dir", root: scenario.dir() };
  const front = await startFront({ cell: relay.cell, serve, mode: scenario.mode, quiet: true });
  for (const engine of ENGINE_NAMES) {
    const record = (out[name][engine] = {});
    const browser = await launch(engine, proxyPort);
    try {
      const context = await newContext(browser);
      const page = await context.newPage();
      const log = watch(page);
      await phase(record, "document", async () => {
        const got = await setOn(await page.goto(APP + "/", { waitUntil: "load" }));
        return { status: got.status, policyHeader: Object.keys(got.set).filter((header) => header.startsWith("content-security")) };
      });
      record.probes = await probes(page);
      await settle(page, 2000);
      record.console = { lines: log.console.length, byType: log.console.reduce((count, line) => ({ ...count, [line.type]: (count[line.type] ?? 0) + 1 }), {}), grouped: grouped(log.console) };
      record.pageErrors = log.errors;
      record.violationEvents = await violations(page);
      record.sockets = log.sockets.map((socket) => ({ ...socket }));
      record.failedRequests = log.failed.slice(0, 10);
    } finally { await browser.close(); }
    console.log(`${name} / ${engine}: ${record.console.lines} console lines ${JSON.stringify(record.console.byType)}, ${Array.isArray(record.violationEvents) ? record.violationEvents.length : "?"} kinds of violation event, probes ${typeof record.probes === "string" ? record.probes : "finished"}`);
  }
  await front.close();
  await stopAll();
}
await relay.down();
save(`q4-report-only${process.argv.slice(2).length ? "-" + names.join("+") : ""}.json`, out);
process.exit(0);
