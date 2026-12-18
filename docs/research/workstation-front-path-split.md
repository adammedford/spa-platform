# A workstation front answering as the app's host: what holds through a path split

- **Ticket:** #1882, "A workstation front answering as the app's host: whether sign-in, the CSRF
  pair, re-sign-in after expiry and hot reload hold through a path split, in Chromium, Firefox and
  WebKit", on the map #1881, "Wayfinder: workstation loops, an adopter's app developer and API owner
  working on a workstation against an app the gateway serves".
- **Date:** 2026-12-18.
- **Branch:** `research/workstation-front-path-split`, pushed and never merged, as the map rules.
- **Method:** execution on one macOS workstation (macOS 27.0, Darwin, Apple silicon; .NET SDK
  10.0.401; node 22.22.0; Docker 29.9.1 present), against the hermetic cell and `fixtures/TestIdp`
  only, from a throwaway worktree of `ff37cff6` (origin/main on 2026-12-18). The rig is in
  `docs/research/workstation-front-path-split/` beside this file. The browsers are Playwright
  1.63.0's own builds, already installed: Chromium 153.0.8010.12, Firefox 155.0 and WebKit 26.6, all
  headless, each reaching the app host through the suite's routing proxy and never through request
  interception (two Chromium launches mapped the host by a resolver rule instead, as the suite's
  own Chromium does: the front without TLS in section 5 and the copied page in section 7). The
  front is a bundler's dev server (Vite 8.4.4, whose dev-server proxy is `http-proxy-3`) and, as a
  second shape, nginx in a container ahead of it. Sections 9 and 10 separate what was executed
  from what was read. **Limits:** one workstation and one run of each step by each of two
  sessions; Playwright's builds are not the Chrome, Firefox or Safari a person installs, and they
  ran headless; the identity provider is the test one, which shows no page. **Checked by a second
  session** on the same day (section 9): the patch was applied to a clean worktree of `ff37cff6`,
  every script was run again, and two scripts were added. **Not done, and why:** no AWS call, no
  credential step, no Terraform command and no read of the deployed cell (the `aws-mcp` connector
  failed to connect, and the map rules them out); nothing against PingFederate; no edit of the
  system keychain, the hosts file or any trust store, so every browser context ignored
  certificate errors and no person's browser was used; webpack, the content security policy on a
  dev-served document and the build output are another ticket's. Every observation records header
  names, cookie names and outcomes, never a cookie, token, code or state value.
- **A run made this way proves nothing.** No gate, test id or review record may cite it. Section 8
  names the observations a test would have to hold.

## Answer in brief

1. **The browser contract held through a front, in all three engines, with nothing copied.** With
   the dev server answering as `https://app1.spa-poc.test:8443` and sending the reserved paths on
   to the cell unchanged, a cold load, sign-in through `/bff/login` to a deep `returnUrl`, the
   cookie pair, a `GET` and an unsafe call on `/api`, and `POST /bff/logout` each ended as
   `contracts/http-contract.md` says they end, in Chromium, Firefox and WebKit. The same flow was
   not also run against the cell with no front, so the comparison is with the contract as read,
   not with a control run. The cell's configuration was not changed, and nothing in it names the
   front (sections 3 and 5).
2. **A front does not meet the session-before-any-asset rule.** The document, the modules and the
   reference client came from the dev server with status 200 and no session, and the cell saw no
   request for any of them. The first thing the SPA learned of the gateway was
   `401 unauthenticated` from `GET /bff/session`; the sign-in was the SPA's own call to
   `BffClient.login`. The dev-served document carried none of the gateway's response headers: no
   content security policy among them. This follows from the shape, in which the front answers
   for the document without asking the cell; no variant of the shape that asks first was tried
   (section 3).
3. **The front sees both cookies.** Read at the dev server itself, in all three engines: after
   sign-in the document request and every module request carried `__Host-spa-session`, and once
   `__Host-spa-csrf` existed the module requests carried both. The cookie pair also crosses the
   front, decrypted, on every gateway path. This follows from the shape, in which the front ends
   TLS as the app's host; it is not a misconfiguration (section 3).
4. **The engines differ on the `SameSite=Strict` cookie at the callback, and it changes nothing.**
   On a second sign-in Chromium sent `__Host-spa-csrf` on the callback request; Firefox and WebKit
   left it off, Firefox with a console warning. In all three the first same-origin fetch after the
   return carried both cookies and the next unsafe call was answered 200 (section 3).
5. **After the session ends, a safe call signs the developer back in to the same place, and an
   unsafe call does not.** A `GET` on `/api` got `401 unauthenticated`; the reference client
   navigated to `/bff/login`; the return landed on the same path, query and fragment; the page was
   loaded anew, so its in-memory state and an unsaved input were lost, and hot reload worked again
   at once. An unsafe call got `403 csrf_failed` under rule `csrf.token`, with the session gone by
   removal or by a five-minute lifetime running out: the reference client starts no sign-in on that
   code, the page and its state stay, and every later unsafe call got the same answer. What
   starts the sign-in is a safe call through `BffClient.api` that gets the 401, or the app calling
   `BffClient.login` itself: a session read through `BffClient.session()` resolved `null` and
   navigated nowhere. An unsafe call started in the same tick as the safe call was answered
   `403 csrf_failed` before the navigation and was not made again after the return. That order is
   the gateway's own and a unit test pins it; the front plays no part in it. An unsafe request
   held at an upstream while the session ends was not run (section 4).
6. **What the front must keep is short, and each way of breaking it has its own answer.** `Host`
   with its port, `Origin`, the three `Sec-Fetch-*` headers, the `Cookie` header once and every
   `Set-Cookie` untouched. Twenty-two ways of getting a front wrong were run, seventeen on the
   dev server's own proxy table and five on the second shape; they end in `404 not_found`,
   `403 origin_rejected`, `400` with the sign-in failure page, `400 invalid_request`, a `502` or
   `403` the front or the dev server writes itself, or no refusal at all. `origin_rejected`
   covered different faults, told apart only by the rule id on the gateway's request line;
   forwarded headers a front adds or forges changed nothing (section 5).
7. **A `traceparent` the page sends survives the front.** A sampled one sent on an answered request
   and on a refused one each became the `trace_id` of that request's line, which is the only join
   from a refusal the developer sees to its rule id: the line carries no path (section 5).
8. **The contract's list of reserved paths is the whole path table, but a prefix match on it
   breaks the reference client.** A dev-server proxy keyed on the prefix `/bff` sent
   `/bff-client.js`, the reference client's own file, to the cell, which answered 401; the page
   then had no client. A key that does not start with `^` is a plain prefix match in this dev
   server (read from its source). Keys that end at a segment boundary had no collision with the
   dev server's own paths (section 2).
