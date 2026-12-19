# A workstation front that replays the cell's response headers: the composed run

- **Ticket:** #1900, "A workstation front that replays the cell's response headers: where the
  policy comes from before the first document, report-only on a dev server and enforced over a
  build", a research ticket on the wayfinder map #1881, the map of the workstation loops. It
  blocks #1892 (its Q1, Q2, Q3 and Q5 wait on this run) and #1890.
- **Date:** 2026-12-18, the day every run below was made. The text was finished on 2026-12-19.
- **Branch:** `research/workstation-front-header-replay`, cut from origin/main at `ff37cff6`,
  never merged. Every `file:line` below is at that commit.
- **Method:** executed, by hand, on one macOS workstation (macOS 27.0, arm64; .NET SDK 10.0.401;
  node 22.22.0 and npm 10.9.4 in the scratch directory the rig ran from), against the hermetic cell
  and `fixtures/TestIdp` only. The cell is `GatewayHarness` behind the suite's `TlsLoadBalancer`,
  kept up by a patch applied in a throwaway worktree (`replay-cell.patch`; section "The rig"). The
  browsers are Playwright 1.63.0's own builds, already installed: Chromium 153.0.8010.12, Firefox
  155.0 and WebKit 26.6, all headless, each reaching `https://app1.spa-poc.test:8443` through the
  suite's `RoutingProxy` (`tests/e2e/Stack/FragmentsBrowsers.cs:345`) with certificate errors
  ignored. Every listener is a real one: nothing was intercepted in a page (no `page.route`, no
  `bypassCSP`), for the reason `tests/e2e/Stack/TlsLoadBalancer.cs:20-24` records. The one thing
  added to a page is a listener for `securitypolicyviolation` events, kept apart from the console
  in every result, because an SPA author has no such listener. The bundlers are Vite 8.4.4
  (Rolldown 1.5.1) and webpack 5.114.1 with webpack-dev-server 6.4.1, installed from the npm
  registry into a scratch directory. Requests whose `Host` mattered were made over a raw socket or
  by a browser, never with `curl`. The rig is in `docs/research/workstation-front-header-replay/`
  with its saved results; its README says how to run each script. **Limits:** one workstation;
  Playwright's builds are not the Chrome, Firefox or Safari a person installs, and they ran
  headless; the identity provider is the test one, which shows no page; the saved results are one
  run of each script, the last, and the earlier runs made while the rig was built were not saved
  (section 9). **Not done, and why:** no AWS call, no credential step and no read of a deployed
  cell (the `aws-mcp` connector failed to connect, and the run's limits rule them out); nothing
  against PingFederate; no edit of the keychain, a trust store or the hosts file, so no person's
  browser was used and neither TLS connection was verified (that is the joined run's, #1899); no
  container was started, though Docker is present; no `spactl` command ran. Every result records
  header names, cookie names, statuses, codes and console text, and the values of the six response
  headers the replay copies. No cookie, token, authorization code, state or nonce value is in the
  finding, the rig or a saved result: each script refuses to save a result in which a value it met
  appears, and says only found or not found.
- **A run made this way is a run by hand.** It is grounds for no gate, no test id and no review
  record. Section 8 names the observations a test would have to hold. The finding decides nothing.

## Answer in brief

1. **How the front obtains the policy before the first document: one request of its own, with
   nothing forged.** A `HEAD /` (or a `GET` on any path that is not reserved) carrying the app's
   `Host`, no cookie and no `Sec-Fetch-*` header was answered `401` by the cell with all six
   headers of the set, no `Set-Cookie`, and a request line with `route=asset` and no rule id. The
   request gate reads no `Sec-Fetch-Site` on that row (`contracts/request-gate.md:31`); the
   refusal is the shell gate's. With that request made at start, or at the first document
   request, the first document carried the whole set in all three engines. The ticket's own
   candidate, a request on `/bff/session` with no `Sec-Fetch-Site`, also carries the set, as a
   `403` under `gate.fetch-site`. Three other ways were run: sending the browser's own navigation
   on first (it works, and with no session it has the cell start a sign-in on every document,
   whose two login-state cookies the front must drop); taking the set from the first cell answer
   that passes through (the first document then carries none of the set); and none. `/healthz`,
   `/readyz` and a host no entry names answer with no set at all (section 1).
2. **Which headers: six, by name, and every value laid was the value the cell sent.**
   `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`,
   `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` and `Strict-Transport-Security`,
   compared as strings at the cell, at the front's browser side and as each engine reported them.
   The policy was laid under the name `Content-Security-Policy-Report-Only` on dev-served
   responses and under its own name over a build. The set was the same string on all twelve kinds
   of answer read by raw socket and on all ten kinds a signed-in browser drew from the cell. The
   answers the set can be read from also carry headers the rig did not copy: `Content-Type`,
   `Cache-Control`, `Pragma`, `Expires`, `Allow`, `Server`, `Date`, and on the ask-first variant
   `Location` and two `Set-Cookie` headers. Of headers the front must not replay on its own
   responses, the run shows one and leaves one open: the policy under its enforcing name on a
   dev-served response stops webpack's dev page and strips Vite's of its CSS, and
   `Strict-Transport-Security` was laid but its effect was not observed, because every browser
   context ignored certificate errors (section 2).
3. **An unreachable cell and a changed policy each have a visible and an invisible form, by the
   front's choice.** With no copy and the cell unreachable, a front that refuses shows a `503`
   page of its own until the cell is back, then serves on the next reload with no restart; a
   front that serves anyway shows the app with no policy and nothing in the browser says so. With
   a copy held, the document keeps its set while every gateway path answers the front's own
   `502`. When the entry's policy changed under a held copy, the document kept the old policy on
   every reload and refused an image the cell's policy by then admitted; a front that asks again
   on each document was current at the first reload, and one that follows the set on passing
   cell answers at the second (section 3).
4. **Report-only prints something an SPA author can read in Chromium and Firefox, less in
   WebKit, and what it reports is the dev server's page, not the build.** Chromium printed one
   line per violation at `info` level and Firefox one at error level, with the source file and
   line where a script caused it; WebKit printed `[Report Only]` lines with no usable position,
   none for `eval` or WebAssembly, and several lines per load saying the policy "will have no
   effect" because it names no reporting endpoint. Under Vite's dev server the report missed four
   things the enforced build refuses (two `data:` images, a `data:` font and the bundler's inline
   worker as a `blob:`, forms only the build makes) and reported three the build does not have
   (Vite's injected stylesheets). Under webpack-dev-server it reported everything the build
   refuses, among 47 `eval` reports of which 46 are the bundler's own. The same policy laid
   report-only over the build reported exactly what enforcement refuses, in Chromium and Firefox
   (section 4).
5. **Hot reload was unaffected by the replay in report-only mode, and does not exist in the build
   mode.** Over Vite's dev server a module edit and a stylesheet edit reached a signed-in page in
   place in all three engines, with a typed input and the session kept and no request reaching the
   cell because of an edit. webpack-dev-server did the same once its socket was put on the page's
   origin. Over a watched build the bundler rebuilt in well under a second, the open page did not
   change, and a reload showed the new module as a new page instance with the typed input lost and
   the session kept (section 5).
6. **The enforced build mode ran in its own shape, in all three engines, for both bundlers.**
   From a built document served by the front under the replayed set: a deep link was answered by
   the front's document fallback with the cell seeing no document request; sign-in landed on the
   path, query and fragment asked for; a `GET` and a tokened `POST` were `200`, an untokened
   `POST` `403 csrf_failed`, an unknown API `404 unknown_api`; logout ended on `/` with no cookie.
   A relative base (Vite's `./`, webpack's `auto`) ran at `/` and failed at a deep link. With a
   policy the front computed without the provider's origin, logout stopped half-way in Chromium
   and WebKit: the cell ended the session and the browser refused the redirect to the provider
   (section 6).
7. **Replay was workable in this run, and the run found nothing that would abandon it.** What the
   other sources would lack, as observed: a computed merge lacks the provider origin, which is
   what broke logout in two engines; a pasted header is a held copy that nothing refreshes, which
   is section 3's stale case; none leaves the enforced build mode with nothing to enforce. Two
   limits of replay were seen: an app with no registry entry has nothing to read, and the front
   becomes a client of the cell in its own right, which the must-never list does not yet speak
   of (section 7).
8. **Also found.** webpack-dev-server answers a deep link `404` at its defaults, so a sign-in
   that returns to a deep URL lands on "Cannot GET"; the three servers answer a missing file
   three different ways, none of them the asset endpoint's; and Chromium and WebKit print no
   console line for an enforced `eval` or WebAssembly refusal when the script catches the
   exception (sections 4 and 7).

## The rig, and every change it took

```
engine --CONNECT app1.spa-poc.test:8443--> routing proxy --> the front (node, https, 127.0.0.1:8443)
                                                               |  not reserved: served here, the set laid on it
                                                               |     from a dev server (Vite 5173, webpack-dev-server 5174)
                                                               |     or from a build output directory
                                                               |  reserved paths: sent on untouched, Host kept
                                                               v
                                             relay (127.0.0.1:5190) --> TLS stand-in for the load balancer --> gateway
engine --http--> test identity provider (loopback, direct)
```

**The front** (`front.mjs`) is one node process. It ends TLS as the app's host with a key and a
self-signed certificate made for the run. A request whose path is on the contract's reserved list
(`contracts/http-contract.md:25-27`), matched at segment boundaries as the path-split finding
found necessary, goes to the cell with every end-to-end header as the browser sent it, and the
answer comes back with every end-to-end header as the cell sent it. Everything else the front
serves itself, and on those responses it lays the copy of the set it holds. It never sets a
`Sec-Fetch-*` header, rewrites `Host` or `Origin` toward the cell, holds or adds a cookie, adds a
forwarded header or adds an `Access-Control-*` header. It is a rig, not a proposal for the
reference's form: #1890 decides that. A replay written inside each dev server's own
configuration (a Vite plugin, a webpack-dev-server middleware) is another form and was not run.

**The relay** stands for the reach from the workstation to the cell's load balancer, which
`tools/scripts/tunnel.sh` gives as a TCP port forward on a workstation with a deployed cell (its
header comment, read; not run). The scripts close it to make the cell unreachable. What it
produces is a refused connection; a connection that hangs was not run.

**The fixture** (`fx/`) is the bundler rig's page with its probes (an `eval`, a WebAssembly
instantiation, a `blob:` worker, a script-written `<style>` and `style` attribute, an image and a
font under each bundler's inline limit) joined to the path-split rig's page functions over the
reference client, `client/bff-client.js`, loaded with `<script src>`. It never signs in by itself.

**The changes, all of them.**

| What | What the rig did | Changed in the tree |
| --- | --- | --- |
| A cell that stays up outside a test | `replay-cell.patch`: a `replay-cell` branch in `tests/e2e/Program.cs` and a new `tests/e2e/ReplayCell.cs`, which is the path-split rig's `FrontCell.cs` with two additions: each recorded exchange carries the values of the response-header set, and `POST /csp` on the control listener adds one source to one directive of an entry's `csp` through `GatewayHarness.UpdateRegistryAsync`, or removes the member | In a throwaway worktree only. `git apply --check` passed on a clean tree of `ff37cff6`; `dotnet build tests/e2e` after it had 0 warnings and 0 errors |
| Ports | The front 8443, Vite 5173, webpack-dev-server 5174, the relay 5190, the control listener 5199, all loopback. The cell's own listeners and the routing proxy kept system-picked ports | No |
| The app authority, the cell's certificate, the fixtures, the harness | Unchanged | No |
| Trust | Browser to front: each context ignored certificate errors. Front to cell: verification off, the app's name sent as the TLS server name | No store edited |
| The dev servers' settings | `allowedHosts` names the app's host on both. webpack-dev-server also has `port: 5174` and `host: '127.0.0.1'`; the second changes the address its stock hot-reload client opens (section 5). The rig's README lists these under "What 'stock' means here" | Not in the tree |
| Firefox | Started with `CFFIXED_USER_HOME` naming a scratch directory, the launch the path-split finding found Playwright's Firefox to need on this workstation. `docs/dependencies.md:30` records the default launch's failure for the suite (#1411) | n/a |

## 1. How the front obtains the policy before it serves the first document

**Read first.** The headers stage is stage 5 and runs after host resolution (stage 4) and before
the request gate (stage 6) and the shell gate (stage 8) (`contracts/pipeline.md:33-38`). It
registers the set with `Response.OnStarting`, so a refusal written by a later stage gets the same
set (`src/Platform.Security/SecurityHeaders.cs:23-46`). The gate's last row, "Everything else",
takes `GET` and `HEAD` with any `Sec-Fetch-Site` and asks for a session
(`contracts/request-gate.md:31`); only `/api`, `/fragments/{seg}/api` and `/bff` treat a missing
`Sec-Fetch-Site` as a rejection (`contracts/request-gate.md:33`). Whether an unauthenticated
request is challenged with a redirect or answered `401` turns on `Sec-Fetch-Mode: navigate` with
`Sec-Fetch-Dest: document` (`src/Platform.Identity/AuthenticationEvents.cs:148-149`). So by
reading, a request with the app's `Host` and no Fetch Metadata at all, on a path that is not
reserved, passes the gate, is answered `401` by the shell gate, and carries the set.

**Executed: candidate requests of the front's own** (`q1-source.mjs`, part A), each over a raw
TLS socket to the cell with `Host: app1.spa-poc.test:8443`, the app's name as the server name,
`Connection: close`, and nothing else unless the row says so.

| Request | Answer | The set | `Set-Cookie` | Request line |
| --- | --- | --- | --- | --- |
| `HEAD /` | `401`, no body | 6 of 6 | none | `route=asset`, no rule id |
| `GET /` | `401 unauthenticated` | 6 of 6 | none | `route=asset`, no rule id |
| `GET /` with `Accept: text/html` | `401 unauthenticated` | 6 of 6 | none | `route=asset`, no rule id |
| `GET /favicon.ico` | `401 unauthenticated` | 6 of 6 | none | `route=asset`, no rule id |
| `GET /orders/42` | `401 unauthenticated` | 6 of 6 | none | `route=asset`, no rule id |
| `OPTIONS /` | `405 method_not_allowed` | 6 of 6 | none | `route=asset`, `gate.method` |
| `GET /bff/session` (the ticket's refusal) | `403 origin_rejected` | 6 of 6 | none | `route=bff`, `gate.fetch-site` |
| `GET /bff/login` | `403 origin_rejected` | 6 of 6 | none | `route=bff`, `gate.fetch-site` |
| `GET /api/orders/whoami` | `403 origin_rejected` | 6 of 6 | none | `route=api`, `gate.fetch-site` |
| `GET /signout-oidc` | `404 not_found` | 6 of 6 | none | `route=callback`, `path.reserved` |
| `GET /healthz` | `200` | 0 of 6 | none | `route=health` |
| `GET /readyz` | `200` | 0 of 6 | none | `route=health` |
| `HEAD /` with `Host: nobody.spa-poc.test:8443` | `404` | 0 of 6 | none | `host.unknown`, no `app_id` |
| For contrast, forged: `GET /bff/session` with `Sec-Fetch-Site: same-origin` written by the sender | `401 unauthenticated` | 6 of 6 | none | `route=bff`, no rule id |
| For contrast, forged: `GET /` with `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` written by the sender | `302` to the provider | 6 of 6 | `__Host-spa-nonce.*`, `__Host-spa-corr.*` | `route=asset`, no rule id |

Read off the table:

- **`HEAD /` forges nothing and is answered with the whole set.** It names the app in `Host`,
  which is what makes the cell answer for the entry, and sends no header a browser would add. The
  twelve answers that carried all six carried one identical set of values.
- **It leaves a request line with no rule id.** A rejection is counted under its rule id
  (`contracts/request-gate.md:10-11`), and this line has none, where the `/bff/session` request
  leaves `gate.fetch-site` each time. That the anonymous `401` adds nothing to
  `security.rejections` is read from that sentence; the metric itself was not read.
- **The health paths and an unknown host carry no set**, as the stage order says: both are
  answered before stage 5. A team whose app has no entry yet has nothing to read by any request.
- **The forged rows are what the must-never list rules out**, run once each for the difference:
  the first is answered as a browser's fetch would be, and the second has the cell begin a
  sign-in and set two login-state cookies for a caller that is not a browser.

**Executed: what the first document gets, per source** (`q1-source.mjs`, part B). The front over
Vite's dev server, policy laid report-only, a fresh browser context each time, the first load of
`/` and then a reload. The front's own request is part A's `HEAD /` with `Accept: */*` added.
Identical in Chromium, Firefox and WebKit.

| Source | First document | Second document | What the cell saw before the first document | Left behind |
| --- | --- | --- | --- | --- |
| The front's own `HEAD /`, at start | `200`, all six laid | all six | `HEAD /` -> `401`, once, before the front listened | nothing |
| The front's own `HEAD /`, at the first document request | `200`, all six laid | all six | `HEAD /` -> `401`, once | nothing |
| Ask first: the browser's own navigation request sent on, its answer's headers taken, its body dropped | `200`, all six laid | all six | `GET /` -> `302` to the provider, with the browser's `Sec-Fetch-Site: none`, `navigate`, `document`, on every document while there is no session | the cell set `__Host-spa-nonce.*` and `__Host-spa-corr.*` on each such answer; the front dropped them, and the `Location` |
| Passive: taken from the first cell answer that passes through | `200`, **none of the set** | all six | nothing | nothing |
| None | `200`, none of the set | none | nothing | nothing |

- **Ask first with a session.** After sign-in the same variant sent the document request, cookies
  and all, to the cell, which answered `200` with the document it serves for that path; the
  front took the headers, dropped the body and served the dev server's document.
- **Firefox's reload was a `304`.** In every variant Firefox revalidated the dev server's document
  on the reload and showed `304`, with whatever the front laid on it; Chromium and WebKit showed
  `200`.
- **Ask first is per document by construction**, so it cannot hold a stale copy; it costs one
  request to the cell per document, a sign-in begun and abandoned per document while signed out,
  and a release document read and thrown away per document while signed in.
- **Passive forges nothing and asks nothing**, and the first document of a session is the one
  document it cannot cover: the SPA's first `GET /bff/session` is what supplies the set.
- **In every variant the SPA's own first sight of the gateway was unchanged**: `GET /bff/session`
  answered `401 unauthenticated`, as the path-split finding saw.

## 2. Which headers it replays

**The set, value beside value** (`q2-headers.mjs`). "At the cell" is the stand-in's record of
what the gateway sent on the answer to the front's own `HEAD /`. "Laid" is what a raw socket on
the front's browser side received on a response the front served itself. `<port>` is the test
provider's loopback port, picked at each start of the cell.

| Header | Value at the cell | Laid over a dev server (Vite, webpack-dev-server) | Laid over a build directory | Equal |
| --- | --- | --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self' http://127.0.0.1:<port>` | the same string, under the name `Content-Security-Policy-Report-Only` | the same string, under its own name | yes |
| `X-Content-Type-Options` | `nosniff` | `nosniff` | `nosniff` | yes |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | the same | the same | yes |
| `Cross-Origin-Opener-Policy` | `same-origin` | the same | the same | yes |
| `Cross-Origin-Resource-Policy` | `same-origin` | the same | the same | yes |
| `Strict-Transport-Security` | `max-age=31536000` | the same | the same | yes |

- **On which responses.** Every response the front served itself carried all six: the document,
  modules and scripts, a stylesheet, the document fallback, an asset, Vite's `200` for a missing
  file, and the front's or webpack-dev-server's own `404`. The front pipes an upgrade to the dev
  server and lays nothing on it, by construction: a raw upgrade with a wrong token drew Vite's own
  `400` with none of the six, and the `101` each engine's socket got was not read for headers.
- **As the engines reported it.** In Chromium, Firefox and WebKit the document and the first
  three scripts or stylesheets of each load carried the six with the cell's values, over Vite's
  dev server and over the build.
- **The cell's own answers pass untouched.** A `GET /bff/session` answered `401` through the
  front carried `Content-Security-Policy` under its own name, enforced, with the cell's values,
  in both modes and all three engines: report-only applies to what the front serves and to
  nothing the cell answers.
- **The set is one string per app on every kind of answer.** A signed-in Chromium drew ten kinds
  of answer from the cell through the front: `/bff/session` at `401` and `200`, `/bff/login`
  `302`, `/signin-oidc` `302`, `/api` at `200`, `403 csrf_failed` and `404 unknown_api`,
  `/bff/logout` `302` and `/signout-callback-oidc` `302`. Each carried the six with the values of
  the `HEAD /` answer. That matches the reading: one policy per entry, cached by the entry
  (`SecurityHeaders.cs:21`, `:89`).

**What else the source answers carry, which the rig did not copy.** The replay is an allowlist of
six names. Beside them the answers held:

| Header | On which answer | Value seen |
| --- | --- | --- |
| `Content-Type` | every refusal | `application/problem+json` |
| `Cache-Control` | `/bff/session` and the sign-in and logout redirects; not on `HEAD /`, not on an `/api` answer | `no-store`, or `no-store, no-cache` |
| `Pragma`, `Expires` | the `/bff/login`, `/signin-oidc` and `/bff/logout` redirects (`Pragma` also on the signed-in `/bff/session`) | present |
| `Allow` | `OPTIONS /` | present |
| `Date`, and at the raw socket `Server`, `Connection`, `Transfer-Encoding` or `Content-Length` | every answer | present |
| `Location` | the ask-first answer with no session, and every redirect | the provider's authorize endpoint, on the ask-first answer |
| `Set-Cookie` | the ask-first answer with no session | `__Host-spa-nonce.*`, `__Host-spa-corr.*` |
| `Set-Cookie` | `/bff/login`, `/signin-oidc`, the signed-in `/bff/session`, `/bff/logout` | the login-state pair, `__Host-spa-session`, `__Host-spa-csrf` |

What copying any of these onto dev-served responses would do was not run. The ask-first answer's
`Location` and `Set-Cookie` are the ones with a consequence that can be read without a run: they
belong to a sign-in the front asked for and nobody will finish.

**Any the front must not replay on its own responses.** The ticket asks. What the run can say of
each:

- **The policy, under its enforcing name, on a dev-served response.** Run as a contrast (sections
  4 and 5): webpack-dev-server's page never starts, and Vite's dev page loses its imported
  stylesheets and every edit to one. Under the report-only name it broke nothing.
- **`Strict-Transport-Security`: laid, and its effect not observed.** It is the one header of the
  six whose effect is meant to outlive the page: it tells the browser to hold a rule for the
  app's host for a year. Every browser context here ignored certificate errors, and no step of
  the run looked at whether an engine then kept the header, or at what a kept rule does to a
  later plain-HTTP load of that host or to a front whose certificate the browser does not trust.
  So the run neither clears it nor counts against it. It falls to the run under a trusted
  certificate (#1899).
- **`X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy`.** Laid on every dev-served and build-served response, they
  broke no module, worker, dynamic import, hot update, sign-in or logout in this fixture. With
  `nosniff` laid, the front's own `text/plain` `404` for a missing script or stylesheet is
  refused by type, which is how section 6's relative-base failure reads in the console. The
  fixture has no cross-origin resource, popup or opener to try the other three against.
- **Beyond the six: nothing was copied.** Of what the source answers also carry, `Set-Cookie` and
  `Location` are the two a front has a reason never to copy (above). `Cache-Control: no-store`
  on dev-served modules was not run.

**What the dev servers send of their own, and what the laying did to it.**

| The dev server sent | Seen | After the front laid the set |
| --- | --- | --- |
| Vite: `Access-Control-Allow-Origin` echoing a loopback `Origin` | on a module request naming `Origin: http://localhost:5173` | removed, as the gateway removes an upstream's (`SecurityHeaders.cs:59-65`) |
| webpack-dev-server: `Content-Security-Policy: default-src 'none'` and `X-Content-Type-Options: nosniff` | on its own `404` | the policy replaced by the replayed one, report-only; `nosniff` overwritten with the same value |
| webpack-dev-server: `Cross-Origin-Resource-Policy: same-origin` | when asked directly with `Host: localhost:5174`; not with the app's host listed | overwritten with the same value |
| webpack-dev-server: `X-Powered-By: Express` | every response | left: the gateway never sends it, and the rig strips only `Access-Control-*` |
| Vite: `Cache-Control: no-cache`, `ETag`, `Vary: Origin` | every response | left |

So with the set laid, a dev-served response still differs from a gateway-served one in headers
outside the six.

## 3. The cell unreachable, and a policy that changes under a held copy

`q3-unreachable-and-stale.mjs`. The front's choices were run as variants and none is picked here.
"The front printed" is its terminal output. Results were the same in the three engines unless a
row says otherwise.

**Unreachable when the front starts** (the front over Vite's dev server, report-only).

| The front, with no copy | What the SPA author sees in the browser | The engine's console | The front printed | When the cell is back |
| --- | --- | --- | --- | --- |
| Refuses | A page of the front's own, status `503`, saying it holds no response-header set and serves nothing without it. The app never loads | Chromium and WebKit: one "Failed to load resource ... 503" line. Firefox: nothing | "the cell did not answer (ECONNREFUSED) at start; no copy is held", then one "503 for /" line per request | A reload asks the cell again, takes the set and serves the app with all six. No restart |
| Serves bare | The app, loaded and running, with none of the six on any response. Its state reads "session read failed": `BffClient.session()` threw on the front's `502` | Chromium and WebKit: one "Failed to load resource ... 502" line for `/bff/session`. Firefox: nothing. No line anywhere says a policy is missing | one "did not answer" line per request the front served, and "served / with no header set" | A reload takes the set and lays all six. Firefox revalidated the document (`304`) and still raised reports on it, so the policy was applied |

**Unreachable after the front holds a copy.**

| The front | The document on reload | A gateway path | The front printed |
| --- | --- | --- | --- |
| Holds its copy | `200` with all six laid (Firefox `304`, all six) | the front's own `502`, `text/plain`. `BffClient.session()` threw, and the page's state read "session read failed"; `BffClient.api` resolved with the `502` | "502 for /bff/session: the cell did not answer (ECONNREFUSED)", one per path |
| Asks again per document | the same: the copy held was kept | the same | also "the cell did not answer (ECONNREFUSED) at a document request; the copy held is kept" |

With the cell back and no reload, the page's next session read was answered by the cell. In
neither variant does anything in the browser tell an unreachable cell from a broken app, beyond
the status `502` and a body that is the front's sentence: Chromium and WebKit printed one
"Failed to load resource ... 502" line per path, and Firefox printed nothing.

**The entry's policy changes while the front holds an older copy.** The front over the Vite
build, policy enforced. The build inlines a small image as `data:`, which the baseline refuses.
The change, made at the cell through the rig's control listener: `data:` added to the entry's
`img-src`, which went live at once (`Swapped`), so the cell's answers then carried
`img-src 'self' data:`.

| The front | First reload after the change | Second reload | The front printed |
| --- | --- | --- | --- |
| Holds its copy | `img-src 'self'` on the document; the image still refused | the same, and on every later reload | "the cell's header set differs from the copy held; the copy is kept", once, on the first cell answer that passed through |
| Follows the set on passing cell answers | `img-src 'self'`; the image refused | `img-src 'self' data:`; the image loaded | "the cell's header set changed (content-security-policy): the copy is replaced", on the SPA's `GET /bff/session` |
| Asks again per document | `img-src 'self' data:`; the image loaded | the same | "the cell's header set changed ... the copy is replaced, own HEAD / -> 401" |

- **A held copy is stale in the strict direction here**: the front refused what the cell would
  admit. The other direction, an entry that drops a source while the front still admits it, was
  not run; an entry cannot go below the baseline, so it needs an entry that first carries an
  addition.
- **A front can notice staleness for nothing.** Every answer the cell gives carries the set, so a
  front that compares it with its copy knows of a change at the SPA's next gateway call, whether
  or not it then replaces the copy.
- **The hermetic cell's own restart is a policy change.** The provider's origin in `form-action`
  is a loopback port picked at each start, so a copy held across a restart of the cell names a
  provider that is gone. Not run; the nearest run is section 6's logout under a policy with no
  provider origin.
- **Not run:** a cell that accepts a connection and never answers (the front's own request has a
  four-second limit, never reached); a registry revision that removes the app's entry.

## 4. Whether report-only is useful

`q4-report-only.mjs`. Each scenario is one load of `/` with no session, the console recorded in
full. "Events" are the `securitypolicyviolation` events the page raised, which an SPA author does
not see; they say what the engine registered. The policy has no reporting directive, so nothing
is sent anywhere.

**What each engine prints for one violation** (Vite's dev server, report-only).

| Engine | Level | Text | Source position |
| --- | --- | --- | --- |
| Chromium 153 | `info` | "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script: "script-src 'self'". The policy is report-only, so the violation has been logged but no further action has been taken." | file and line, for script-caused violations: `/src/probes.js:59`, `/@vite/client:1293` |
| Firefox 155 | error | "Content-Security-Policy: (Report-Only policy) The page's settings would block a JavaScript eval (script-src) from being executed because it violates the following directive: "script-src 'self'" (Missing 'unsafe-eval')" | file and line in the text and on the line |
| WebKit 26.6 | error | "[Report Only] Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy." | none, or the document at line 0 |

WebKit also printed, three or four times per load, an error that quotes the whole policy and
ends: "was delivered in report-only mode, but does not specify a 'report-to'; the policy will
have no effect. Please either add a 'report-to' directive, or deliver the policy via the
'Content-Security-Policy' header." It printed its `[Report Only]` lines all the same. It printed
none for `eval` or for the WebAssembly instantiation, and raised no event for either, as the
bundler finding saw; and under report-only it raised the `blob:` worker's event twice.

**Is the channel blind?** No. The same dev page with the policy enforced, through the same
Playwright channel, printed the inline-style and worker refusals at error level in all three
engines, and the fixture's probes failed as the lines said. One silence needs care: under
enforcement Chromium and WebKit printed no console line for the refused `eval` or for the refused
WebAssembly instantiation; Firefox printed both. Chromium raised an event for each and WebKit for
`eval` only. The fixture catches both exceptions (an `EvalError` and a `CompileError`), so this
is what a caught refusal looks like. Uncaught, the refusal is an exception: webpack-dev-server's
enforced page died of one, and Playwright delivered its text on the page-error channel, not the
console channel, in all three engines. A person's developer tools show an uncaught exception in
the console; that view was not used here.

**What the report says, against what the enforced build refuses.** Events per load, Chromium and
Firefox (they agree but for the `data:` font, which Firefox counts twice). The fixture's own
violations are its six probes; the rest is the bundler's.

| What | Vite dev, report-only | Vite build, enforced | webpack-dev-server, report-only | webpack build, enforced |
| --- | --- | --- | --- | --- |
| `eval` (`script-src`) | 1: the fixture's | 1 | **47: the fixture's and 46 of the bundler's** (`devtool` at its default, `eval`) | 1 |
| WebAssembly (`script-src`) | 1 | 1 | 1 | 1 |
| `<style>` element (`style-src-elem`) | **4: the fixture's and 3 of Vite's injected stylesheets** | 1 | **7: the fixture's and 6 of `style-loader`'s** | 1 |
| `style` attribute (`style-src-attr`) | 1 | 1 | 1 | 1 |
| `blob:` worker (`worker-src`) | 1: the fixture's | **2: the fixture's and the bundler's inline worker** | 1 | 1 |
| `data:` image (`img-src`) | **0**: in dev the image keeps its URL | **2** | 2 | 2 |
| `data:` font (`font-src`) | **0** | **1** | 1 | 1 |
| Hot-reload socket (`connect-src`) | 0: on the page's origin | n/a | 1: at this rig's `host` setting the stock client opens `ws://127.0.0.1:5174/ws`. WebKit reported it too, and blocked it as insecure content with or without a policy | n/a |
| Console lines in all, per load | 17 / 10 / 12 (Chromium / Firefox / WebKit) | 12 / 12 / 9 | 72 / 67 / 28 | 11 / 11 / 8 |

Read off the table:

- **Vite's dev page is not the build.** Report-only over Vite's dev server said nothing of four
  refusals the enforced build then made, because the things refused (two uses of an image and a
  font inlined as `data:`, a worker inlined as a `blob:`) take that form only in the build: in dev
  the image and font keep their URLs and the bundler's inline worker ran. It reported three
  inline stylesheets the build does not have.
- **webpack's dev page foretold every refusal of its build, inside the bundler's own noise.** With
  `devtool: 'source-map'` the `eval` reports fell from 47 to 1; the six `style-loader` reports
  stayed.
- **Telling the app's violations from the bundler's.** Under Vite the source position does it in
  Chromium and Firefox: `/src/probes.js:40` against `/@vite/client:1293`. Under
  webpack-dev-server Chromium still named the fixture's file (`/src/probes.js:46`) against
  `main.js` and `style-loader`'s runtime files; Firefox, at webpack's default `devtool`, placed
  the fixture's own lines inside evaluated code ("main.js line 184 > eval"), beside the bundler's
  at `main.js` line numbers. In WebKit nothing on the line tells them apart.
- **Report-only over the build is exact where the engine reports at all.** The Vite build with
  the policy laid report-only raised the same events as the enforced build in Chromium and in
  Firefox, with nothing blocked. In WebKit it lacked `eval` and WebAssembly.
- **With no policy laid** the same loads printed 9 / 2 / 1 lines (Vite) and 11 / 5 / 8
  (webpack-dev-server), none of them about a policy: the fixture's undecodable stand-in fonts,
  the `401` of the first session read, and the dev server's own chatter. So of the 17 / 10 / 12
  lines under report-only on Vite, 8 / 8 / 11 are the policy's, and of the 72 / 67 / 28 on
  webpack-dev-server, 61 / 62 / 19 (WebKit's counts include its "no effect" notice).

So whether report-only on a dev server is "useful" has a factual part that this run fills in: an
SPA author can read it in Chromium and Firefox and can tell their own lines by position; it is
not a statement about the build; and in WebKit it is partly silent and prints a notice that
contradicts what it then does. The mode on dev-served responses is #1892's Q3 to answer.

## 5. The effect on hot reload, in both modes

`q5-hot.mjs`. Each row is a page that loaded, signed in through the reference client to
`/work?tab=1`, had text typed into an input, and then had a module and a stylesheet edited on
disk. "Both modes" is read as the ticket's title has them: report-only over a dev server, and
enforced over a build. Enforced over a dev server is here as a contrast.

| Mode | Module edit | Stylesheet edit | Typed input | Session | The cell saw during the edits |
| --- | --- | --- | --- | --- | --- |
| Report-only, Vite dev server | applied in place | applied in place | kept | kept | the driver's one session read |
| Report-only, webpack-dev-server, socket on the page's origin (`client.webSocketURL: 'auto://0.0.0.0:0/ws'`) | applied in place | applied in place | kept | kept | the same |
| Report-only, webpack-dev-server, socket setting at its default | Chromium and Firefox: applied in place, **over a socket that goes round the front**, `ws://127.0.0.1:5174/ws`. WebKit: did not reach the page; it blocked the socket as insecure content | as the module | kept | kept | the same |
| Enforced, Vite dev server (contrast) | applied in place | **did not reach the page**; the page had no CSS to begin with | kept | kept | the same |
| Enforced, webpack-dev-server (contrast) | the page never started (`eval`); no sign-in was made | | | | nothing |
| Enforced, Vite build, `vite build --watch` | rebuilt within 0.2 s; **the open page did not change**; after a reload it showed the new module | not run | **lost**: a new page instance | kept | the reloaded page's session read and the driver's |
| Enforced, webpack build, `webpack --watch` | rebuilt within 0.1 to 0.3 s; the same | not run | lost | kept | the same |

The same in Chromium, Firefox and WebKit unless the row says otherwise. The last column leaves
out nothing: beside the session reads named, the cell saw no request while the edits were made.
The rebuild times are rounded up to the next tenth of a second.

- **The replay did not touch hot reload.** The socket was on the page's origin
  (`wss://app1.spa-poc.test:8443/` with a `token` query for Vite, `/ws` for webpack-dev-server),
  the front passed the upgrade to the dev server, which answered `101`, and the hot-updated
  modules and update manifests came through the front, which lays the six on everything it
  serves. `nosniff`, `Cross-Origin-Resource-Policy` and `Cross-Origin-Opener-Policy` on dev-served
  responses broke no module, worker, dynamic import or update in either bundler.
- **The socket's handshake carried the platform's cookie names to the dev server** once the page
  was signed in: `__Host-spa-session` on Vite's, and `__Host-spa-session` with `__Host-spa-csrf`
  on webpack-dev-server's later ones. The path-split finding saw the same for every request the
  dev server receives.
- **A socket that goes round the front is reported, not refused, under report-only**
  (`connect-src`); under enforcement `connect-src 'self'` would refuse it (read, not run). Where
  the stock webpack-dev-server client points depends on the `host` setting this rig made
  (section "The rig"): the bundler finding, with no `host` set, saw it open the page's host on
  the dev server's port.
- **The build mode has no socket and offers none.** The loop is edit, rebuild, reload. The
  rebuild times are wall-clock times for a fixture of a dozen small files and say nothing of a
  real app. The front sent `Cache-Control: no-store` on everything it served from the directory,
  so the reload fetched the new files; that header is the rig's choice and restates nothing of
  the asset endpoint.
- **After sign-in to a deep URL, webpack-dev-server showed "Cannot GET /work"** (`404`): its
  `historyApiFallback` is off by default (`node_modules/webpack-dev-server/lib/Server.js:1135-1136`,
  read). With it on, the page landed and hot reload ran as in the second row. Vite's dev server
  answered the deep link with the app.

## 6. The enforced build mode

`q6-build.mjs`. The front serves a build output directory in place of the dev server, lays the
replayed set with the policy enforced, and sends the reserved paths on to the cell. The builds are
Vite's at its defaults and webpack's with names under `assets/` and `publicPath: '/'`. Every row
was the same for both bundlers in Chromium, Firefox and WebKit.

| Step | Observed |
| --- | --- |
| Cold load of the deep link `/orders/42?tab=notes`, no session | `200` from the front, the directory's `index.html` by the front's fallback, all six laid, `Content-Security-Policy` enforced. The cell saw no document request: the first thing it saw was the SPA's `GET /bff/session`, answered `401 unauthenticated` |
| The fixture under the enforced policy | Ran, less what the bundler finding lists: the script-written `<style>` and `style` attribute, `eval`, WebAssembly, the `data:` image and font, the `blob:` worker (and Vite's inline worker). The emitted file worker, the dynamic import, the lazy stylesheet and the reference client all ran |
| Sign-in through `BffClient.login` to `/orders/42?tab=notes#line-3` | `/bff/login` `302`, the provider, `/signin-oidc` `302`, then the front's document at that path, query and fragment. The cell set `__Host-spa-session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, no expiry) and, on the first session read, `__Host-spa-csrf` (the same with `SameSite=Strict`) |
| `GET /api/orders/whoami` | `200`, both cookies, `Sec-Fetch-Site: same-origin` |
| `POST /api/echo/...` through the reference client | `200`; `Origin` the app's, `X-CSRF-TOKEN` present |
| `POST` without the token | `403 csrf_failed` |
| `GET /api/nothing/here` | `404 unknown_api` |
| `POST /bff/logout` | `302` to the provider's end-session, both cookies deleted, `/signout-callback-oidc` `302`, the browser at rest on `/` with no cookie, the SPA reading `401 unauthenticated` |
| A path with no extension that names no file (`/orders/43`) | the document, `200` |
| A missing file with an extension (`/nope.js`) | the front's own `404`, `text/plain`. The asset endpoint's answer is `404 not_found` (`src/Platform.Hosting/Assets.cs:361-364`, read), and its fallback asks for a path with no extension on a request that accepts HTML (`Assets.cs:171`, read) where the rig's asks only for no extension: the front restates the fallback loosely and does not stand in for the endpoint |

**A relative base path failing.** The same front and policy over a build with a relative base.

| Build | At `/` | At `/orders/42` |
| --- | --- | --- |
| Vite, `base: './'` | runs | the document is served (`200`), then `/orders/bff-client.js`, `/orders/assets/index-{hash}.js` and `.css` are the front's `404`. Nothing runs and the page has no reference client |
| webpack, `publicPath: 'auto'` (webpack's own default) | runs | the document is served, `/bff-client.js` loads (the template names it absolutely), and `/orders/assets/main.{hash}.js` and `.css` are `404`. Nothing of the app runs |

In both, each engine's console names the files that failed, and says the `text/plain` answer was
refused as a script or stylesheet under `nosniff`. So the mode shows the base-path fault before a
release, at a deep link and only there. The failure is the front's `404` where the cell's would
be `404 not_found` (read); what the page does with the cell's answer was not run.

**The contrast: a policy the front computed, without the provider's origin.** The same Vite build,
the policy enforced, but the string computed by the front from the contract's baseline with
`form-action 'self'` and no provider origin, which is the one source a team cannot work out from
its own app definition (the bundler finding, answer 15). Sign-in worked in all three engines.
Then logout through the reference client:

| Engine | What the cell saw | Where the browser came to rest | Cookies | Console |
| --- | --- | --- | --- | --- |
| Chromium 153 | `POST /bff/logout` -> `302`, both cookies deleted. No `/signout-callback-oidc` | still on `/orders/42` | none | "Sending form data to 'https://app1.spa-poc.test:8443/bff/logout' violates the following Content Security Policy directive: "form-action 'self'". The request has been blocked." |
| Firefox 155 | the whole chain, as with the replayed policy | `/` | none | nothing about the form |
| WebKit 26.6 | `POST /bff/logout` -> `302`, both cookies deleted. No `/signout-callback-oidc` | still on `/orders/42` | none | "Refused to load {the provider's end-session URL} because it does not appear in the form-action directive of the Content Security Policy." |

In Chromium and WebKit the gateway's session ended and the redirect to the provider was refused,
so the sign-out callback never came back and the page stayed where it was, signed out, saying
nothing. Whether the provider's own session then outlives the logout was not read at the
provider. The contract says of this that "some browsers apply `form-action` to that redirect, and
Chromium has done so" (`contracts/http-contract.md:236-238`); this run saw two of three do it.
With the replayed policy, which carries the provider's origin because the cell sent it, logout
completed in all three.

## 7. Replay as a mechanism, and what else was found

**Replay composed.** Each half the earlier findings ran apart ran here as one: a front that reads
the set from an answer the cell gives for the app's host, lays it report-only over two dev
servers and enforced over two builds, and sends the gateway's paths on, in three engines. Nothing
observed makes it unworkable.

**What the observations say of each source**, for #1892's Q2 to weigh. The finding picks none.

| Source | What this run saw of it |
| --- | --- |
| Replay, by the front's own request | The exact string the cell sends, provider origin and entry additions included, before the first document. It needs the cell reachable once and an entry that names the host. It makes the front a client of the cell in its own right |
| Replay, ask first | The same string, per document, never stale. A sign-in begun and dropped on every signed-out document, and a release document fetched and discarded on every signed-in one |
| Replay, passive | The same string with nothing asked, and the first document of a session bare |
| A computed merge | Run once, for the baseline with no provider origin: logout stopped half-way in two engines. A team can compute every source but that one (the bundler finding, answer 15), and no `spactl` verb prints the merged header (read there) |
| A pasted header | Not run as such. It is a copy that nothing refreshes: section 3's "holds its copy" row, for good, and for the hermetic cell it goes stale at every restart |
| None | The dev server's own headers and no policy. The enforced build mode then has nothing to enforce |

**Limits of replay seen here.**

- **Before an entry names the host there is nothing to replay.** A host no entry names was
  answered `404` with none of the six, before the headers stage. This was read on #1892
  ("Surfaced" item 2) and is now executed.
- **The front originates a request.** #1890's must-never list is written for a front that only
  passes requests on. A front that asks the cell for the set sends one request per start, or per
  document, that no browser made. It forged nothing, and it is a new kind of act for that list:
  what it may send (here: the app's `Host` and `Accept: */*`, no cookie, no Fetch Metadata), how
  often, and that an operator will find it on the request line as an anonymous `401` under
  `route=asset`.
- **TLS to the cell was not verified in this rig**, so nothing here says what the front's own
  request should check of the cell's certificate. That is the joined run's (#1899).

**Also found.**

- **Three servers, three answers to a missing file.** For `/nope.png`: Vite's dev server answered
  `200` with its own document; webpack-dev-server `404` with a policy of its own; the front's
  build mode `404` as plain text. The asset endpoint's is `404 not_found` (read). No loop here
  shows the endpoint's answer.
- **webpack-dev-server and a deep link.** Section 5: `404` at its defaults, so the return from a
  sign-in to a deep URL lands on the dev server's error text until `historyApiFallback` is set.
  The path-split finding ran Vite only and did not meet it.
- **WebKit's notice.** Section 4: a report-only policy with no reporting directive draws an error
  line saying it has no effect, on every load, while the engine goes on printing `[Report Only]`
  lines. A note that tells an SPA author to read the console under report-only would have to say
  so.
- **A revalidated document still took the laid policy.** Firefox revalidated the dev server's
  document on every reload and showed `304`, with the six on the `304`. In the one case where
  the driver also looked for reports on such a document (section 3, serving bare, after the cell
  was back), they were raised. One engine, seen in passing, not pursued.
- **The front spoke HTTP/1.1 to the browser.** The path-split rig's front, Vite's own https
  listener, spoke HTTP/2 (read there). Nothing here depended on it.

## 8. What a test would have to hold

A run by hand shows; it holds nothing. For the mechanism to be something the project promises, a
test would have to hold each of these as an assertion over what arrived at the cell and what the
engine ended with.

1. A request with the app's `Host`, no cookie and no `Sec-Fetch-*` header, `HEAD` or `GET` on a
   path that is not reserved, is answered `401` with all six headers of the set, sets no cookie,
   and its request line has `route=asset` and no rule id.
2. The six values on that answer equal, as strings, the six on a signed-in `200` from
   `/bff/session`, on an `/api` answer and on a sign-in redirect for the same entry.
3. `/healthz`, `/readyz` and a request for a host no entry names carry none of the six.
4. Through a front that replays: the first document of a fresh browser context carries the six,
   the policy under the name the mode says, each value equal to the cell's; a cell answer passing
   through carries `Content-Security-Policy` under its own name, unchanged.
5. With the cell unreachable and no copy held, the front's answer to a document request is the
   one its rule states (its own refusal, or the app with none of the set; this run made both and
   picks neither); with the cell back, the next document carries the six with no restart.
6. After a registry revision that adds a source to the entry's `csp`, the document's policy
   carries the source within the number of reloads the front's refresh rule states.
7. Over a build directory with the policy enforced: a deep link is answered with the document and
   no document request reaches the cell; sign-in lands on the path, query and fragment asked for;
   a tokened unsafe call is `200` and an untokened one `403 csrf_failed`; logout ends on `/` with
   both cookies deleted and `/signout-callback-oidc` seen at the cell.
8. Under a policy whose `form-action` lacks the provider's origin, logout does not reach
   `/signout-callback-oidc` in the engines that apply `form-action` to the redirect. This is the
   assertion that tells a replayed policy from a computed one.
9. A build with a relative base fails at a deep link and runs at `/`.
10. With the set laid over a dev server, a module edit and a stylesheet edit reach a signed-in
    page in place and no request reaches the cell while they do.
11. What each engine's console prints under report-only is not something a test of the gateway can
    hold: it is the engine's text. A test could hold only that a `securitypolicyviolation` event
    with `disposition: "report"` is raised for a named violation, per engine, and WebKit raised
    none for `eval` or WebAssembly.
12. Rows 1 to 10 in Firefox and WebKit as well as Chromium. `contracts/support-statement.md`
    records those two as owed, and this run does not pay that.

## 9. What was executed, what was read, and what was not done

**Executed on 2026-12-18**, on this workstation, against the hermetic cell and `fixtures/TestIdp`
only. Scripts and saved results are in `docs/research/workstation-front-header-replay/`.

| What | With | Result |
| --- | --- | --- |
| `git apply --check` of `replay-cell.patch` on a clean tree of `ff37cff6`, then `dotnet build tests/e2e` in the patched throwaway worktree | .NET SDK 10.0.401 | applies; 0 warnings, 0 errors |
| The cell kept up through the `replay-cell` entry point | the patch | answered on its control listener for every run below |
| Item 1: fifteen requests by raw socket; five sources in three engines | `q1-source.mjs` | section 1; no phase failed |
| Item 2: the set at the cell, at the front's browser side for three fronts, and in three engines | `q2-headers.mjs` | section 2; no phase failed |
| Item 3: unreachable at start (two variants), unreachable later (two), policy changed (three), each in three engines | `q3-unreachable-and-stale.mjs` | section 3; no phase failed |
| Item 4: ten scenarios in three engines | `q4-report-only.mjs` | section 4. The fixture's probes did not finish under webpack-dev-server with the policy enforced, which is the result |
| Item 5: eight scenarios in three engines | `q5-hot.mjs` | section 5; no phase failed |
| Item 6: two builds through the whole flow, two relative-base builds, one computed-policy contrast, each in three engines | `q6-build.mjs` | section 6; no phase failed |

- **How many times.** The saved results are one run of each script, the last: `q2` to `q6` one
  after another between 23:48 and 23:58, then `q1` again at 23:59 after a last edit to it. By
  the files' times, each saved result was written after the last change to its script, to
  `lib.mjs` and to `front.mjs`; the scripts committed are byte for byte the ones that ran, apart
  from one word in five comments changed on 2026-12-19. Each script had run before, in whole or
  in part, while the rig was built; those runs were not saved and no count of them was kept, so
  nothing here rests on them. Every number in this finding was read back from the saved results
  on 2026-12-19. A second agent re-runs the rig before this is posted; that is still no more
  than two sessions running by hand.
- **The README, followed once from a clean export.** On 2026-12-19 the committed rig was
  exported with `git archive` into an empty directory, the README's steps 2 and 3 were followed
  as written, and `q1-source.mjs` was run against the same running cell. Part A and every row of
  part B came out as saved, console text aside, which was not compared. That run was on node
  26.8.1; the saved results were made on node 22.22.0, as noted at the time. Which node a shell
  finds on this workstation depends on whether `~/.local/bin` is ahead on its `PATH`. `q2` to
  `q6` were not re-run from the clean export.
- **What varies.** The bundler's own report counts are not constants of the bundler: one load of
  the webpack-dev-server page raised 47 `eval` reports and 7 `<style>` reports in
  `q4-report-only.mjs`, and a signed-in page that had been through hot updates raised 49 and 9 in
  `q5-hot.mjs`. Rebuild times were between 0.1 and 0.3 s.
- **Failures along the way, all in the rig.** A result refused to save because a `returnUrl`
  value, a path, was collected as if it were a credential (the collection now skips keys that
  carry paths and names, and reports the key a found value travelled under). The relay could not
  be brought up twice (fixed). A `q5` run lost its webpack rows after sign-in to a deep URL,
  which turned out to be the dev server's own `404` and became a finding. No phase failed in the
  saved run.
- **The value check.** Each saved result ends with `valueScan`: between 1 and 124 values were
  collected in memory per script (the values of `__Host-spa-session` and `__Host-spa-csrf` from
  the cookie jar; the query values of `code`, `state`, `nonce`, `code_challenge`,
  `id_token_hint`, the dev server's `token` and two client-library parameters, from request URLs
  and from console lines), and none was found in a result. The check knows only the values a run
  met there, and only those of eight characters or more.

**Read on 2026-12-18 at `ff37cff6`, not executed unless the table above says so.** Every cited
line was checked again on 2026-12-19. Read for the first time on 2026-12-19: the header comment
of `tools/scripts/tunnel.sh`, `docs/dependencies.md:30`, `contracts/support-statement.md:27`,
`src/Platform.Hosting/Assets.cs:361-364` and the title of #1899.

- `contracts/pipeline.md` (the stage table, lines 29-40), `contracts/request-gate.md` (rules by
  path, lines 22-35; rule ids), `contracts/http-contract.md` (reserved paths, lines 25-27;
  response headers and the baseline policy, lines 216-249).
- `src/Platform.Security/SecurityHeaders.cs` (whole), `src/Platform.Identity/ShellGate.cs`
  (whole), `src/Platform.Identity/AuthenticationEvents.cs:140-149`,
  `src/Platform.Hosting/Assets.cs:171` and `:361-364`.
- `tools/scripts/tunnel.sh` (the header comment), `docs/dependencies.md:30`,
  `contracts/support-statement.md:27`.
- `client/bff-client.js` (the session read and the login codes).
- `tests/e2e/Stack/TlsLoadBalancer.cs` (the header comment and the `Exchange` record),
  `tests/e2e/Stack/FragmentsBrowsers.cs:345` (`RoutingProxy`),
  `tests/Gateway.TestHarness/GatewayHarness.cs:665` (`UpdateRegistryAsync`),
  `fixtures/apps/app1.json`, `contracts/registry.schema.json` (the `csp` definition).
- `docs/agents/issue-tracker.md` ("Research findings").
- The two findings this run starts from, on their branches:
  `docs/research/workstation-front-path-split.md` and its rig on
  `research/workstation-front-path-split`, and
  `docs/research/bundler-dev-server-and-build-output.md` and its rig on
  `research/bundler-dev-server-and-build-output`. Each statement above marked "the path-split
  finding" or "the bundler finding" is theirs, read, unless this run repeated it.
- The tickets #1900, #1892 (the last comment, "Answers so far") and #1890 (its body), on the
  tracker.
- Of the installed packages: `node_modules/webpack-dev-server/lib/Server.js:1135-1136`
  (webpack-dev-server 6.4.1, `historyApiFallback` defaults to `false`). No bundler documentation
  page was read for this run: every other statement about a dev server is as observed.

**Not done.**

- Verification of either TLS connection, a person's own browser, and a name that resolves without
  the routing proxy: #1899.
- A replay written inside a dev server's own configuration, and a front in any form but this one
  node process.
- A cell that hangs instead of refusing a connection; a registry revision that removes the entry
  or drops a source; a held copy across a restart of the hermetic cell.
- Copying any header of the cell's answer beyond the six.
- What a browser does with the replayed `Strict-Transport-Security` (section 2): certificate
  errors were ignored throughout.
- A person's developer tools: every console line here is what Playwright's console and page-error
  channels delivered, with Playwright's names for the levels.
- An app with fragments, whose policy merges each fragment's additions; `app2`.
- Stylesheet edits in the watched-build mode; a rebuild of anything but a fixture.
- Report-only with a reporting directive, a gateway-sent report-only header, and how an engine
  delivers a report: #1892 lists those as not asked.
- Whether the provider's session outlives the half-finished logout of section 6.
- The Vite documentation and the webpack documentation.
- Anything against a deployed cell, and anything against PingFederate.
