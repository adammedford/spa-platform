// Item 3 of #1900: what the front does, and what the SPA author sees, when the cell is unreachable at
// start or later, and when the entry's policy changes while the front holds an older copy.
//   node q3-unreachable-and-stale.mjs
// The reach to the cell is a loopback relay this script can take down and bring back. The entry's
// policy is changed at the cell through the rig's control listener (one source added to img-src),
// and removed again at the end. The front's choices are run as variants, not picked: with no copy it
// refuses (503) or serves bare; with a copy it holds it, asks again per document, or follows the set
// on every cell answer that passes through.
import { control, startRelay, routingProxy, launch, newContext, watch, setOn, settle, sleep, grouped, probes, violations, rawRequest, parseRaw, head,
  startVite, build, stopAll, save, phase, APP, APP_HOST, ENGINE_NAMES, PORTS, scrubPorts } from "./lib.mjs";
import { startFront } from "./front.mjs";

const relay = await startRelay();
const proxyPort = await routingProxy();
const vite = await startVite({ RIG_ALLOWED: APP_HOST });
const dist = build("vite", "dist-vite");
const out = { unreachableAtStart: {}, unreachableLater: {}, policyChanged: {} };
const dev = { kind: "dev", port: PORTS.vite };
// What the front printed, a line repeated in a row shown once with its count.
const lines = (front, from = 0) => {
  const out = [];
  for (const line of front.events.slice(from).map((event) => scrubPorts(event.line))) {
    const last = out[out.length - 1];
    if (last && last.line === line) last.times += 1; else out.push({ line, times: 1 });
  }
  return out.map((entry) => (entry.times > 1 ? `${entry.line} (x${entry.times})` : entry.line));
};
const policyOf = (got) => got?.set?.["content-security-policy"] ?? got?.set?.["content-security-policy-report-only"] ?? null;
const imgSrc = (policy) => (policy ? /img-src ([^;]*)/.exec(policy)?.[1] ?? null : null);

async function withPage(engine, run) {
  const browser = await launch(engine, proxyPort);
  try {
    const context = await newContext(browser);
    const page = await context.newPage();
    const log = watch(page);
    return await run(page, log);
  } finally { await browser.close(); }
}
const shown = (page) => page.evaluate(() => ({ title: document.title, text: document.body.innerText.trim().replace(/\s+/g, " ").slice(0, 160), state: document.getElementById("state")?.textContent ?? null }));

// A. The cell unreachable when the front starts.
for (const onMissing of ["refuse", "bare"]) {
  out.unreachableAtStart[onMissing] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.unreachableAtStart[onMissing][engine] = {});
    await relay.down();
    const front = await startFront({ cell: relay.cell, serve: dev, mode: "report-only", onMissing, quiet: true });
    await withPage(engine, async (page, log) => {
      await phase(record, "whileUnreachable", async () => {
        const got = await setOn(await page.goto(APP + "/", { waitUntil: "load" }));
        await settle(page, 1200);
        return { documentStatus: got.status, laid: Object.keys(got.set), page: await shown(page), spaSawFirst: await page.evaluate(() => window.rigLog ?? null), console: grouped(log.console) };
      });
      await relay.up();
      await phase(record, "afterTheCellIsBack_reload", async () => {
        const from = log.console.length;
        const got = await setOn(await page.reload({ waitUntil: "load" }));
        await settle(page, 1200);
        // Whether the engine applied the policy to this document, told by whether it raised any report.
        return { documentStatus: got.status, laid: Object.keys(got.set), page: await shown(page), spaSawFirst: await page.evaluate(() => window.rigLog ?? null), consoleLines: log.console.length - from, reportsRaisedOnThisDocument: ((await violations(page)) ?? []).length > 0 };
      });
    });
    record.frontPrinted = lines(front);
    await front.close();
    console.log(`unreachable at start, ${onMissing} / ${engine}: ${record.whileUnreachable?.documentStatus} laid=${record.whileUnreachable?.laid?.length}; after: ${record.afterTheCellIsBack_reload?.documentStatus} laid=${record.afterTheCellIsBack_reload?.laid?.length}`);
  }
}

