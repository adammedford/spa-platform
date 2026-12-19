// notrust.mjs [engine...] (#1899, item 1, the control for the engines' side): run in the container
// up.sh starts as `untrusted`, where no store was given either authority and no cell runs. The
// dev server presents the same kind of leaf; each engine, on a fresh profile, asks for the app.
// What is recorded: that the navigation failed, the engine's own error, what its error page
// offers, and that the dev server received no request at all.
import { APP, startFront, newProfile, open, nav, errorPage, cookieShapes, save, engineNames, pointedAt, scrub } from "./lib.mjs";
import fs from "node:fs";

const out = { nameAt: pointedAt(), stores: { systemBundleHasRigAuthority: fs.existsSync("/usr/local/share/ca-certificates/rig-front.crt"), nssDatabase: fs.existsSync(`${process.env.HOME}/.pki/nssdb/cert9.db`), firefoxSeed: fs.existsSync("/rig/ff-seed/cert9.db") }, engines: {} };
const front = await startFront({ label: "notrust" });
for (const engine of engineNames()) {
  const record = (out.engines[engine] = {});
  let opened;
  try {
    opened = await open(engine, newProfile(engine, "notrust"));
    record.version = opened.version;
    const seen = front.seenMark();
    record.navigation = await nav(opened.page, APP + "/");
    record.errorPage = await errorPage(opened.page, engine);
    record.cookies = await cookieShapes(opened.context);
    record.requestsTheDevServerReceived = front.seenSince(seen).length;
  } catch (error) {
    record.failed = scrub(error.message);
  } finally {
    if (opened) await opened.context.close().catch(() => {});
  }
  console.log(`== ${engine}\n${JSON.stringify(record, null, 1)}`);
}
await front.stop();
save("notrust.json", out);
process.exit(0);