9. **The hot-reload socket never reached the cell.** It was `wss` on the app's host, at `/` with a
   query, served by the dev server through the front, in all three engines. An upgrade request sent
   to the gateway on four paths that are not API routes was answered as an ordinary `GET`: 401
   with no session, the release's document or asset with one, never a `101` (section 6).
10. **TLS to the cell took an address and a trust decision; whether it needs the app's name as the
    server name was not shown.** With the target given by address and `Host` kept, the dev-server
    proxy sent the app's name as the TLS server name; with the host rewritten it sent none.
    Checking the cell's certificate failed closed with a `502` until the cell's certificate was
    given as a trust root, and then passed against the app's name. A front that sent no server
    name was answered all the same, because the rig's stand-in holds one certificate and reads no
    name: a load balancer that selects a certificate by name was not run (section 5).
11. **The rig changed nothing the cell is made of.** One new entry point keeps the hermetic cell up
    outside a test; ports, the `:8443` authority, the fixtures and the headless literal are as they
    were. Section 1 is the exact list.
12. **A separate reverse proxy ahead of the dev server behaved the same when it kept `Host`, and
    its defaults do not keep it.** nginx in a container, ending TLS as the app's host, ran the
    whole flow to the same answers. Left at its default it sends the target's name as `Host`, and
    with the common `$host` it drops the port: both are `404 not_found` under `host.unknown`. On
    this shape the dev server's own host check and the upgrade headers also have to be set
    (section 5).
13. **The copied-cookie variant was answered, once three headers were set.** A page on
    `http://localhost:<port>`, its dev-server proxy sending `/bff` and `/api` to the cell: with
    `Host`, the lifted cookie pair and `Origin` set by that proxy, a session read, a `GET` and
    an unsafe call were each 200. The browser's own `Sec-Fetch-Site: same-origin`, which is about
    `localhost`, needed no forging. Sign-in from that page did not complete, and trying it ended
    the session for the browser it was copied from; a logout in that browser ended it for the
    copy. One engine, run once by each of two sessions (section 7).

## 1. The rig, and every change it took

**The shape.** Four processes on loopback:

```
engine --CONNECT app1.spa-poc.test:8443--> routing proxy --> the front (dev server, https)
                                                               |  document, modules, hot-reload socket: served here
                                                               |  reserved paths: sent on, Host kept
                                                               v
                                             TLS stand-in for the load balancer --> gateway
engine --http--> test identity provider (loopback, direct)
```

The cell is `GatewayHarness` behind `TlsLoadBalancer`, exactly as `LocalStack` composes them, with
no browser of the suite's. The front is `vite` started through its JavaScript API with
`server.https` and a `server.proxy` table (`lib.mjs`, `reserved()` and `startFront()`). The SPA is
a page with one module and the reference client, `client/bff-client.js`, copied at run time into
the dev server's `public/` folder and loaded with `<script src>`; it reads the session on load and
never signs in by itself.

**The changes, all of them.**

