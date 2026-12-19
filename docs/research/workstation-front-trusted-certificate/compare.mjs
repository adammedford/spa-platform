// compare.mjs (#1899, item 7): reads what flow.mjs and control.mjs saved and sets the two arms side
// by side, per engine, for the requests both arms made: the four calls of probe() after each
// sign-in, the callback, the logout and the sign-out callback. For each it says whether the cell's
// load-balancer stand-in received the same thing and answered the same thing, and which request
// header names arrived in one arm only. It runs no engine and reaches nothing.
import fs from "node:fs";
import { RESULTS, save } from "./lib.mjs";

const flow = JSON.parse(fs.readFileSync(`${RESULTS}/flow.json`, "utf8"));
const controlArm = JSON.parse(fs.readFileSync(`${RESULTS}/control.json`, "utf8"));
const FIELDS = ["status", "code", "host", "fetchMetadata", "origin", "csrfHeader", "cookies", "responseHeaderNames", "setCookie", "hsts"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pick = (shapes, request, nth = 0) => (shapes || []).filter((entry) => entry.request === request)[nth] || null;

function pair(what, front, control) {
  if (!front || !control) return { what, compared: false, reason: `${front ? "" : "not in the front arm's record"}${control ? "" : " not in the control arm's record"}`.trim() };
  const differing = FIELDS.filter((field) => !same(front[field], control[field]));
  return {
    what,
    compared: true,
    sameAnswerAndSameRequestAsReceived: differing.length === 0,
    differing: Object.fromEntries(differing.map((field) => [field, { front: front[field], control: control[field] }])),
    requestHeaderNamesOnlyThroughTheFront: front.requestHeaderNames.filter((name) => !control.requestHeaderNames.includes(name)),
    requestHeaderNamesOnlyWithNoFront: control.requestHeaderNames.filter((name) => !front.requestHeaderNames.includes(name)),
    status: front.status,
    code: front.code,
  };
}

const out = { engines: {} };
for (const engine of Object.keys(flow.engines)) {
  const f = flow.engines[engine];
  const c = controlArm.engines[engine];
  if (!c) { out.engines[engine] = { compared: false, reason: "no control record" }; continue; }
  const rows = [];
  for (const [phase, round] of [["calls", "after the first sign-in"], ["callsAgain", "after the second sign-in"]]) {
    const front = f[phase]?.sameCallsAtTheCell;
    const control = c[phase]?.sameCallsAtTheCell;
    rows.push(pair(`${round}: GET /bff/session`, pick(front, "GET /bff/session"), pick(control, "GET /bff/session")));
    rows.push(pair(`${round}: GET /api/orders/whoami (safe)`, pick(front, "GET /api/orders/whoami"), pick(control, "GET /api/orders/whoami")));
    rows.push(pair(`${round}: POST /api/echo/probe with the token (unsafe)`, pick(front, "POST /api/echo/probe", 0), pick(control, "POST /api/echo/probe", 0)));
    rows.push(pair(`${round}: POST /api/echo/probe without the token (unsafe)`, pick(front, "POST /api/echo/probe", 1), pick(control, "POST /api/echo/probe", 1)));
  }
  // The callback. In the front arm both sign-ins are started by the page (BffClient.login). In the
  // control arm the first is started by the driver's own navigation, as a typed address is, and the
  // second is the end of the chain the page's logout form started.
  rows.push(pair("the callback: front arm's first sign-in (started by the page) beside the control arm's first (started by the driver's navigation)", pick(f.signIn?.cellShapes, "GET /signin-oidc"), pick(c.coldAndSignIn?.cellShapes, "GET /signin-oidc")));
  rows.push(pair("the callback: front arm's second sign-in (started by the page) beside the control arm's second (the sign-in that follows logout)", pick(f.signInAgain?.cellShapes, "GET /signin-oidc"), pick(c.logoutAndTheSignInThatFollows?.cellShapes, "GET /signin-oidc")));
  rows.push(pair("logout: POST /bff/logout", pick(f.logout?.cellShapes, "POST /bff/logout"), pick(c.logoutAndTheSignInThatFollows?.cellShapes, "POST /bff/logout")));
  rows.push(pair("logout: GET /signout-callback-oidc", pick(f.logout?.cellShapes, "GET /signout-callback-oidc"), pick(c.logoutAndTheSignInThatFollows?.cellShapes, "GET /signout-callback-oidc")));
  out.engines[engine] = {
    cookiesTheEngineHeldAfterSignIn: { front: f.calls?.cookies, control: c.calls?.cookies, same: same(f.calls?.cookies, c.calls?.cookies) },
    afterLogout: { front: { cookiesLeft: (f.logout?.cookiesAfter || []).map((cookie) => cookie.name), sessionRead: f.logout?.sessionAfter === null ? "no session" : "a session" }, control: { cookiesLeft: (c.logoutAndTheSignInThatFollows?.cookiesAfter || []).map((cookie) => cookie.name), restedSignedOut: c.logoutAndTheSignInThatFollows?.restedSignedOut } },
    certificateTheEngineVerified: { front: f.cold?.certificateTheEngineVerified, control: c.coldAndSignIn?.certificateTheEngineVerified },
    rows,
  };
  console.log(`== ${engine}`);
  for (const row of rows) {
    console.log(`  ${row.what}: ${!row.compared ? "NOT COMPARED " + row.reason : (row.sameAnswerAndSameRequestAsReceived ? "same" : "DIFFERS " + JSON.stringify(row.differing))}${row.compared ? `; only through the front: [${row.requestHeaderNamesOnlyThroughTheFront}]; only with no front: [${row.requestHeaderNamesOnlyWithNoFront}]` : ""}`);
  }
}
save("compare.json", out);
