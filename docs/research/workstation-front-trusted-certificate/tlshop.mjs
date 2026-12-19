// tlshop.mjs (#1899, item 1, the hop from the front to the cell): the dev server is started with
// one setting of that hop changed at a time, and one request is sent through it by a Node client
// that verifies the front's certificate. For each row: what the client was answered, what the
// front's log named, and what the cell's load-balancer stand-in was offered (the TLS server name of
// each connection, whether or not the front went on to accept the certificate) and received (Host).
//
// A second request per row is shaped like the sign-in callback and carries made-up parameter
// values, to see whether the dev server's default logging writes a query it could not send on.
//
// No engine runs here. The engines' side of item 1 is flow.mjs (trusted) and notrust.mjs (not).
import crypto from "node:crypto";
import { startFront, frontRequest, cellMark, cellSince, sniMark, sniSince, save, sleep, scrub, WS_CERTS, control } from "./lib.mjs";

const estate = `${WS_CERTS}/ca-estate.crt`;
const rows = {
  "as the rig runs it: target by a name the cell's certificate does not carry, Host kept, ca = the estate authority": {},
  "target by address (https://127.0.0.2:8443), Host kept, ca = the estate authority": { target: "https://127.0.0.2:8443" },
  "no ca given: Node's bundled roots": { ca: null },
  "ca = the front's own authority, which did not issue the cell's certificate": { ca: `${WS_CERTS}/ca-front.crt` },
  "no ca in the configuration, the estate authority named in NODE_EXTRA_CA_CERTS": { ca: null, extraCa: estate },
  "changeOrigin: the dev-server proxy rewrites Host to the target's, ca = the estate authority": { changeOrigin: true },
};

const out = { cell: await control("/info"), rows: {} };
let index = 0;
for (const [name, settings] of Object.entries(rows)) {
  const record = (out.rows[name] = {});
  let front;
  try {
    front = await startFront({ label: `tlshop-${index++}`, ...settings });
    record.settings = front.settings;
    const exchanges = await cellMark();
    const names = await sniMark();
    record.answer = await frontRequest("/bff/session");
    await sleep(300);
    const arrived = await cellSince(exchanges);
    record.cell = {
      serverNamesOffered: await sniSince(names),
      requestsReceived: arrived.length,
      hostReceived: arrived.map((exchange) => exchange.sent.host),
      answered: arrived.map((exchange) => `${exchange.status}${exchange.code ? " " + exchange.code : ""}`),
    };
    // A second request, shaped like the sign-in callback, with made-up values for its two
    // parameters: does the dev server's log, at its default level, hold the query of a request it
    // could not send on? The made-up value is looked for and never printed.
    const made = "rigmadeup" + crypto.randomBytes(8).toString("hex");
    const before = await cellMark();
    const callback = await frontRequest(`/signin-oidc?code=${made}&state=${made}`, { headers: { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Accept: "text/html" } });
    await sleep(300);
    record.callbackShapedRequest = {
      answer: callback.error ? callback : `${callback.status}${callback.code ? " " + callback.code : ""} ${callback.contentType || ""}`.trim(),
      reachedTheCell: (await cellSince(before)).length > 0,
      theDevServersLogHoldsItsQueryValues: front.logText().includes(made),
    };
    // The dev server's own words for a refused hop, from its log: the two lines it writes.
    const lines = front.logText().replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    const at = lines.findIndex((line) => /http proxy error/.test(line));
    record.frontLog = at < 0 ? [] : [lines[at].replace(/^\S+ [AP]M /, ""), lines[at + 1] || ""].map(scrub);
  } catch (error) {
    record.failed = scrub(error.message);
  } finally {
    if (front) await front.stop();
  }
  console.log(`--- ${name}\n${JSON.stringify(record, null, 1)}`);
}
save("tlshop.json", out);