| What | What the rig did | Changed in the tree |
| --- | --- | --- |
| A cell that stays up outside a test | A `front-cell` branch in `tests/e2e/Program.cs` (5 lines) and a new `tests/e2e/FrontCell.cs`: `GatewayHarness.StartAsync` with default options, `TlsLoadBalancer.StartAsync`, and a control listener on loopback that reports the listeners' addresses, redacted exchanges and request lines, and removes an app's sessions or rewrites its `lifetimeMinutes` | Yes, in the throwaway worktree only: `front-cell.patch` |
| Ports | None fixed. The TLS stand-in kept its system-picked loopback port; the rig read it from the control listener and gave it to the front as its target. The front listened on a loopback port of the rig's choosing. The browser's URL named `:8443` | No |
| The app authority `app1.spa-poc.test:8443` | Unchanged (`fixtures/apps/app1.json`). The routing proxy sends a `CONNECT` for any name under `spa-poc.test`, whatever port, to one loopback port: the front's | No |
| The cell's certificate | Unchanged: the run's own self-signed `*.spa-poc.test`, made at start | No |
| The front's certificate | A key and a self-signed certificate naming the app host, made with `openssl` in a scratch directory and never committed | Not in the tree |
| Trust, browser to front | Each context ignored certificate errors. No store was edited | No |
| Trust, front to cell | Verification off (`secure: false`) for every run but two, which checked it (section 5) | No |
| Reaching the app host from three engines | The suite's `RoutingProxy` (`tests/e2e/Stack/FragmentsBrowsers.cs:345`), started by the control listener, one per front | No: the public class, reused |
| The headless literal (`tests/e2e/Stack/Chromium.cs:38`) | Not touched and not used: the rig launches its own browsers through node Playwright 1.63.0, also headless | No |
| The dev server's host check | Nothing. With `server.https` set and `allowedHosts` empty the dev server still answered the app host (executed) | n/a |
| Firefox | Playwright's Firefox did not start as launched by default ("Could not find profile folder"), the message `docs/dependencies.md` records for the suite's own drives (#1411). It started when launched with `CFFIXED_USER_HOME` naming an empty scratch directory, and so read and wrote nothing under the user's home. Why the default launch fails was not found | n/a |

No fixture, no harness file, no gateway file and no contract was edited. The cell ran in the
`Production` environment with the harness's settings as they stand (`GatewayHarness.cs:269-292`),
`ForwardedHeaders:TrustedNetworks` included. `git apply --check` of `front-cell.patch` against a
clean worktree of `ff37cff6` passed, and `dotnet build tests/e2e` after it had 0 warnings and 0
errors (second session).

**What a person's browser would still lack** is the earlier finding's list
(`research/development-run-what-exists`, sections 2 and 8) less the entry point and the printed
address, which the rig's control listener supplies: a name that resolves to the workstation, a
listener on the port the registry host names, and a certificate the browser trusts. Those are the
ticket "The app's host on a workstation: what Chromium, Firefox and WebKit do with its name, its
certificate, the platform cookies and a year of HSTS" (#1883), and were not attempted.

**Read, not changed: what stands between the harness and a build directory or an upstream that is
not a fixture.**

- *A build directory.* The harness publishes `fixtures/spa/{appId}` once, at start, into the
  in-memory bucket under `apps/{appId}/releases/{release}/` (`GatewayHarness.cs:435`), through
  `FixtureFiles.Spa`, which reads only under `fixtures/` (`FixtureFiles.cs`). The gateway reads that
  bucket through `IObjectStore`, replaced in `ConfigureTestServices` (`GatewayHarness.cs:362-363`).
  `PublishReleaseAsync(appId, release, files)` is public and takes any path-to-bytes map
  (`GatewayHarness.cs:850`), and a release is written once: a second write of a key throws. So a
  build directory reaches the cell only as a new release, published by code that reads the
  directory, followed by a registry revision naming it (`UpdateRegistryAsync`,
  `GatewayHarness.cs:665`). That is a copy per publish, not a watch. Nothing in the tree does it
  for a directory outside `fixtures/`.
- *An upstream that is not a fixture.* Each entry's `apis` are rewritten to the mock API's two
  listeners and the echo upstream (`GatewayHarness.cs:1023-1031`), and
  `Policy:AllowedUpstreams` is built from exactly those origins (`GatewayHarness.cs:262-287`).
  `GatewayHarnessOptions.Configuration` is applied over the harness's settings, and
  `UpdateRegistryAsync` edits an entry, so another origin could be allowed and named from a host
  program; the rig did not try it. Such an upstream would have to validate tokens from the test
  provider, whose issuer is plain http on a loopback port picked at each start, and admit the
  client id the harness mints (`client-app1`).
- *Everything else.* Client secrets come from a `FakeClientSecretSource` the harness fills; the
  provider signs every authorization in at once and shows no page; all of it is one process and
  in memory, so a stop loses sessions, registry and releases.

**The second front shape** is at the end of section 5: nginx 1.30.7 in a container (an image
already on the workstation, so nothing was pulled), published on a loopback port, ahead of the same
dev server on plain http. It took no change to the tree either: a configuration file
(`shapeb.mjs` writes it) and a copy of the front's key readable by the container's user, both in
the scratch directory.

## 2. The path table

`contracts/http-contract.md:25-27` lists the paths reserved outright: `/bff/`, `/api/`,
`/fragments/{fragmentId}/api/`, `/signin-oidc` (and `/signin-oidc/{fragmentId}`),
`/signout-callback-oidc`, `/signout-oidc`, `/healthz` and `/readyz`.

**Read against `contracts/pipeline.md`:** stage 3 answers `/healthz` and `/readyz` on any host;
stage 7 handles the callback; stage 10 maps `/bff/*`, `/api/{name}/{rest}`,
`/fragments/{fragmentId}/api/{name}/{rest}` and, for everything else, the asset endpoint. No stage
answers a path outside the contract's list except the asset endpoint, which is the part the front
replaces. One row is not "outright": `/fragments/{fragmentId}/{rest}` is a fragment's asset, served
by the platform from the fragment's own release and reserved from the shell's. `app1` has no
fragments, so the rig sent on only `/fragments/{fragmentId}/api/`; which side serves a fragment's
assets on a front is the map's "fragments developed apart from their shell", not run here.

**Executed, the table as the rig wrote it** (regular-expression keys, each ending at a segment
boundary):

```
^/bff(/|$|\?)   ^/api/   ^/fragments/[^/]+/api/   ^/signin-oidc(/|$|\?)
^/signout-callback-oidc(/|$|\?)   ^/signout-oidc(/|$|\?)   ^/healthz$   ^/readyz$
```

With it, from a signed-in page (Chromium):

| Request | Answered by | Answer |
| --- | --- | --- |
| `/healthz`, `/readyz` | cell | 200; the request line has `route=health` and no `app_id` |
| `/bff` | cell | `404 not_found`, rule `path.reserved` |
| `/signout-oidc` | cell | `404 not_found`, rule `path.reserved` |
| `/fragments/abc/api/orders/whoami` | cell | `404 not_found`, rule `path.reserved` (the app has no fragments) |
| `/BFF/session` | dev server | 404 of the dev server's own. The gateway matches `/bff` without regard to case (`RequestGate.cs:52-55`); a case-sensitive table never sends this on |
| `/api` (no slash), `/bffoo`, `/apiary`, `/signin-oidcx`, `/fragments/abc/app.js` | dev server | 404 of the dev server's own |

**Collisions.**

- *With the dev server's own paths: none seen.* The dev server asked for `/@vite/client`,
  `/src/...`, `/@fs/...` and its hot-reload socket at `/` with a `token` query. None is under a
  reserved path.
- *With the reference client's file name: one, under prefix keys.* A table keyed on plain prefixes
  (`/bff`, `/api`, `/signin-oidc`, `/signout-callback-oidc`), which is the dev server's matching
  for a key that does not start with `^` (read: `createProxyContextMatcher` in Vite 8.4.4's
  `dist/node/chunks/node.js` tests `url.startsWith(key)`), sent `/bff-client.js` to the cell. The
  cell answered `401 unauthenticated` as it answers any asset with no session; Chromium's console
  said the script was refused for its MIME type (`application/problem+json`), `window.BffClient` was
  undefined, and the page could not sign in. `fixtures/spa/shell/` serves the client under that
  very name at the root. The same table sent `/bffoo`, `/apiary` and `/signin-oidcx` to the cell
  (401 each) and, having no keys for them, kept `/healthz`, `/readyz` and `/signout-oidc` at the
  dev server.
- *With an app's own routes:* a client-side route or a static file of the app under `/api/` or
  `/bff/` is the cell's on the front as it is in a release, where those paths are served from no
  release. Read from the contract; not run.

**A path left out of the table** does not fail loudly (both executed):

- Without `/signin-oidc`, the provider's redirect was answered by the dev server with the SPA's
  document, status 200. No session was made; the two login-state cookies stayed in the browser;
  the SPA at `/signin-oidc` read `401 unauthenticated`. A page that signs in whenever it has no
  session would repeat that without end.
- Without `/signout-callback-oidc`, logout cleared both cookies (the `Set-Cookie` pair is on the
  `POST /bff/logout` answer) and the browser came to rest on the dev server's document at
  `/signout-callback-oidc`, never redirected to `/`.

## 3. Chromium, Firefox and WebKit

Each engine ran the same script (`step3.mjs`) in a fresh context, through the routing proxy, with
certificate errors ignored. "At the cell" means read from the stand-in's record of what arrived
after the front.

| Observation | Chromium 153 | Firefox 155 | WebKit 26.6 |
| --- | --- | --- | --- |
| Cold load of `/`, no session | 200 from the dev server; the cell saw no document request | same | same |
| What the SPA saw first | `GET /bff/session` answered `401 unauthenticated` | same | same |
| That fetch at the cell | `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: cors`, `Sec-Fetch-Dest: empty`, no `Origin`, no cookie | same | same |
| `GET /bff/login?returnUrl=...` at the cell | `same-origin`, `navigate`, `document`; 302 to the provider; sets `__Host-spa-corr.*` and `__Host-spa-nonce.*`, each `Secure; HttpOnly; SameSite=Lax; Path=/` with an expiry | same | same |
| The callback at the cell | `Sec-Fetch-Site: cross-site`; both login-state cookies present; 302 to the `returnUrl`; deletes both and sets `__Host-spa-session` | same | same |
| Where the sign-in landed | `/orders/42?tab=notes#line-3`, served by the dev server; path, query and fragment kept | same | same |
| First fetch after landing | `GET /bff/session` 200 with `__Host-spa-session`; the answer sets `__Host-spa-csrf` | same | same |
| The pair as the engine stored it | session: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, host-only, no expiry; csrf: the same with `SameSite=Strict` | same | same |
| `GET /api/orders/whoami` | 200; `same-origin`; both cookies; no `Origin` | same | same |
| `POST` and `PUT` on `/api/echo/...` through the reference client | 200; `Origin` is the app's origin; `X-CSRF-TOKEN` present; both cookies | same | same |
| `POST` without the token | `403 csrf_failed` | same | same |
| `/api/nothing/here` | `404 unknown_api` | same | same |
| Second sign-in with both cookies held: cookies on the callback request | login-state pair **and `__Host-spa-csrf`** | login-state pair only; console: the cookie "was omitted because of a cross-site redirect" | login-state pair only |
| First fetch after that return, then an unsafe call | both cookies; 200 | same | same |
| Hot update of a module | applied; same page instance; a typed input kept; the cell saw nothing | same | same |
| `POST /bff/logout` at the cell | `Origin` is the app's origin; `same-origin`, `navigate`, `document`; 302 to the provider's end-session; deletes both cookies | same | same |
| Where logout landed | provider, then `/signout-callback-oidc` (302 to `/`), then `/` from the dev server; no cookie left; the SPA read `401 unauthenticated` | same | same |
| Console | one "Failed to load resource" line per refused fetch | no line for a refused fetch; a warning that `127.0.0.1` "has been classified as a bounce tracker" (the test provider on an address), and the omitted-cookie warning above | as Chromium |

Further, executed in Chromium and visible in every run:

- **`/bff/login` over a live session discards it.** The second sign-in's `/bff/login` answer deleted
  `__Host-spa-session` before redirecting, and the callback set a new one.
- **The dev server receives the cookies.** Read at the dev server by a middleware that keeps the
  path and the cookie names (`modules.mjs`), in Chromium, Firefox and WebKit: on the landing after
  the callback, the document request and every module request (`/@vite/client`,
  `/bff-client.js`, `/src/main.js`, `/src/label.js`, an `/@fs/` path) carried
  `__Host-spa-session`; on a reload after the first session read, every module request carried
  both cookies, and so did the document request in Chromium and Firefox (WebKit's carried the
  session cookie only). Before sign-in none carried any. The front holds the key for the app's
  host, so both cookies are readable in the front's process on every request it serves or sends
  on.
- **Which response headers cross.** Read by a raw socket on the front's browser-facing side
  (`headers.mjs`), on a `GET /bff/session` answered 401: the answer carried every header the
  gateway set, `Content-Security-Policy`, `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy`, `Referrer-Policy`, `Strict-Transport-Security`,
  `X-Content-Type-Options`, `Cache-Control`. `Vary` and `Server` were added on the way. The
  dev-served document had `Cache-Control`, `Content-Type`, `ETag`, `Vary` and none of those: the
  gateway's policy governs the gateway's own answers on a front, and nothing the dev server
  serves. The year of `Strict-Transport-Security` reaches the browser on the first gateway-path
  answer; what the browser does with it is the ticket on the app's host on a workstation's
  (#1883).
- **Protocol.** The browser spoke HTTP/2 to the dev server with the proxy table set, and the socket
  still connected.

## 4. A session that ends mid-edit (Chromium)

Hot reload was live throughout: a module edit applied before and after each case. The page was at
`/orders/42?tab=notes#line-3` with text typed into an input and never submitted. Two ways of ending:
the app's sessions removed from the store (`ISessionStore.RemoveAppAsync`, through the rig's control
listener), and the entry rewritten to `lifetimeMinutes: 5`, a fresh sign-in (`expiresAt` 299 seconds
ahead), and a wait of 303 seconds.

| The next thing the page did | Answer | Rule on the request line | What followed |
| --- | --- | --- | --- |
| `GET /api/orders/whoami` through the reference client, session removed | `401 unauthenticated` | `auth.session` | The client navigated to `/bff/login?returnUrl=` the current path, query and fragment. `/bff/login` 302, provider 302, callback 302, then `/orders/42?tab=notes#line-3` from the dev server. A new page instance: the typed input was empty and in-memory state gone. A new hot-reload socket connected; the next module edit applied; the next unsafe call got 200 |
| `POST /api/echo/...` through the reference client, with the token it held, session removed | `403 csrf_failed` | `csrf.token` | Nothing navigated. Same page instance, input kept. The request never reached the upstream. The next unsafe call got `403 csrf_failed` again |
| The same, session ended by its five-minute lifetime | `403 csrf_failed` | `csrf.token` | As the row above. The hot-reload socket had stayed open across the five minutes and an edit at two minutes applied |
| `POST` by plain `fetch`, no token, session removed | `403 csrf_failed` | `csrf.token` | Nothing navigated |
| `BffClient.session()`, session removed | resolves `null` (`401 unauthenticated`) | `auth.session` | Nothing navigated: the caller decides, as the client's comment says |
| Reload, session removed | The dev server's document, 200; then `GET /bff/session` `401 unauthenticated` | not read for this row | The SPA is back at "no session", on the same URL |
| A `POST` and a `GET` through the reference client, started in one tick, session removed (`step4b.mjs`, either order of the two calls) | `GET`: `401 unauthenticated`; `POST`, with the token: `403 csrf_failed` | `auth.session`; `csrf.token` | Both answers reached the page's code before the navigation; the cell received the `GET` first in both orders. The client navigated on the 401 and returned to the same path, query and fragment as a new page instance. The `POST` never reached the upstream and nothing made it again after the return |

What this shows, beyond the front:

- **The return lands where the developer was, and the page starts again.** `returnUrl` carried path,
  query and fragment through the round trip. Everything else the page held is lost, because the
  sign-in is a full navigation; hot reload reconnects by itself.
- **An unsafe request made after the session ended is answered `403 csrf_failed`, not 401.** Read:
  the antiforgery stage runs before the endpoint that would answer 401 (`contracts/pipeline.md`,
  stages 9 and 10), and "a request with no session is checked too, and fails"
  (`src/Platform.Security/PlatformAntiforgery.cs`, the stage's comment);
  `tests/Platform.Security.Tests/AntiforgeryTests.cs:80` pins that decision. The reference client
  starts a sign-in on `401 unauthenticated` and `401 session_ended` only
  (`client/bff-client.js`, `LOGIN_CODES`). So a developer who presses Save on an expired session
  sees a refused request whose code names the token, keeps the page, and is not signed in again
  until a safe call goes through `BffClient.api` and gets the 401, or the app calls
  `BffClient.login` itself. A session read through `BffClient.session()` does not do it (the
  table's fifth row: it resolves `null` and the caller decides), and neither does a plain `fetch`,
  which the client never sees. `contracts/http-contract.md`'s Errors
  table gives `csrf_failed` as "The antiforgery token was missing or wrong" and `unauthenticated`
  as "No session"; its table of dependency cases says of a session ended at
  `Session:MaxSessions` that "that session's next request is `401` `unauthenticated`", which this
  run saw only for a safe request. The contract has no row for an unsafe request made after a
  session's lifetime ran out.
- **The reference client with no token ends the same way.** After a session read that got 401 the
  client holds no token (`client/bff-client.js`, `session()` and `token()`, read). Its next unsafe
  call was answered `403 csrf_failed` with no navigation (the call that closes the
  `BffClient.session()` row). What that call sends was seen at the cell in section 5's "callback
  path not sent on" front, where the page also has no session: a `GET /bff/session` answered 401,
  then the `POST` with no `X-CSRF-TOKEN`, answered `403 csrf_failed` under `csrf.token`.
- **An unsafe request already at an upstream when the session ends was not run.** The rig's
  control listener has no way to hold an upstream's answer. The echo upstream has a hook a host
  program can set (`Respond`, `src/Platform.Testing/EchoUpstream.cs`, read), so the case is within
  reach of a changed rig; the patch was not extended for it. The table's last row is the nearest
  case run: an unsafe call beside the safe call that starts the sign-in.
- **The dead cookies stay in the browser.** Both are session cookies with no expiry, and no answer
  after the session ended deleted them, until `/bff/login` did.
- **Nothing tells the page.** Until its next request, a page whose session has ended shows no
  change: the socket it holds is the dev server's.

The facts leave these options for whoever decides, none weighed here: say in what an app team reads
that Save after expiry answers `csrf_failed`, and that the SPA re-reads the session on it and calls
`BffClient.login` when there is none; have the reference client read the session on a
`403 csrf_failed` and sign in when it is gone; or change the order in the gateway, which is a
change request to a frozen contract. The first two are reference-level.

## 5. What the front must keep exactly

**The list, each line from a run below.**

| Kept | Why, as observed |
| --- | --- |
| `Host: app1.spa-poc.test:8443`, name and port | Host resolution matches the authority exactly; any other value is `404 not_found` |
| `Origin`, as the browser sent it or left it off | An `Origin` that is not the app's is `403`; one removed breaks only logout, which requires it |
| `Sec-Fetch-Site`, `Sec-Fetch-Mode`, `Sec-Fetch-Dest` | Absent is `403` on every `/bff` and `/api` path |
| The `Cookie` header, once, names untouched | A platform cookie sent twice is `400 invalid_request` |
| Every `Set-Cookie`, attribute for attribute | A changed `Path`, an added `Domain` or a dropped `Secure` makes the browser discard a `__Host-` cookie; the sign-in then fails at the callback |
| The request target, as sent | Not varied here. The gate reads the raw target (`RequestGate.cs`, `PathIsNormal`) |
| `Location` on a redirect, untouched | The front rewrote none; the redirects to the provider and back worked as issued |
| `https` on the front | From a plain-http origin the browser sent no `Sec-Fetch-*` at all |

**Nothing in the cell's configuration knew the front existed.** The front connected where a browser
connects: to the load balancer's stand-in. `ForwardedHeaders:TrustedNetworks` stayed the stand-in's
address, the allowed host suffix and upstreams stayed as the harness sets them, and the registered
callback, built from the host the gateway saw, was the app's own because `Host` was kept. A front
that added `X-Forwarded-For`, `-Port`, `-Proto` and `-Host` (the dev-server proxy's `xfwd`), and one
that forged them (`http`, port 80, another host, another address), each changed no answer: sign-in,
calls and logout ran as in the baseline. Which component did that is partly read: the stand-in
overwrites `X-Forwarded-Proto` and `-Port` and appends to `X-Forwarded-For` as an ALB does
(`tests/Gateway.TestHarness/LoadBalancerTransport.cs`), and the gateway never reads
`X-Forwarded-Host` (`src/Platform.Security/PlatformForwardedHeaders.cs`). A front that reached a
gateway with no load balancer between them was not run.

**TLS from the front to the cell, when the app's name resolves to the workstation.** The front
cannot reach the cell by the app's name, so it is given an address. Executed against a listener
that records the TLS server name:

| Dev-server proxy target | Server name sent | `Host` sent |
| --- | --- | --- |
| `https://127.0.0.1:<port>`, host kept | `app1.spa-poc.test` | `app1.spa-poc.test:8443` |
| `https://localhost:<port>`, host kept | `app1.spa-poc.test` | `app1.spa-poc.test:8443` |
| `https://127.0.0.1:<port>`, `changeOrigin` | none | `127.0.0.1:<port>` |

and against the cell: with certificate checking on and nothing trusted, every reserved path was a
`502` written by the front, `text/plain`, with no line at the gateway; with the cell's certificate
given as the trust root the whole flow ran, the name checked being the app's, not the address.
Precedent, read: `tools/scripts/tunnel.sh` forwards a loopback port (8443 by default, the port in
every registry host) to the proof cell's load balancer and carries TLS end to end, and
`tools/scripts/poc/certs.sh` has the operator's hosts file point the app names at `127.0.0.1` and
issues the wildcard certificate from a local authority. On that workstation a front would want the
same loopback port the tunnel defaults to, and the tunnel has `--local-port` for another.

**The refusal table** (Chromium; `step5.mjs`). "Page" is what the SPA's first `fetch` of
`/bff/session` got, then what the sign-in navigation showed. Chromium's console showed one line per
refused request, "Failed to load resource: the server responded with a status of N", and nothing
that names a cause, in every row.

| Misconfiguration of the front | What reached the cell | Answer | Page | Rule id on the request line |
| --- | --- | --- | --- | --- |
| None (baseline) | all as sent | as section 3 | signs in, calls, logs out | none; `auth.session` and `csrf.token` only where section 4 says |
| Host rewritten to another name | `Host: cell.estate.example` | `404 not_found` | fetch 404; navigation shows the problem body as text | `host.unknown`, no `app_id` |
| Host rewritten to the target's address (`changeOrigin`) | `Host: 127.0.0.1:<port>` | `500` from the rig's stand-in, whose transport sends a request for an address or `localhost` to that address and not to the gateway (`LoadBalancerTransport.IsGatewayUrl`, read); the gateway saw nothing | fetch 500, empty | no line. A rig artefact: what a load balancer and the gateway answer to an address as `Host` was not run. The row above is the same fault with a name |
| Wrong port: the browser on `https://app1.spa-poc.test:<front port>` | `Host` with that port | `404 not_found` | as the first row | `host.unknown` |
| Front without TLS (`http://app1.spa-poc.test:8443`) | no `Sec-Fetch-*` at all | `403 origin_rejected` | fetch 403; navigation shows the problem body | `gate.fetch-site` |
| `Sec-Fetch-*` dropped by the front | none of the three | `403 origin_rejected` | the same | `gate.fetch-site` |
| `Origin` set to the cell's address on every request | that `Origin` | `403 origin_rejected` | the same | `gate.origin` |
| `Origin` removed | no `Origin` | sign-in and calls as the baseline; `POST /bff/logout` `403 origin_rejected` | logout leaves the browser on the problem body at `/bff/logout`, still signed in | `gate.origin`, on the logout only |
| Forwarded headers added (`xfwd`) | the four `X-Forwarded-*` | as the baseline | as the baseline | none |
| Forwarded headers forged | forged values | as the baseline | as the baseline | none |
| `Set-Cookie` path rewritten (`/` to `/app`) | callback with no login-state cookie | `400`, the static page "Sign-in could not be completed" | browser rests on `/signin-oidc`; no cookie stored | `auth.callback` |
| `Domain` added to `Set-Cookie` | the same | the same | the same | `auth.callback` |
| `Secure` dropped from `Set-Cookie` | the same | the same | the same | `auth.callback` |
| `Cookie` sent twice | each platform cookie twice | `400 invalid_request` at the first request that carries one, here the callback | navigation shows the problem body | `gate.cookie-name` |
| Cell certificate checked and not trusted | nothing | `502` from the front | fetch 502, `text/plain` | no line |
| `/signin-oidc` not sent on | no callback | the dev server's document, 200 | "no session" at `/signin-oidc`; login-state cookies left behind | none: no refusal was made |
| `/signout-callback-oidc` not sent on | no sign-out callback | the dev server's document, 200 | signed out, resting on `/signout-callback-oidc` | none |
| Prefix keys | `/bff-client.js` | `401 unauthenticated` | no reference client; console names the MIME type | none (an anonymous asset request carries no rule) |

Read off that table:

- **Three causes share `403 origin_rejected`** (`gate.fetch-site`, `gate.origin`, and by the
  contract `gate.navigation`, not provoked here), and two share `404 not_found` on a `/bff` path
  (`host.unknown`, `path.reserved`). The body is `{status, code}` and the console adds only the
  status. From the developer's seat the path and the code separate a wrong host (everything is
  404, `/healthz` still 200) from a gate refusal (403), but not a missing `Sec-Fetch-Site` from a
  wrong `Origin`.
- **Two faults make no refusal at all**: a callback path left at the dev server, and prefix keys.
  Neither has a rule id to find.
- **The cookie faults surface one step late**, as a failed callback under `auth.callback`, because
  the browser discards the cookie silently; headless Chromium's console said nothing of it.
- **`traceparent`.** The page sent a sampled `traceparent` on a `/bff/session` that was answered
  200 and on an unsafe call that was refused. Each request line carried that trace id (`route=bff`,
  status 200; `route=api`, status 403, `rule=csrf.token`). The line's fields were `ts`, `level`,
  `msg`, `category`, `trace_id`, `span_id`, `cell`, `app_id`, `registry_rev`, `route`, `rule`,
  `session_ref`, `status`, `duration_ms`: no path and no host, so without a trace id a line is
  matched to a request by time and route alone.
  `tests/Gateway.IntegrationTests/Functional/InboundTraceContextTests.cs` pins the gateway's half;
  this run adds only that the dev-server proxy passed the header on.

**The second front shape: a separate reverse proxy ahead of the dev server** (Chromium;
`shapeb.mjs`). nginx ends TLS as the app's host with the front's certificate. One `location`
matches the reserved paths and sends them to the cell by address; `location /` sends everything
else, the upgrade included, to the dev server on plain http. With `Host` kept, the flow of
section 3 ran to the same answers: `401 unauthenticated` first, sign-in landing on path, query and
fragment, the pair stored, a `GET` and an unsafe call at 200, a hot update with the page instance
kept, logout resting on `/` with no cookie. What the shape adds:

| Setting | What reached the cell or the dev server | Result |
| --- | --- | --- |
| `proxy_set_header Host $http_host`; the app's name as the TLS server name | `Host: app1.spa-poc.test:8443` | as section 3 |
| No `Host` line: nginx's default | `Host: host.docker.internal:<port>`, the target's own | `404 not_found` on every reserved path, rule `host.unknown`; the page's first read fails with 404 |
| `proxy_set_header Host $host` | `Host: app1.spa-poc.test`, the port dropped | the same `404 not_found`, `host.unknown` |
| No TLS server name sent to the cell | `Host` kept | as section 3: the rig's stand-in holds one certificate and reads no name. A load balancer that picks a certificate by name was not run |
| The dev server's `allowedHosts` left empty | the document request, `Host` kept | `403` from the dev server, "Blocked request. This host ... is not allowed". On plain http the dev server checks the host; behind its own https it did not (section 1) |
| `Upgrade` and `Connection` not passed in `location /` | the socket's handshake as a plain `GET` | The page loads and signs in. The handshake is answered 200, not 101; the dev server's client then tries the dev server's own address with `wss`, which a plain-http listener cannot answer; no hot update applies. The console names the socket failure |

## 6. The hot-reload socket

- **Executed, three engines.** The dev server's client opened `wss://app1.spa-poc.test:8443/` with
  a `token` query: the page's own host and port, the path `/`. It connected through the routing
  proxy to the front, and a module edit reached the page in each engine with the page instance and
  a typed input kept. Across every hot update the cell's record showed no request. The proxy table
  sends on no upgrade, so nothing of the socket can reach the cell on this shape.
- **The socket is at `/`, not under a path of its own.** A front of the second shape has to send an
  upgrade on the app's root to the dev server; no reserved path is involved.
- **Executed, the upgrade sent to the gateway.** A raw socket to the gateway's own listener, with
  the headers the load balancer adds and a WebSocket handshake (`Connection: Upgrade`,
  `Upgrade: websocket`, key, version, the `vite-hmr` subprotocol, the app's `Origin`,
  `Sec-Fetch-Mode: websocket`):

  | Path | No session | With a session's cookies |
  | --- | --- | --- |
  | `/?token=...` | `401 unauthenticated` | 200, the release's `index.html` |
  | `/@vite/client` | `401 unauthenticated` | 200, the release's `index.html` (the fallback for a path with no extension) |
  | `/hmr` | `401 unauthenticated` | 200, the release's `index.html` |
  | `/assets/app.43eda712.js` | `401 unauthenticated` | 200, the script |

  No answer was a `101` and none carried an `Upgrade` header; each request line read `route=asset`.
  That matches the reading: the gate's asset row takes `GET` and `HEAD` and reads no upgrade header
  (`src/Platform.Security/RequestGate.cs`, the `Row.Asset` case), the asset endpoint serves the key
  (`src/Platform.Hosting/Assets.cs`), and nothing in `src/` calls `UseWebSockets`. The session's
  cookie pair was held in the driver's memory for those four requests and never written.
- **Not run:** an upgrade on an `/api` route, which is another map's question.

## 7. The copied-cookie variant

Run once, in Chromium (`step7.mjs`). A source browser signed in through the front of section 3.
Its cookie pair was read into the driver's memory and handed, in memory, to a second dev server on
plain http whose page is `http://localhost:<port>` and whose proxy table sends `/bff` and `/api` to
the cell. The pair was never printed or written. The page's browser used no routing proxy; the
app's host was mapped to the front by a resolver rule, as the suite's own Chromium maps it.

**Every header the dev-server proxy had to set or fix**, in the order the refusals showed them:

| The dev-server proxy sets | Session read | `GET /api/orders/whoami` | Unsafe call through the reference client | Rule on the request line |
| --- | --- | --- | --- | --- |
| Nothing but the target | 500 from the rig's stand-in, which the page's own `Host: localhost:<port>` reached unchanged; a rig artefact, as in section 5 | 500 | fails with the read | no line |
| `Host`, the app's with its port | `401 unauthenticated` | `401 unauthenticated` | `403 origin_rejected` | `gate.origin` on the unsafe call |
| and `Cookie`, the lifted pair | 200 | 200 | `403 origin_rejected`: the browser's `Origin` is `http://localhost:<port>` | `gate.origin` |
| and `Origin`, the app's, on every request | 200 | 200 | 200, with the `X-CSRF-TOKEN` the page read from the session | none |

- **Three headers, not four.** `Sec-Fetch-Site`, `-Mode` and `-Dest` arrived as the browser wrote
  them. A fetch from the `localhost` page to its own dev server is `same-origin` to the browser,
  and the gateway reads that value as being about the app's origin.
- **The page received the session body**, `csrfToken` included, on an origin that is not the
  app's. The page's browser stored no platform cookie: no answer in those four stages set one.
- **Sign-in from the copied page cannot complete, and it costs the source its session.**
  `BffClient.login` navigated to `/bff/login` on `localhost`; the cell answered 302 to the
  provider, discarding the live session as it does on any `/bff/login`; the provider redirected to
  the registered callback, which is on the app's host, where the browser had no login-state
  cookie: `400`, "Sign-in could not be completed". Afterwards the copied page and the source
  browser both got `401 unauthenticated`. The reference client makes that navigation by itself on
  a `401 unauthenticated`.
- **A logout in the source browser ends the copy.** After the source signed in again, the pair was
  lifted again and the copy answered 200, the source's `POST /bff/logout` left the copied page with
  `401 unauthenticated` on a `GET` and on a session read (`auth.session`). An unsafe call made
  then was `403 csrf_failed` (`csrf.token`), but that call was a plain `fetch` with no
  `X-CSRF-TOKEN`, which is refused the same way while a session lives, so it shows nothing of the
  logout by itself. Expiry was not run for the copy: of the ticket's "a logout or expiry in the
  source browser", the logout is the half that ran.
- **Not run:** a logout made from the copied page; the same variant in Firefox or WebKit; a
  dev-server proxy that sets `Origin` only on unsafe methods.

This is the control run the map's cookie ruling waits for. It states what was answered; whether the
project calls the variant supported is the ticket "A session cookie taken from a browser: the
dev-server proxy and the tool call through a cell, ruled supported or not" (#1887).

## 8. What a test would have to hold

A run by hand shows; it does not prove. For a front to be something the project promises, a test
would have to hold, each as an assertion over what arrived at the cell and what the engine ended
with:

1. Through a listener that answers as the app's host and sends on only the reserved paths, with
   `Host` kept: a cold load makes no document request to the cell, and the first `/bff/session` is
   `401 unauthenticated` with `Sec-Fetch-Site: same-origin`.
2. Sign-in from the dev-served page to a `returnUrl` with a query and a fragment lands on that
   path, query and fragment; the callback request carries both login-state cookies; the engine
   then holds `__Host-spa-session` and, after the first session read, `__Host-spa-csrf`, with the
   contract's attributes.
3. A `GET` on `/api` is 200; an unsafe call with `X-CSRF-TOKEN` is 200 and reaches the cell with
   the app's `Origin`; one without the token is `403 csrf_failed`.
4. `POST /bff/logout` reaches the cell with the app's `Origin`, both cookies are deleted, and the
   browser rests on `/`.
5. With the session removed: a safe call is `401 unauthenticated` and the reference client's
   navigation returns to the same path, query and fragment; an unsafe call is `403 csrf_failed`
   under `csrf.token`, starts no navigation, and reaches no upstream, alone or beside the safe
   call.
6. Each row of the refusal table: the status, the code and the rule id on the request line.
7. A sampled `traceparent` sent by the page through the front is the request line's `trace_id`.
8. No request with an `Upgrade` header reaches the cell while a module is hot-updated; an upgrade
   on a non-API path sent to the gateway is answered as the same `GET` without one.
9. Rows 1 to 4 in Firefox and WebKit as well as Chromium. Today only the deployed fragments drives
   install those two engines (`docs/dependencies.md`), and `contracts/support-statement.md` records
   them as owed; this run does not pay that.

What carries over to an unattended run, as the map's "an app team's end-to-end tests" asks: the
routing proxy and the ignore-certificate-errors context need no machine state; the test provider
needs no form to fill; a real listener, not request interception, is required for the reason
`tests/e2e/Stack/TlsLoadBalancer.cs:20-24` records; Firefox started on this workstation only with
a home directory of its own (section 1).

## 9. What was executed, and what was not done

**Executed on 2026-12-18**, on this workstation, against the hermetic cell and `fixtures/TestIdp`
only. Scripts are in `docs/research/workstation-front-path-split/`.

| What | With | Result |
| --- | --- | --- |
| `dotnet build tests/e2e` in the throwaway worktree, before and after `front-cell.patch` | .NET SDK 10.0.401 | 0 errors |
| The cell kept up through the `front-cell` entry point | `front-cell.patch` | answered on its control listener for every run below; stopped by signal |
| Step 3, front shape A | `step3.mjs`, Chromium, Firefox, WebKit | section 3; no phase failed in any engine |
| Step 4, session removed | `step4.mjs removed`, Chromium | section 4 |
| Step 4, `lifetimeMinutes: 5` waited out | `step4.mjs lifetime`, Chromium | section 4 |
| Step 5, nineteen fronts | `step5.mjs`, Chromium | section 5's refusal table, section 2's probes |
| Step 5, server name and `Host` at re-origination; step 6, the upgrade at the gateway | `step6.mjs` | sections 5 and 6 |
| The dev server's host check and the negotiated protocol; which response headers cross | `extras.mjs`, `headers.mjs` | sections 1 and 3 |
| The second front shape, six settings | `shapeb.mjs`, Chromium, nginx 1.30.7 in a container | section 5 |
| Step 7, the copied-cookie variant | `step7.mjs`, Chromium | section 7 |
| Step 4, an unsafe call beside the safe call that starts the sign-in (second session only) | `step4b.mjs unsafe-first` and `safe-first`, Chromium | section 4 |
| The cookie names the dev server receives on what it serves (second session only) | `modules.mjs`, Chromium, Firefox, WebKit | section 3 |

**Run twice.** A second session checked this finding on 2026-12-18 on the same workstation. It
applied `front-cell.patch` to a clean worktree of `ff37cff6` (`git apply --check` passed), built
`tests/e2e`, started its own cell, made its own key and self-signed certificate, and ran every
script in the table again. With loopback ports, times, trace ids and the dev server's own socket
token set aside, each saved result of the second run equalled the first run's, value for value:
`step3.mjs` in three engines, `step4.mjs removed`, `step4.mjs lifetime` (298 seconds to expiry
where the first run had 299), `step5.mjs` (all nineteen fronts), `step6.mjs`, `step7.mjs` and
`shapeb.mjs` (all six settings). `extras.mjs` and `headers.mjs` were compared by reading. The two
scripts the second session added ran once each. Two runs by hand are still no proof.

**The ticket's closing condition** (sign-in, the cookie pair and logout through a front in three
engines, plus expiry mid-edit in Chromium) was run in full: sections 3 and 4.

**Not done.**

- Of what the ticket lists: an unsafe request held at an upstream while the session ends (step 4's
  "an unsafe request in flight": the rig has no way to hold an upstream's answer; section 4 has
  the nearest case run); expiry seen from the copied-cookie page (step 7 asks for "a logout or
  expiry"; the logout ran); and the `gate.navigation` rule, which no front in the table provoked.
  Steps 4 to 7 and the second front shape ran in Chromium only, as the ticket asks.
- The same flow against the cell with no front, as a control beside section 3.
- A person's own browser, a name that resolves without a routing proxy, a trusted certificate and
  the effect of `Strict-Transport-Security`: the ticket on the app's host on a workstation
  (#1883).
- webpack, the content security policy against a dev-served document, source maps, a base path and
  the build output: the ticket "A bundler's dev server and build output: what Vite and webpack do
  behind another host, under the baseline policy and against the release layout" (#1884).
- A front for an app with fragments, and an upgrade on an `/api` route.
- A front that reaches a gateway with no load balancer between them, and a load balancer that
  selects its certificate by TLS server name.
- In the copied-cookie variant: a logout made from the copied page, Firefox or WebKit, and a
  dev-server proxy that sets `Origin` only on unsafe methods.
- Anything against a cell in AWS, and anything against PingFederate.

## 10. What was read

Read on 2026-12-18 at `ff37cff6`, not executed unless section 9 says so:

- `contracts/http-contract.md` (endpoints, reserved paths, cookies, errors), `contracts/pipeline.md`,
  `contracts/request-gate.md`, `contracts/telemetry.md` (log fields).
- `src/Platform.Hosting/HostResolution.cs`, `src/Platform.Hosting/Assets.cs` (header and the asset
  rule), `src/Platform.Security/RequestGate.cs`, `src/Platform.Security/PlatformAntiforgery.cs`,
  `src/Platform.Security/PlatformForwardedHeaders.cs`, `src/Platform.Identity/OidcOptionsSetup.cs`
  (callback path, login-state cookie names), `src/Platform.Identity/Bff.cs` (`ReturnUrl`: one value,
  one leading `/` not followed by `/` or `\`, no backslash or control character, else `/`),
  `src/Platform.Abstractions/ISessionStore.cs`.
- `client/bff-client.js`.
- `tests/e2e/README.md`, `tests/e2e/Program.cs`, `tests/e2e/Stack/` (`TlsLoadBalancer`, `LocalStack`,
  `FragmentsBrowsers` with `RoutingProxy`, `Chromium`), `tests/Gateway.TestHarness/`
  (`GatewayHarness`, `GatewayHarnessOptions`, `LoadBalancerTransport`, `FixtureFiles`,
  `SwitchableSessionStore`), `tests/Gateway.IntegrationTests/Functional/InboundTraceContextTests.cs`,
  `tests/Platform.Security.Tests/AntiforgeryTests.cs` (lines 80-81), `fixtures/apps/app1.json`,
  `fixtures/spa/app1/index.html`.
- `docs/dependencies.md` (the Playwright browsers row) and `contracts/support-statement.md` (the
  Browsers row).
- `tools/scripts/tunnel.sh` and `tools/scripts/poc/certs.sh` (headers and the `verify` command), as
  precedent only: neither was run.
- `docs/research/development-run-what-exists.md` on `research/development-run-what-exists`
  (2026-11-17), sections 2 and 8.
- `src/Platform.Identity/ShellGate.cs` (the paths it leaves ungated, `/api` among them) and
  `contracts/pipeline.md` stages 8 to 10, for the order behind section 4's `403 csrf_failed`
  (second session).
- The map #1881 and the ticket #1882, on 2026-12-18.
- Of the dev server: the dev-server proxy's behaviour was observed, not read from its documentation;
  the option names used (`server.https`, `server.proxy`, `server.allowedHosts`, `changeOrigin`,
  `secure`, `xfwd`, `headers`, `cookiePathRewrite`, `configure`) are in `lib.mjs` and `step5.mjs`.
  Two points were read in the installed package, Vite 8.4.4, on 2026-12-18 (second session):
  `createProxyContextMatcher` in `dist/node/chunks/node.js` (a key starting with `^` is a regular
  expression, any other a `startsWith` test), and the comment on `allowedHosts` in
  `dist/node/index.d.ts` ("When using HTTPS, this check is skipped"), which is what section 1 and
  the second front shape saw.
- nginx's documentation was not read: that its default `Host` to a target is the target's own
  name, and that `$host` carries no port, are as observed in section 5.