// B. The cell unreachable after the front holds a copy.
for (const refresh of ["hold", "document"]) {
  out.unreachableLater[refresh] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.unreachableLater[refresh][engine] = {});
    await relay.up();
    const front = await startFront({ cell: relay.cell, serve: dev, mode: "report-only", refresh, quiet: true });
    await withPage(engine, async (page, log) => {
      await page.goto(APP + "/", { waitUntil: "load" });
      await settle(page, 800);
      await relay.down();
      await phase(record, "reloadWhileUnreachable", async () => {
        const from = log.console.length;
        const got = await setOn(await page.reload({ waitUntil: "load" }));
        await settle(page, 1200);
        return {
          documentStatus: got.status, laid: Object.keys(got.set), page: await shown(page), spaSawFirst: await page.evaluate(() => window.rigLog ?? null),
          aCallThroughTheReferenceClient: await page.evaluate(() => window.rig.get("/api/orders/whoami").catch((error) => ({ threw: String(error.message).slice(0, 80) }))),
          console: grouped(log.console.slice(from)).filter((line) => !/Content Security Policy|Content-Security-Policy|font/.test(line.text)),
        };
      });
      await relay.up();
      await phase(record, "afterTheCellIsBack_noReload", async () => ({ sessionRead: await page.evaluate(() => window.rig.session()) }));
    });
    record.frontPrinted = lines(front);
    await front.close();
    console.log(`unreachable later, refresh=${refresh} / ${engine}: document ${record.reloadWhileUnreachable?.documentStatus} laid=${record.reloadWhileUnreachable?.laid?.length} call=${JSON.stringify(record.reloadWhileUnreachable?.aCallThroughTheReferenceClient)}`);
  }
}

// C. The entry's policy changes while the front holds an older copy. Enforced over the build, whose
// small image is inlined as data: and refused under the baseline; the change admits data: in img-src.
for (const refresh of ["hold", "passive", "document"]) {
  out.policyChanged[refresh] = {};
  for (const engine of ENGINE_NAMES) {
    const record = (out.policyChanged[refresh][engine] = {});
    await control("/csp?app=app1", "POST");
    const front = await startFront({ cell: relay.cell, serve: { kind: "dir", root: dist }, mode: "enforce", refresh, quiet: true });
    await withPage(engine, async (page) => {
      const load = async (how) => {
        const got = await setOn(how === "goto" ? await page.goto(APP + "/", { waitUntil: "load" }) : await page.reload({ waitUntil: "load" }));
        const results = await probes(page, 8000);
        await settle(page, 700);
        return { imgSrcOnTheDocument: imgSrc(policyOf(got)), theDataImage: typeof results === "string" ? results : results.smallImage };
      };
      await phase(record, "before", () => load("goto"));
      const changed = await control("/csp?app=app1&directive=img-src&source=data:", "POST");
      const atCell = parseRaw(await rawRequest({ port: relay.port, head: head("HEAD", "/") }));
      record.change = { outcome: changed.outcome, entryCsp: changed.csp, imgSrcTheCellNowSends: imgSrc(atCell.values?.["content-security-policy"]) };
      const from = front.events.length;
      await phase(record, "firstReloadAfterTheChange", () => load("reload"));
      await phase(record, "secondReloadAfterTheChange", () => load("reload"));
      record.frontPrintedAfterTheChange = lines(front, from);
    });
    await front.close();
    await control("/csp?app=app1", "POST");
    console.log(`policy changed, refresh=${refresh} / ${engine}: before ${JSON.stringify(record.before)}; cell now ${record.change?.imgSrcTheCellNowSends}; reload 1 ${JSON.stringify(record.firstReloadAfterTheChange)}; reload 2 ${JSON.stringify(record.secondReloadAfterTheChange)}`);
  }
}

out.entryAfterTheRun = (await control("/entry?app=app1")).csp ?? "no csp member";
out.vite = vite.output.split("\n").filter((line) => line.trim()).slice(0, 3);
await stopAll();
await relay.down();
save("q3-unreachable-and-stale.json", out);
process.exit(0);
