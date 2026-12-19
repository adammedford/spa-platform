# A workstation front under a trusted certificate: the joined run, with both TLS connections verified

- **Ticket:** #1899, "A workstation front under a trusted certificate: the app's own host, a front
  and the hermetic cell joined in one run, with both TLS connections verified, in Chromium, Firefox
  and WebKit", on the map #1881, "Wayfinder: workstation loops, an adopter's app developer and API
  owner working on a workstation against an app the gateway serves".
- **Date:** 2026-12-18 on the workstation for the first session's runs, and the night of 2026-12-18
  to 19 for the second session's. The container's clock is UTC and the saved results are stamped
  2026-12-19, 06:08 to 06:12 UTC.
- **Branch:** `research/workstation-front-trusted-certificate`, never merged.
- **Method:** run by hand, in Linux containers only, on one workstation (Docker 29.9.1,
  linux/arm64). One container (Ubuntu 24.04.4, node 24.20.0, .NET SDK 10.0.403, OpenSSL 3.0.13)
  holds the hermetic cell with `fixtures/TestIdp`, built from a clean export of `ff37cff6`
  (origin/main on 2026-12-18) with one patch applied; a dev server as the front (Vite 8.4.4, whose
  dev-server proxy is `http-proxy-3` 1.23.3); and Playwright 1.63.0's own builds of Chromium
  153.0.8010.12, Firefox 155.0 and WebKit 26.6, headless, each on a profile directory of its own.
  The rig is in `docs/research/workstation-front-trusted-certificate/` beside this file, with what
  each script saved under `results/`. It starts from the two rigs the ticket names: the entry point
  that keeps the hermetic cell up (`research/workstation-front-path-split`, "the front finding"
  below) and the authorities, leaves and trusted container
  (`research/app-host-on-a-workstation`, "the host finding"). Sections 10 and 12 give every change
  the rig took and separate what was executed from what was read. **Every observation here is a
  Linux-container observation of Playwright's builds.** Nothing is said of macOS, Windows, Safari,
  Chrome or a release Firefox. **A second session re-ran the rig** the same night, from a clean
  worktree and following the rig's README alone: `build.sh`, then `all.sh` from containers made
  afresh, twice. Its first run used the first session's scripts unchanged and agreed with that
  session's saved results once ports, times and profile names were set aside (section 12 gives the
  two things that differed). It then corrected this finding where a claim outran the run: item 8
  now says why the login-state cookies' values could not be searched for and what stands in that
  search's place, states the search's limit, and replaces "nothing else wrote a file" with a list;
  six sentences that spoke for more than was run are narrowed; two readings stated as fact are
  marked as read. It added to the rig: the length of a login-state cookie's value is recorded and
  the whole cookie pair is searched for beside the tail of its name; the search reads the rest of
  the container user's home directory; and `written.mjs` lists what the container wrote. Section
  12 names each correction. **The saved results are the second session's last run**, made with the
  rig as committed. **Limits:** one
  workstation; four full runs in all, two by each session; both ends of each TLS connection are
  loopback addresses of one container; the identity provider is the test one, which shows no page.
  **Not done, and why:** no AWS call, no credential step and no read
  of a deployed cell (the `aws-mcp` connector failed to connect, and the ticket rules them out);
  nothing against PingFederate; no write to the macOS keychain, to any trust store of the
  workstation or to its hosts file, and no published port; no request interception (every request
  went to a real listener). Every record holds header names, cookie names with their random tail
  cut, statuses, codes and outcomes, never a cookie, token, authorization code or state value.
- **A run made this way is never proof for a gate.** No gate, test id or review record may cite
  it, and it decides nothing. Section 11 names the observations a test would have to hold.

## Answer in brief

Items 1 to 8 are the ticket's, in its order. Each is **shown**, in all three engines unless the
entry says otherwise, and each entry names what it leaves **not run**. One part of item 8 was
**not run**: a search for the login-state cookies' values, which are one character each; the
entry says what stands in its place. Item 8 is also the one whose answer is not "nothing found".

1. **Certificate verification on both TLS connections: shown.** No certificate error was ignored
   on either. Each engine loaded `https://app1.spa-poc.test:8443` from the front with the authority
   that issued the front's leaf in a store it reads; in a container with no store written, the same
   request failed in every engine and the dev server received no request at all.
   The front sent the reserved paths on to the cell with verification on and the authority that
   issued the cell's certificate as its only trust root; with no trust root, or with the wrong one,
   every reserved path was a `502` written by the front and the cell received no request. The four
   things the ticket asks to be recorded separately are in section 1.
2. **Chromium, Firefox and WebKit: shown.** Every numbered item ran in each of the three,
   Playwright's Linux builds. The one part with no engine in it is the front's side of item 1, the
   table of the hop to the cell, where a Node client stood in for the browser.
3. **A cold load with no session, through sign-in, logout and a second sign-in: shown.** No
   step failed, and the statuses, codes, cookies and `Set-Cookie` attributes at the cell were the
   same in the three engines. The cookies carried the attributes `contracts/http-contract.md`
   gives them (`:192-196`); the contract's other rows were not read against the run.
4. **A safe call and an unsafe call on `/api`: shown.** `GET` 200; `POST` and `PUT` with the token
   200, reaching the cell with the app's `Origin`; a `POST` without the token `403 csrf_failed`.
   The same after the second sign-in.
5. **Hot reload: shown.** The hot-reload socket was `wss` on the app's host and port, under the
   same verified certificate; a module edit reached the page with the page instance and a typed
   input kept, after each sign-in; the cell saw no request during an update.
6. **The `Strict-Transport-Security` entry across a restart, and a replaced certificate:
   shown.** The entry was made by the first answer of the gateway's that crossed the front, the
   `401` to the page's session read; the dev-served document carried no such header. It was still
   there after the engine was closed and started again on the same profile directory, in all three
   engines; the session and antiforgery cookies were not. A leaf replaced by another under the same
   authority loaded. A leaf from an authority no store held, and an expired leaf, did not load, and
   on the kept profile Chromium and Firefox offered no way past the error, where a fresh profile
   offered one. WebKit failed the navigation either way and showed no page of its own. The app
   loaded again in the kept profile as soon as the certificate was valid for that engine's store.
7. **A control with no front: feasible, and shown.** With the container's hosts-file line moved
   to the cell's address and no dev server running, each engine went through the same steps under
   the same stores. For the calls both arms make the same way, and for the logout, the cell
   received the same request and gave the same answer in both arms; the one request header that
   arrived only through the front was `Connection`. Two things differed and neither is the front
   altering a request: how a sign-in was started changed `Sec-Fetch-Site` on the callback, and
   after logout the front rested signed out where the gateway alone signed in again (section 7).
8. **The workstation side's logs: nothing found at the dev server's default logging; the
   authorization code and the state value found with its debug logging on, and found at the default
   level when the hop to the cell fails; the login-state cookies' values not run.** Searched for,
   while the driver still held them: the session and antiforgery cookie values, the antiforgery
   request token, the random tails of the login-state cookies' names, the authorization code, the
   state value and every other parameter of the sign-in and sign-out redirects. **Not run: a
   search for the values of the login-state cookies**, which the ticket names. The rig recorded
   one distinct value per kind across the three engines, one character long, and read in the
   framework it is a constant; a search for one character says nothing. In its place: the tail of
   each cookie's name was searched for, which is the part that varies; the whole pair, name and
   value, was searched for too, though that can find nothing the tail search does not; and no
   dev-server log holds a line that names a platform cookie at all (answer 15). At the default
   level nothing searched for was in the dev server's log or in any other file the search read:
   the dev server's working files, npm's logs, the rest of the container user's home directory,
   the container's temporary directory, the rig's saved results and the cell's standard output.
   With `DEBUG=vite:*` the dev server's log held the code and the state of each callback and the
   state of each sign-out callback, on its `vite:proxy` and `vite:time` lines, and no cookie value,
   cookie pair or token. And at the default level, a request the front could not send on had its
   whole query written to the log: a callback-shaped request with made-up values showed it.
   **Limits:** the search matches a whole value byte for byte, as written and percent-encoded or
   decoded, so a value cut short, compressed or re-encoded would not be found; and only the four
   runs of `flow.mjs` collect values, so what `control.mjs` and `hsts.mjs` left behind was listed
   and counted, not searched (section 8).

Further, found on the way:

9. **Nothing observed is at odds with the name decision's root answer** (1889-Q3, the worked
   recipe written for the app's own registry host). One observation bears on the wording of an
   answer that hangs off it, 1889-Q7's "makes it valid again or starts a new profile": in this run
   a new profile never loaded the app while the certificate was still not valid, and a valid
   certificate always loaded it in the kept profile (section 6). That is reported, not decided.
10. **The current gateway accepted requests through the tested front when the relevant request
    properties were preserved**, under a trusted certificate as it had with certificate errors
    ignored. Nothing in the cell's configuration names the front. This says nothing about what a
    later gateway does, which is the ticket on the front as a reference (#1890).
11. **The two other ways of pointing the name gave the same answers.** The joined run was repeated
    with the hosts-file line removed and the name pointed by a browser proxy setting (three
    engines) and by Chromium's resolver rule (Chromium), with no phase failing (section 9).
12. **The dev server received both platform cookies**, as the front finding saw with certificate
    errors ignored: after sign-in the requests it served itself carried `__Host-spa-session` and
    `__Host-spa-csrf` (section 9).
13. **The engines' own profile directories held the callback parameters**: Chromium's history and
    cache and Firefox's history and cache held the code, the state, the nonce, the code challenge
    and the sign-out request's `id_token_hint`. A profile is a browser's store and not a log, so
    this is outside what item 8 asks; no cookie value and no antiforgery token was found in any
    profile (section 8).
14. **The hermetic cell ran inside a Linux container**, which neither of the two rigs this one
    starts from had done (the front finding ran it on macOS; the host finding ran no cell). It took
    the .NET SDK beside Playwright's image and nothing else (section 10).
15. **What the container wrote was listed, and no dev-server log named a cookie.** From the cell's
    start to the end of a full run the container wrote 2,305 files, nine in ten of them in the
    engines' profile directories. None of the 22 dev-server logs the scripts left, the one with
    debug logging among them, held a line with the text `__Host-spa-` or `cookie` (section 8).

## 1. Certificate verification on both TLS connections

**The connections.** Two TLS connections exist in the shape, and both were verified:

```
engine --TLS 1--> the front (dev server), 127.0.0.1:8443, leaf "rig front leaf 1" for app1.spa-poc.test, issued by the `front` authority
                    front --TLS 2--> the cell's load-balancer stand-in, 127.0.0.2:8443, leaf for *.spa-poc.test, issued by the `estate` authority
```

Everything else in the rig is plain http on loopback and is the hermetic cell's own: the engine to
the test identity provider (`http://127.0.0.1:<port>`, which ADR-0042 admits for an issuer), the
stand-in to the gateway, the gateway to the provider and to the upstreams. No TLS runs there, so
"both" is exact.

**The engine verifies the front's certificate (executed, three engines).** Three throwaway
authorities were made inside the container, each key deleted as soon as its leaves were signed
(`make-certs.sh`). The `front` and `estate` authorities were written to the three stores the host
finding found the engines to read in a Linux container: the distribution's bundle, the user's NSS
database, and a Firefox profile's own `cert9.db`. No context was given `ignoreHTTPSErrors`;
`lib.mjs` refuses the option.

| | Chromium 153 | Firefox 155 | WebKit 26.6 |
| --- | --- | --- | --- |
| Stores written: the document at `https://app1.spa-poc.test:8443/` | 200 | 200 | 200 |
| The certificate the engine reports for that response | subject "rig front leaf 1", issuer "rig throwaway authority (front)", TLS 1.3 | the same | subject "rig front leaf 1", TLS 1.3; Playwright's WebKit reports no issuer |
| No store written (`notrust.mjs`, a second container): the same navigation | fails, `net::ERR_CERT_AUTHORITY_INVALID` | fails, `SEC_ERROR_UNKNOWN_ISSUER` | fails, "Unacceptable TLS certificate" |
| What its error page offers, no store written | overridable, proceed link shown | exception button shown | no page of its own |
| Requests the dev server received, no store written | 0 | 0 | 0 |
| The store that was changed, one per engine and no other, before a leaf from a third authority loaded (section 6, step E) | the user's NSS database | the profile's own `cert9.db` | the distribution's bundle |

The hot-reload socket is `wss` on the same host and port (section 5), so it rides the same
verification. Further rows in which an engine refused a certificate are in section 6.

**The front verifies the cell's certificate (executed).** The front is the dev server as an SPA
author would write it, a configuration file (`front/vite.config.mjs`), started with the `vite`
command. Its hop to the cell is four separate things:

| | In this run | How it is set |
| --- | --- | --- |
| The address it connects to | `cell.rig.internal:8443`, the container's hosts-file name for `127.0.0.2`, where the stand-in listens on the registry host's own port. The cell's certificate does not carry that name | The `target` of each entry in the dev-server proxy's table |
| The TLS server name it sends | `app1.spa-poc.test` | Not set anywhere in the configuration. With `changeOrigin` off the dev-server proxy keeps the browser's `Host`, and Node's HTTP agent takes the server name from the `Host` header when none is given (read: `calculateServerName` in Node's `lib/_http_agent.js`) |
| What it verifies the certificate against | The `estate` authority's certificate and nothing else, and the name it checks is the server name above, which the leaf's `*.spa-poc.test` matches | `secure: true`, and the authority's PEM as the target's `ca`. Node's documentation says a given `ca` replaces the default list "completely" |
| The `Host` it sends | `app1.spa-poc.test:8443`, the browser's own | `changeOrigin: false` |

Each was seen from the other end. The stand-in reports the server name of every connection it is
offered, whether or not the client goes on to accept the certificate, and the `Host` of every
request it receives (`tlshop.mjs`, one setting changed per row, one request through the front by a
Node client that itself verifies the front's certificate):

| The hop's setting | Server name the stand-in was offered | Requests it received, with `Host` | What the client got | The dev server's own words |
| --- | --- | --- | --- | --- |
| As the rig runs it: target by name, `Host` kept, `ca` the `estate` authority | `app1.spa-poc.test` | 1, `app1.spa-poc.test:8443` | `401 unauthenticated`, the gateway's | none |
| Target by address, `https://127.0.0.2:8443` | `app1.spa-poc.test` | 1, `app1.spa-poc.test:8443` | `401 unauthenticated` | none |
| No `ca`: Node's bundled roots | `app1.spa-poc.test` | 0 | `502`, `text/plain`, empty | "http proxy error: /bff/session", "unable to verify the first certificate" |
| `ca` set to the `front` authority, which did not issue the cell's certificate | `app1.spa-poc.test` | 0 | `502` | the same |
| No `ca` in the configuration; the `estate` authority named in `NODE_EXTRA_CA_CERTS` for the dev server's process | `app1.spa-poc.test` | 1, `app1.spa-poc.test:8443` | `401 unauthenticated` | none |
| `changeOrigin` on, `ca` the `estate` authority | `cell.rig.internal` | 0 | `502` | `ERR_TLS_CERT_ALTNAME_INVALID`: the target's name "is not in the cert's altnames: DNS:*.spa-poc.test" |

Read off the table:

- **The hop fails closed.** Without the right trust root the front answered every reserved path
  itself with a `502` and nothing reached the gateway. No row passed with verification off, because
  no script turns it off (`check-results.sh` lists the places that could).
- **The server name and the name checked follow `Host`, not the address.** The target was a name
  the certificate does not carry, and an address, and both passed, because the name sent and
  checked was the app's. Turning `changeOrigin` on moved both the server name and `Host` to the
  target's, and the check then failed on the name before any request was sent.
- **Two ways of giving the trust root both worked**: the target's `ca`, which confines it to this
  hop and replaces the default roots, and `NODE_EXTRA_CA_CERTS`, which adds it for the whole
  process.
- **In the joined run itself** (`flow.mjs`), in each engine, the only server name the stand-in was
  offered was `app1.spa-poc.test`, and every request it received had `Host: app1.spa-poc.test:8443`.

**Not shown here.** The stand-in presents one certificate whatever name it is offered, so what a
load balancer that selects its certificate by server name does with a front was not run. The
cell's leaf key sat in the same container as the front, in a directory the front and the engines
were not given; a cell on another machine was not run.

## 2. Chromium, Firefox and WebKit

Playwright 1.63.0's Linux builds, headless, in one Ubuntu 24.04 container on linux/arm64: Chromium
153.0.8010.12 (launched with `channel: "chromium"`, the full browser in its new headless mode, as
the host finding did), Firefox 155.0 and WebKit 26.6. Each ran on a profile directory
(`launchPersistentContext`), so that closing the context ends the engine and opening the directory
again is a restart with the same profile.

| Script | Item | Chromium | Firefox | WebKit |
| --- | --- | --- | --- | --- |
| `notrust.mjs` | 1 | ran | ran | ran |
| `flow.mjs`, hosts-file line | 1, 3, 4, 5, 8 | ran, no phase failed | ran, no phase failed | ran, no phase failed |
| `flow.mjs`, `DEBUG=vite:*` | 8 | ran | ran | ran |
| `flow.mjs`, browser proxy setting | further | ran | ran | ran |
| `flow.mjs`, Chromium's resolver rule | further | ran | not applicable | not applicable |
| `control.mjs` | 7 | ran | ran | ran |
| `hsts.mjs` | 6 | ran, no step failed | ran, no step failed | ran, no step failed |

`tlshop.mjs` (item 1, the front's side), `compare.mjs` and `written.mjs` (item 8, the list of what
was written) run no engine. Where the engines
differed, the section says so; where it says nothing, the three records were equal once ports and
times are set aside.

## 3. A cold load with no session, through sign-in, logout and a second sign-in

Each engine ran `flow.mjs` on a fresh profile. The engine reached the app by the container's
hosts-file line, `127.0.0.1`, where the dev server listened on 8443. "At the cell" is the
stand-in's record of what arrived after the front. The three engines gave the same rows except
where marked.

| Step | Observation |
| --- | --- |
| Cold load of `/`, no session | 200 from the dev server; the document's header names were `cache-control`, `content-type`, `date`, `etag`, `vary` (Firefox adds its own `x-firefox-spdy`): none of the gateway's. The cell saw one request, the page's `GET /bff/session`: `401 unauthenticated`, `Sec-Fetch-Site: same-origin`, mode `cors`, dest `empty`, no cookie. The engine held no cookie |
| Sign-in, started by the page (`BffClient.login`) with a `returnUrl` carrying a query and a fragment | At the cell: `GET /bff/login` 302 to the provider, setting `__Host-spa-nonce.*` and `__Host-spa-corr.*` (`secure; samesite=lax; httponly; path=/`, with an expiry). The callback `GET /signin-oidc` arrived with both login-state cookies and `Sec-Fetch-Site: cross-site`, was answered 302 to the `returnUrl`, deleted both and set `__Host-spa-session`. The browser landed on `/orders/42?tab=notes#line-3`, served by the dev server; the page's first session read was 200 and set `__Host-spa-csrf` |
| The pair as the engine stored it | `__Host-spa-session`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, host-only on `app1.spa-poc.test`, no expiry. `__Host-spa-csrf`: the same with `SameSite=Strict` |
| Logout, `POST /bff/logout` by the reference client | At the cell: `Origin` the app's, `same-origin`/`navigate`/`document`, both cookies; 302 to the provider's end-session endpoint, deleting both cookies. Then `GET /signout-callback-oidc` 302 to `/`. The browser rested on `/`, served by the dev server; the engine held no cookie; the page's session read was `401 unauthenticated` |
| Second sign-in, from that signed-out page | As the first: `/bff/login` 302, the provider, the callback with both login-state cookies, landing on `/again?x=1`, the pair stored anew |
| A last logout | As the first: no cookie left |

- **What the engines report of themselves differs, and the cell's record does not.** Firefox's
  Playwright reports no `Sec-Fetch-*` on the hops of a redirect chain after the first, and WebKit's
  reports no `Cookie` header on the callback request. At the cell the callback carried both
  login-state cookies and `cross-site`/`navigate`/`document` in all three. The rows above are the
  cell's.
- **Console.** Chromium and WebKit wrote one "Failed to load resource" line per refused fetch
  (the 401s and the 403s), and Chromium one more for a 404, a `/favicon.ico` the dev server does
  not have. Firefox wrote none for those and one warning that `127.0.0.1` "has been classified as a bounce
  tracker", which is the test provider on an address. WebKit's Playwright reported "Frame load
  interrupted" for `/bff/login` and `/bff/logout`, the navigations that left the page.
- **Not repeated from the front finding:** a second sign-in over a live session (this ticket asks
  for one after logout), a session that ends mid-edit, and the table of fronts that are set up
  wrongly. Those ran there with certificate errors ignored and were not run again under trust.

## 4. A safe call and an unsafe call on `/api`

After each sign-in, in each engine, through the reference client, and again as plain `fetch` calls
the control arm makes the same way (`probe()`):

| Call | Answer | At the cell |
| --- | --- | --- |
| `GET /api/orders/whoami` | 200 | `same-origin`/`cors`/`empty`, both cookies, no `Origin` |
| `POST /api/echo/...` and `PUT /api/echo/...` with the token | 200 | `Origin: https://app1.spa-poc.test:8443`, `X-CSRF-TOKEN` present, both cookies |
| `POST /api/echo/...` without the token | `403 csrf_failed` | the same headers less the token |

The session read before them was 200, and its body's member names were `email`, `expiresAt`,
`fragments`, `name`, `sub` as the page saw them (the reference client keeps the token to itself).
A `GET` with a random query value (`rigcanary=...`), sent to see whether any log records the URLs
sent on, was 200 (section 8).

## 5. Hot reload

- **The socket.** The dev server's client opened `wss://app1.spa-poc.test:8443/` with a `token`
  query: the page's own host and port, so the same listener, the same leaf and the same
  verification as the document. It received frames in each engine and reported no socket error.
- **The update.** With text typed into an input and never submitted, `spa/src/label.js` was
  rewritten in the dev server's root. In each engine the new label reached the page, the page
  instance was the same one (a value set at first load was unchanged) and the typed input was
  kept.
- **The cell saw nothing**: no request arrived at the stand-in during an update.
- **Twice per engine**: after the first sign-in and after the second, each on the page that
  sign-in had loaded.

## 6. The `Strict-Transport-Security` entry across a restart, and a replaced certificate

`hsts.mjs`, per engine, on one profile directory P, with a plain-http listener of the rig's on
another port of the app's host (7080) that records what reaches it. The header is the gateway's
own, `Strict-Transport-Security: max-age=31536000` (`src/Platform.Security/SecurityHeaders.cs:57`),
arriving through the front.

**Which answer made the entry.** On the first cold load, with no session, the engine received
seven answers under the app's host. The six the dev server served (the document, the reference
client, the modules) had no `Strict-Transport-Security`. The seventh, `401` to the page's own
`GET /bff/session`, had `max-age=31536000`, and was the only request the cell saw. So the entry
exists from the first page load, before any sign-in, made by the answer to a `fetch`.

| Step | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| A1. Before any https: plain http to port 7080 of the name | reached the plain listener, 200 | the same | the same |
| A2. Before any https: plain http to the front's own port | fails (`ERR_EMPTY_RESPONSE`) | fails (`NS_ERROR_NET_RESET`) | fails ("Connection terminated unexpectedly") |
| A4. After the one cold load: plain http to port 7080 | sent as https, fails against the plain listener (`ERR_SSL_PROTOCOL_ERROR`); nothing arrived | the same (`SSL_ERROR_UNKNOWN`) | the same ("An unexpected TLS packet was received") |
| A5. After it: plain http to the front's own port | lands on `https://app1.spa-poc.test:8443/`, document answered | the same | the same |
| A6. Sign-in | the engine holds both cookies, each with no expiry | the same | the same |
| B1. The engine closed and started again on P: cookies it holds | none | none | none |
| B2. After the restart: plain http to port 7080 | sent as https, fails; nothing arrived | the same | the same |
| B3. After the restart: plain http to the front's own port | lands on https, document answered | the same | the same |
| B4. After the restart: the app, and its first session read | loads; "no session" | the same | the same |
| C. The leaf replaced by another under the same authority, P | loads; the engine reports "rig front leaf 2" | the same | the same |
| D1. The leaf replaced by one from an authority no store holds, P (entry present) | fails, `ERR_CERT_AUTHORITY_INVALID`; **not overridable, no proceed link** | fails, `SEC_ERROR_UNKNOWN_ISSUER`; page marked `badStsCert`, **no exception button** | fails, "Unacceptable TLS certificate"; no page of its own |
| D2. The same certificate, a fresh profile (no entry) | fails; overridable, proceed link shown | fails; exception button shown | fails; no page of its own |
| E1. That authority added to the store the engine reads, P | loads; "rig front leaf other" | the same | the same |
| E2. The authority removed again, P | as D1 | as D1 | as D1 |
| F1. The leaf replaced by an expired one under the trusted authority, P (entry present) | fails, `ERR_CERT_DATE_INVALID`; **not overridable, no proceed link** | fails, `SEC_ERROR_EXPIRED_CERTIFICATE`; `badStsCert`, **no exception button** | fails, "Unacceptable TLS certificate"; no page of its own |
| F2. The same certificate, a fresh profile (no entry) | fails; overridable, proceed link shown | fails; exception button shown | fails; no page of its own |
| G. The first leaf again, P | loads | loads | loads |

"Document answered" and "loads" mean the dev server answered the document 200, or 304 where the
engine revalidated a copy it had cached (Firefox from A5 on, WebKit from C on). Either way the
request was made over https to the front and answered by it.

Read off it:

- **The entry persisted across the restart in all three engines** (B2, B3), and it reached
  another port of the name: plain http to port 7080, the one other port tried, was sent as https to
  that port and never reached the plain listener.
- **The cookies did not persist**: both are session cookies, and a restarted engine held neither.
  In this run a restarted engine came back with the entry and with no session, so its next load
  read "no session". A person's browser set to restore its session was not run.
- **A replaced certificate meets one of three things.** A new leaf under an authority the store
  already holds loads with nothing else done (C). A leaf the engine does not accept, by its issuer
  (D1) or by its dates (F1), does not load, and with the entry present Chromium and Firefox offer
  no way on. It loads again when the certificate becomes valid for that engine: the authority
  added to the store the engine reads (E1), or a valid leaf put back (G).
- **A fresh profile, by itself, did not load the app under a certificate that was still not
  valid** (D2, F2). What a fresh profile changed is that Chromium and Firefox again offered to pass
  the error by hand, which the name decision records as a way the recipe does not rest on
  (1889-Q5). In every row where the app loaded in this section it loaded in the kept profile P.
  This is the observation answer 9 refers to: 1889-Q7 says that when a certificate is replaced
  "the SPA author makes it valid again or starts a new profile". The run agrees with the first
  half. Of the second half it shows only that a new profile has no entry; the host finding's rows
  for a fresh profile said the same and no more. A new Firefox profile also starts without the
  authority unless it is given it: in this rig every new Firefox profile is a copy of a seeded
  one.
- **WebKit never showed a page of its own** and offered nothing in either profile, with or
  without the entry. Whether its entry changes anything a person sees was not shown by this rig.

Not run: `max-age=0` (the gateway never sends it), each browser's own control for removing an
entry, the HTTP cache and service workers across a front and a deployed app, and a profile a
person makes in an installed browser.

## 7. The control with no front

**Feasible, and run** (`control.mjs`, `compare.mjs`). The stand-in listens on the registry host's
own port at `127.0.0.2`, so the control is the same container with one line of its hosts file
moved from `127.0.0.1` to `127.0.0.2`, no dev server listening, and the same three stores. Each
engine then verified the cell's own leaf ("rig cell leaf", issued by "rig throwaway authority
(estate)", TLS 1.3; Playwright's WebKit reports the subject and no issuer) and the stand-in was
offered the server name `app1.spa-poc.test`.

The page is another page: with no front the engine gets app1's release as the gateway serves it
(`fixtures/spa/app1`), not the dev server's document. So the steps the page takes by itself
differ, and the comparison is made on what both arms do the same way.

| Compared at the cell, front arm beside control arm | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| `GET /bff/session`, `GET /api/orders/whoami`, `POST /api/echo/probe` with the token, the same without it; after each sign-in (8 requests) | same request as received, same answer | same | same |
| `POST /bff/logout` and `GET /signout-callback-oidc` | same | same | same |
| Request header names that arrived only through the front, on those ten | `connection` | `connection` | `connection` |
| Request header names that arrived only with no front, on those ten | none | none | none |
| The cookies the engine held after sign-in, attribute for attribute | same | same | same |

"Same" covers the status, the code, `Host`, the three `Sec-Fetch-*` values, `Origin`, whether
`X-CSRF-TOKEN` was present, the cookie names, the response header names, each `Set-Cookie` line's
attributes and the `Strict-Transport-Security` value. `Connection` is the dev-server proxy's own
hop header on its connection to the stand-in (read, not shown: the bundled `http-proxy-3` sets
`connection: close` on a request it sends on with no agent, `vite/dist/node/chunks/node.js:20602`).

What differed between the arms:

- **`Sec-Fetch-Site` on the callback follows how the sign-in was started.** In the front arm both
  sign-ins were started by the page, and the callback arrived `cross-site`. In the control arm the
  first sign-in was started by the driver's own navigation, as a typed address is, and its
  callback arrived `none`, in all three engines. The control arm's second sign-in is the end of the
  chain the page's logout form started, and its callback arrived `cross-site` in Chromium and
  WebKit, equal to the front arm's, and `none` in Firefox. Both values were answered 302 with the
  session set. Beside it, on the callback only: WebKit sent `upgrade-insecure-requests` on the
  page-started one and not on the driver-started one, and Chromium sent `cache-control` on the
  control arm's second.
- **After logout the front rests signed out and the gateway alone does not.** Through the front,
  the return to `/` after sign-out is answered by the dev server, with no session and no cookie,
  and the page reads `401 unauthenticated`. With no front the same return has no session either, so
  the gateway challenges it (`src/Platform.Identity/ShellGate.cs`, a session before any asset),
  the test provider approves at once, and the browser is signed in again: both cookies are back
  and the browser never rests signed out. With a provider that shows a page, the browser would
  rest there; that was not run.
- **The document.** With no front the document carried the gateway's response headers,
  `Content-Security-Policy` and `Strict-Transport-Security` among them. Through the front the
  document carried none of them (section 3), as the front finding recorded.

So in this run, on the ten requests compared and in the fields listed under "Same" above, what
the cell received through the front differed from what it received with no front by one hop
header, and its answers were the same. Header values other than those listed, bodies and the
order of headers were not compared. Nothing in the cell's configuration named the
front: `ForwardedHeaders:TrustedNetworks`, the allowed host suffix and the upstreams are the
harness's own in both arms.

## 8. What the workstation side's logs held

**What was searched for.** The driver (`flow.mjs`, with `Needles` in `lib.mjs`) collects, in its
own memory, every value of these kinds that the run produced, from the requests the engine made,
the engine's cookie jar and the session read's answer. Per run of three engines:

| Kind | Values looked for |
| --- | --- |
| `__Host-spa-session` cookie value | 6 (two sign-ins per engine) |
| `__Host-spa-csrf` cookie value | 6 |
| The antiforgery request token, from the session body and from the `X-CSRF-TOKEN` header | 21 and 12 |
| The random tail of each `__Host-spa-corr.*` and `__Host-spa-nonce.*` cookie name | 6 and 6 |
| Each of those cookies as a whole pair, name and value, as a `Cookie` or `Set-Cookie` header carries it | 6 and 6. A pair contains the tail of its name, so this search can find nothing the row above does not |
| The value of those two cookies alone | **not run**: 1 distinct value of each kind across the six cookies and the three engines, 1 character long, under the search's floor of eight characters |
| `code` and `state` on `/signin-oidc` | 6 and 6 |
| `state`, `nonce` and `code_challenge` on the provider's authorize request | 6 each |
| `id_token_hint` and `state` on the provider's end-session request, and `state` on `/signout-callback-oidc` | 6 each |
| Three lines of the front leaf's private key, from the part of its body past the modulus | 3 |

Each value was looked for as written, percent-encoded and percent-decoded, in every file under
each place below, after the dev server had stopped and before the driver exited. The search
reports found or not found and the file's name; it never prints a value. So that "not found"
means something, three strings that should be found somewhere were searched for as well: the text
the dev server prints for a hot update, the cookie name `__Host-spa-session`, and the random query
value of section 4.

**The login-state cookies' values: not run.** The ticket names them, and no search for them was
made, because a search for one character says nothing. What the run can say: the value is one
character and the same in every cookie of its kind (recorded as a count and a length, never the
value); read in ASP.NET Core 10.0.0, the handler writes a constant there (`CorrelationMarker`,
`RemoteAuthenticationHandler.cs:22,240`, and `NonceProperty`, `OpenIdConnectHandler.cs:32,1162`),
and what varies in those cookies is the tail of the name. Three things stand in the search's
place, and none of them is that search. The tail of each name was searched for. The whole pair,
as a header would carry it, was searched for as well; since a pair contains its name's tail, that
adds no reach, and only says the same thing in the ticket's terms. Neither was found in any place
below, at either level of logging, nor in any profile directory. And the count further down shows
that no dev-server log has a line naming a platform cookie, so none holds a cookie pair of any
kind.

**What the search cannot find.** It is a byte-for-byte match of the whole value in its three
forms. A value cut short, compressed, or written in another encoding (base64, UTF-16, an escaped
form other than percent-encoding) would not be found. The dev server's log is plain text, where
this limit matters least; it matters for the binary files under the home directory, the temporary
directory and the profile directories, where "nothing found" is weaker.

**What was searched, and the result, at the dev server's default logging** (`results/flow-logsearch.json`):

| Place | Size | Found |
| --- | --- | --- |
| The dev server's log: its standard output and error | 1 file, 620 bytes | nothing. The hot-update text was found, so the search read it; the random query value was not, so at this level it does not record the URLs it sends on |
| The rig's own record at the dev server, a plugin that writes each request's path and cookie names | 1 file | nothing; the cookie name was found |
| The dev server's root, public folder and caches | 6 files | nothing |
| The rig's saved results, the run's own among them | 3 files | nothing |
| npm's logs | 2 files | nothing |
| The rest of the container user's home directory, outside the package caches: an engine's crash-report settings, shader caches, the NSS database, and the cell's data-protection key ring, which the harness wrote there | 35 files | nothing |
| The container's temporary directory | 1104 files | nothing |
| The cell's own standard output, where the gateway's log lines go (the cell's side, searched because it was there) | 1 file, 62 KB | nothing |

**What else was written, listed** (`written.mjs`, `results/written.json`, run after every other
script). Every file on the container's own filesystem with a modification time later than the
cell's start, by place: 2,305 files, of which 2,102 are in the engines' profile directories. The
places a run's search did not read:

| Place | Files | Why not searched |
| --- | --- | --- |
| The profile directories of `control.mjs` and `hsts.mjs` | 996 | Those scripts collect no values to look for. This section's last table says what the same engines' profiles held after the same sign-in under `flow.mjs`; whether these hold the same was not checked |
| The dev server's logs under `hsts.mjs` and `tlshop.mjs`, and the rig's record beside each | 18 and 18 | The same. Counted instead, below |
| Font caches | 20 | Written by the engines at start; not read |
| The rig's own scripts as copied in, three markers of Playwright's, the hosts file and the certificate bundle | 15 | The rig's own writes |

Under a hosts-file line there is no helper process, and under a browser proxy setting the rig's
CONNECT listener writes nothing (the same search over that run,
`results/flow-proxy-logsearch.json`, found nothing in the same places).

**Every dev-server log, counted.** `written.mjs` counts, in each of the 22 dev-server logs the
scripts left in that container, the lines holding five strings. It prints no line.

| Dev-server logs | Lines with `__Host-spa-` or `cookie` | Lines with `signin-oidc`, `code=` or `state=` |
| --- | --- | --- |
| `flow.mjs` at default logging, three ways of pointing the name (3 logs) | 0 | 0 |
| `flow.mjs` with `DEBUG=vite:*` (1 log) | 0 | 14, 12 and 24 |
| `hsts.mjs`, each engine and each leaf (12 logs). None holds a sign-in: the dev server each sign-in ran through wrote to the log that step G's dev server, started under the same name, then overwrote | 0 | 0 |
| `tlshop.mjs`, the three rows whose hop passed (3 logs) | 0 | 0 |
| `tlshop.mjs`, the three rows whose hop was refused (3 logs) | 0 | 1 each: the made-up callback, below |

So no dev-server log named a platform cookie at all, with or without debug logging: no cookie
pair, the login-state cookies' among them, is in one. The log of `notrust.mjs` is in the other
container, where no request reached the dev server, and was not counted.

**With the dev server's debug logging on** (`DEBUG=vite:*`, which is what its `--debug` flag
sets when given no value: read, `vite/bin/vite.js:26-40`; `results/flow-debug-logsearch.json`), the
same flow in three engines left a 90 KB log, and in it were found:

| Found in the dev server's log | On lines of |
| --- | --- |
| The authorization `code` on `/signin-oidc` | `vite:proxy`, `vite:time` |
| The `state` value on `/signin-oidc` (the same value as on the authorize request) | `vite:proxy`, `vite:time` |
| The `state` value on `/signout-callback-oidc` (the same value as on the end-session request) | `vite:proxy`, `vite:time` |

Not found there: any cookie value, the antiforgery token, a login-state cookie's pair or the tail
of its name, the nonce, the code challenge, the `id_token_hint`, or a line of the key. The debug
log names no cookie at all (the count above). Read in the installed
package: `vite:proxy` writes `${req.url} -> ${opts.target}` for each request it sends on, and
`vite:time` writes each request's time and URL (`vite/dist/node/chunks/node.js:21631,21662`). The
callback's URL carries the code and the state in its query, so those two namespaces write them.

**At the default level, a hop that fails writes the request's query.** Read in the same file,
line 21547: the dev-server proxy's error handler logs `http proxy error: ${res.req.url}` with the
error's stack, at the level the dev server prints by default. Executed (`tlshop.mjs`): a request
shaped like the callback, `/signin-oidc?code=...&state=...` with made-up values, was sent through
the front in each row of section 1's table. In the three rows where the hop was refused, the dev
server's default log held the made-up values; in the three where it passed, it did not (the
gateway answered the made-up callback `400`). No real authorization code was put through a failing
hop: the first request of a sign-in fails there before any code exists. The case that would write
a real one is a hop that fails between the redirect to the provider and the callback, and it was
not run.

**The engines' own profile directories**, searched as well and reported apart, since a profile is
a browser's store and not a log:

| | Found | In |
| --- | --- | --- |
| Chromium | `code`, `state`, `nonce`, `code_challenge`, `id_token_hint` and the sign-out `state` | its history database, its HTTP cache, and a metrics database (`segmentation_platform/ukm_db`) |
| Firefox | the same kinds | its history database (`places.sqlite`) and its HTTP cache |
| WebKit | nothing | 27 files |

No cookie value, no login-state cookie pair or name tail, no antiforgery token and no line of the
key was found in any profile, within the limit above: these stores are binary, and a cookie jar
that encrypts or packs its values would not show them to this search. An earlier
run of this search reported a line of the key in Firefox's cache. That line was from the first
part of the key's body, which is the modulus, and the certificate carries the modulus too; the
bytes were checked to be in the certificate, and the search now takes lines from the part past it,
which were not found anywhere.

**Not searched:** what `control.mjs` and `hsts.mjs` wrote, for those runs' own values (listed and
counted above instead); the scripts' own standard output, which reaches the workstation through
`docker exec` and which `all.sh` keeps only for as long as it takes to print the lines it picks
(the scripts print names and outcomes; the second session ran `check-results.sh`'s shape patterns
over the lines `all.sh` printed in both of its runs, not over the whole output, and they matched
nothing); Playwright's own
debug output, which the rig never turns on; a terminal's scrollback; and anything outside the
container.

## 9. Other observations

- **The two other ways of pointing the name.** The ticket's run points the name by the container's
  hosts-file line, under which the front must listen on the registry host's own port. `flow.mjs`
  was run twice more with that line removed from the hosts file. Under a browser proxy setting,
  to a CONNECT listener of the rig's that sends the app's host to `127.0.0.1` and reads nothing
  inside the tunnel (as the suite's routing proxy does, `tests/e2e/Stack/FragmentsBrowsers.cs`),
  in three engines; and under Chromium's `--host-resolver-rules`, in Chromium. No phase failed in
  either, each engine verified "rig front leaf 1", and the calls, the hot updates, the logouts and
  the second sign-ins gave the answers of sections 3 to 5. The listener also carries plain-http
  requests to wherever they name, which is how the test provider's loopback address is reached
  under a browser proxy setting; it keeps no record, so which requests each engine sent through it
  is not shown.
  WebKit's document from the dev server then also reported `connection`, `content-length` and
  `keep-alive` among its header names, still none of the gateway's.
- **The dev server received both cookies.** Read at the dev server by the rig's plugin, which
  keeps the path and the cookie names: before sign-in no request carried a cookie. On a reload
  after sign-in the module requests carried `__Host-spa-csrf` and `__Host-spa-session` in all
  three engines, and so did the document request in Chromium and Firefox; WebKit's document
  request carried the session cookie only. This is the front finding's observation again, now
  under a trusted certificate. The pair also crosses the front on every reserved path.
- **The dev server's start-up message.** With the stand-in on `127.0.0.2:8443`, the dev server
  printed "Port 8443 is in use on a wildcard address, but 127.0.0.1:8443 is available" and
  listened. It is the rig's two loopback addresses and says nothing of a workstation.
- **What bears on the name decision.** Nothing above is at odds with 1889-Q3's root answer. The
  joined run that answer was waiting on now exists, in a Linux container. Three things it adds
  that a recipe written for the own host would have to say, none of which reopens the answer: the
  front must be given a trust root for the cell's certificate, and the name it checks is the
  app's because the server name follows `Host` (section 1); the dev server's debug logging, and a
  failed hop at its default logging, write callback parameters (section 8); and the entry is made
  on the first page load, before sign-in (section 6). The observation that bears on 1889-Q7's
  wording is in section 6. The finding decides none of it.

## 10. The rig, and every change it took

**The shape.** One container on a Docker network of its own, `front-trust-1899`, with no port
published:

```
engine --https://app1.spa-poc.test:8443--> 127.0.0.1:8443  the front: the dev server, leaf from the `front` authority
                                              |  document, modules, hot-reload socket: served here
                                              |  reserved paths: sent on, Host kept, the cell's certificate verified
                                              v
                                           127.0.0.2:8443  the cell's load-balancer stand-in, leaf from the `estate` authority
                                              v
                                           the gateway, the test identity provider, the upstreams (loopback, chosen ports)
engine --http--> the test identity provider (loopback, direct)
```

**The changes, all of them.**

| What | What the rig did | Changed in the tree |
| --- | --- | --- |
| A cell that stays up outside a test | The front finding's `front-cell` entry point (`tests/e2e/Program.cs`, 5 lines, and `tests/e2e/FrontCell.cs`), less its routing proxy and its server-name probe, which this run does not use | Only in a throwaway export: `front-cell-trusted.patch` |
| The certificate the stand-in presents | A second `StartAsync` on `tests/e2e/Stack/TlsLoadBalancer.cs` (13 lines added, 3 removed) that takes a certificate, an address, a port and a callback for each connection's server name. The suite's own `StartAsync` now calls it with the self-signed certificate, loopback and a chosen port, as before. The entry point gives it the `estate` leaf, `127.0.0.2` and 8443 | Only in the export: the same patch |
| Why the stand-in's certificate was changed at all | The suite's stand-in self-signs at each start. The front could verify that by pinning it, as the front finding did; the control arm needs three engines to trust it, and a leaf under an authority is what the engines' stores are made for | n/a |
| The hermetic cell in a Linux container | `dotnet build tests/e2e` in the image, 0 warnings and 0 errors; started with the patch's entry point, whose control listener then answered every script. Nothing in the cell needed changing for Linux | No |
| The app authority `app1.spa-poc.test:8443` | Unchanged (`fixtures/apps/app1.json`). The front listens on 8443 at `127.0.0.1`, the stand-in on 8443 at `127.0.0.2` | No |
| The name | Two lines in the container's own hosts file (`docker run --add-host`): the app's host at `127.0.0.1`, and `cell.rig.internal` at `127.0.0.2`. `control.mjs` moves the first to `127.0.0.2` and back; two runs of `flow.mjs` remove it | Not in the tree; never the workstation's file |
| Trust, engine to front | The `front` and `estate` authorities in the container's bundle, the user's NSS database and a seed for each Firefox profile. No context ignores certificate errors | Not in the tree; never a store of the workstation |
| Trust, front to cell | `secure: true` and the `estate` authority as `ca` | Not in the tree |
| Keys | Each authority's key deleted (`rm -f`) once its leaves were signed; the leaves are valid for two days; the expired leaf was issued under a clock set ten days back. All of it is inside the container and goes with it | Not in the tree |
| The front | Vite started by its command with `front/vite.config.mjs`, as its own process, its output to a log file | Not in the tree |
| Reaching the cell's control listener | Loopback inside the container | No |

`git apply --check` of `front-cell-trusted.patch` passed against a clean export of `ff37cff6` and
against this branch's own tree, and `build.sh` applies it the same way each time. No fixture, no
harness file, no gateway file and no contract was edited. The cell ran with the harness's settings
as they stand, `ForwardedHeaders:TrustedNetworks` included. This branch commits nothing under
`src/`, `tests/` or `fixtures/`.

**What the container is not.** Both sides sit in one network namespace, because the harness binds
the gateway, the test provider and its control listener on loopback and the provider's browser
origin is a loopback address. So "the workstation side" and "the cell" are two loopback addresses
and two sets of processes, not two machines; the cell's leaf key is in a directory the front and
the engines are not given, and nothing but file layout enforces that.

## 11. What a test would have to hold

A run by hand shows; it holds nothing. For these observations to be something the project could
lean on, a test would have to hold each as an assertion, and it would have to run somewhere a
trust store can be written, which today's suites never do (they ignore certificate errors or pin
a key):

1. With the front's authority in the store an engine reads and no certificate error ignored, the
   document at the app's host loads from the front; with no store written, the navigation fails
   and the front receives no request.
2. The front sends the reserved paths to the cell with verification on: the stand-in is offered
   the app's name as the TLS server name and receives `Host` with its port; with no trust root, or
   the wrong one, the front answers `502` and the stand-in receives no request.
3. Through that front, in Chromium, Firefox and WebKit: a cold load makes one request to the
   cell, `GET /bff/session`, answered `401 unauthenticated`; sign-in lands on the `returnUrl`'s
   path, query and fragment; the callback arrives with both login-state cookies; the engine then
   holds the pair with the contract's attributes; logout deletes both and rests on `/`; a second
   sign-in ends as the first.
4. A `GET` on `/api` is 200; an unsafe call with the token is 200 and arrives with the app's
   `Origin`; one without it is `403 csrf_failed`.
5. A module edit reaches the page over a `wss` socket on the app's host with the page instance
   kept, and no request reaches the cell during it.
6. After the first answer of the gateway's through the front, plain http to another port of the
   app's host no longer arrives in plain http, and still does not after the engine is restarted on
   the same profile; a leaf the engine does not accept then offers no way on in Chromium and
   Firefox; a leaf under a trusted authority loads.
7. With no front, the requests both arms make arrive at the cell with the same header names less
   `connection`, and get the same answers.
8. After the flow, no file the front wrote holds the session cookie's value, the antiforgery
   cookie's value or token, a login-state cookie's name, the authorization code or the state
   value: at the front's default logging, and stated separately for its debug logging, where this
   run found the code and the state.

Rows 3 to 5 are the front finding's rows 1 to 4 and 8 again, now without ignored errors. Which
tier could write a trust store, and whether a Linux container is an accepted place for rows 1, 2
and 6, is the ticket on what proves each workstation loop (#1896).

## 12. What was executed, what was read, and what was not done

**Executed on 2026-12-18 and in the night to 2026-12-19** (2026-12-19 UTC in the container), by
hand, in the rig's containers, against the hermetic cell and `fixtures/TestIdp` only.
`results/run-order.txt` records how each script of the last full run ended: each exited 0 and none
printed a failed phase.

| What | With | Result |
| --- | --- | --- |
| The image: Playwright's browsers, the .NET SDK, the cell built from a clean export with the patch | `build.sh` | built; `dotnet build tests/e2e` 0 warnings, 0 errors |
| The cell kept up in the container; three authorities, their leaves, three stores | `up.sh`, `entry.sh`, `make-certs.sh` | the control listener answered every script below; no authority key left |
| What the container holds | `versions.mjs` | `results/versions.json` |
| Item 1, engines with no store | `notrust.mjs`, three engines, container `ft1899-notrust` | section 1 |
| Item 1, the hop to the cell, six settings, and a callback-shaped request in each | `tlshop.mjs` | sections 1 and 8 |
| Items 1, 3, 4, 5 and 8: the joined run | `flow.mjs`, three engines | sections 1, 3, 4, 5, 8 |
| Item 8: the same with the dev server's debug logging | `flow.mjs`, `DEBUG=vite:*`, three engines | section 8 |
| The name pointed by a browser proxy setting, and by Chromium's resolver rule | `flow.mjs`, three engines and one | section 9 |
| Item 7: no front | `control.mjs`, three engines; `compare.mjs` | section 7 |
| Item 6: the entry, the restart, five certificates | `hsts.mjs`, three engines | section 6 |
| Item 8: what the container wrote, by place, and each dev-server log counted | `written.mjs` (second session) | section 8 |
| No saved result is shaped like a credential or holds a value where a name belongs; nothing turns certificate checking off | `check-results.sh` | nothing found |
| The image's three patched files are byte for byte what the committed patch makes of a clean export | `docker cp` from the running container, `cmp`, by hand, by each session | the same, all three |
| The cell's test project built again inside a container of the image, because the second session's `build.sh` took every layer from Docker's cache | `dotnet build tests/e2e --no-restore --no-incremental`, by hand | 0 warnings, 0 errors |

**Run more than once, and what that does not cover.** Four full runs of `all.sh`, each from
containers made afresh (new authorities, new leaves, new stores, a new cell). In the second
session's two, every script exited 0 and printed no failed phase. For the first session's two the
second session has that session's account and, for its second run, the `run-order.txt` saved at
`413cae2a`, which says the same.

- *The first session's two.* The second's results were saved (commit `413cae2a` of this branch)
  and the first's overwritten, so those two were compared by reading the first's output at the
  time. The scripts were still being corrected up to that second run. What was corrected that
  late (the key lines searched for, moved past the modulus; WebKit's login-state name tails, read
  from the cookie jar; the control arm's phases and the comparison's row for the second callback;
  the callback-shaped request in `tlshop.mjs`; and the second group of patterns in
  `check-results.sh`, added after that run) has since run in both of the second session's full
  runs.
- *The second session's first*, from a clean worktree at `413cae2a` with the scripts unchanged:
  compared with the saved results file by file, with ports, times and profile-directory names set
  aside, and in the `*-logsearch` files the counts of files and bytes as well. `versions`,
  `notrust`, `tlshop`, `flow`, `flow-debug`, `flow-proxy`, `flow-rules` and `compare` were line for
  line the same. Each `*-logsearch` file found the same kinds in the same places, with its keys in
  another order; its byte counts were a few bytes apart for the logs and the temporary directory,
  and a Firefox profile was one file and about 0.3 MB apart. Two things differed.
  In `control.json`, Firefox's own late request for `/favicon.ico` after the first sign-in carried
  the session cookie in the saved run and both cookies in this one (one line changed, one added).
  In `hsts.json`, one engine received two of the cold load's seven answers in the other order
  (one line moved). No sentence of this finding rests on either.
- *The second session's second*, with the rig as committed (the three additions in the Method
  bullet): the same comparison gave the same two differences, one more of the second kind (the
  order of two requests the dev server received in `flow-debug.json`), and the fields the
  additions add.
  **The saved results are this run's.** The additions themselves, the pair search, the search of
  the home directory and `written.mjs`, have run in this one full run and, beforehand, alone:
  `flow.mjs` once in Chromium only, `written.mjs` twice.

Four runs by hand, in one image on one workstation, are still not a test.

**What the second session corrected in this finding.**

- Item 8 said the login-state cookies' values were "not run", for a value of a length the rig had
  not recorded. That part is still not run. The length is now recorded (one character), the
  framework's constant is read, and the finding says what stands in the search's place: the tail
  search, a pair search that adds no reach beyond it, and the count of log lines naming a cookie.
  The commit before this one (`4eb5d8e3`) said in its message that the values were no longer "not
  run"; that outran the run and is corrected here.
- Item 8 said "nothing else on the workstation side wrote a file" from reading the rig. It is now
  a list (`written.mjs`), and the list showed places the search had not read: the rest of the home
  directory, now searched, and what `control.mjs` and `hsts.mjs` left, now stated as not searched.
- The search's limit (a whole value, byte for byte) was not stated; it is now, with what it
  weakens.
- Stated for more than was run, and narrowed: that every numbered item ran in three engines (the
  hop table has no engine); that an engine loaded the app "only because" a store held the
  authority; that no earlier run had put the cell in a Linux container (neither of the two rigs
  this one starts from had); that "the SPA author signs in again" after a restart (a restarted
  engine in this rig held the entry and no session); that under a browser proxy setting the
  engines sent the provider's address through the rig's listener (the listener keeps no record);
  and the row naming "the one store" whose change made a certificate load (one store per engine
  was changed and no other was tried).
- Stated as fact and now marked as read: why `Connection` arrives only through the front, and
  what the dev server's `--debug` flag sets.
- The stamps of the saved results, which ran a minute past the range first given.
- The one path under a home directory in the saved results, the container user's, where npm's
  logs were searched: a saved record now writes such a path with `~`. The branch's whole diff was
  searched for anything shaped like a cookie, token, secret, authorization code or state value,
  for a path under a home directory or a temporary directory of the workstation, and for any
  statement of how PingFederate behaves; that path was the only thing found.

**Read, not executed.** On 2026-12-18 unless marked:

- The ticket #1899 and the name decision #1889 with its two comments (the round and the
  resolution), through `gh`.
- `docs/research/workstation-front-path-split.md` and its rig on
  `origin/research/workstation-front-path-split`, and
  `docs/research/app-host-on-a-workstation.md` and its rig on
  `origin/research/app-host-on-a-workstation`: read whole or in the sections cited (the host
  finding's sections 2 and 4 in full, the rest by its rig). Their observations are theirs and were
  not re-run except where a section above says so.
- At `ff37cff6`: `tests/e2e/Stack/TlsLoadBalancer.cs` (whole, `:20-24` for why a real listener),
  `tests/e2e/Stack/FragmentsBrowsers.cs` (`RoutingProxy`), `tests/e2e/Stack/LocalStack.cs`
  (`Domain`), `tests/Gateway.TestHarness/GatewayFactory.cs:36` and `GatewayHarnessOptions.cs:64-68`
  (loopback, `TrustedNetworks`), `src/Platform.Security/SecurityHeaders.cs:55-57`,
  `src/Platform.Hosting/HostResolution.cs:18-26`, `src/Platform.Identity/ShellGate.cs:8-16`,
  `contracts/http-contract.md` (`:25-27` the reserved paths, `:192-200` the cookies),
  `fixtures/apps/app1.json`, `fixtures/spa/app1/` (its page and script), `client/bff-client.js`
  (its head), `docs/adr/0042-...md:39-40`, `docs/agents/issue-tracker.md` (the finding's shape).
- In the installed package, Vite 8.4.4, `dist/node/chunks/node.js`: line 20575 (`ca` among the
  keys the dev-server proxy copies from its target), 20597 (`rejectUnauthorized` is `true` unless
  `secure` is given), 20608 (`changeOrigin` rewrites `Host`), 21513 and 21631 (`vite:proxy`), 21547
  (the error handler's log line), 21655 and 21662 (`vite:time`). The bundled dev-server proxy is
  `http-proxy-3` 1.23.3, by the bundle's own path comments.
- Node.js's documentation for `tls`, v24
  (`https://nodejs.org/docs/latest-v24.x/api/tls.html`): the `ca` option ("the default list would
  be completely replaced (instead of being concatenated) by the certificates in the `ca` option"),
  `servername`, `rejectUnauthorized` and `checkServerIdentity`. Node.js's `lib/_http_agent.js` on
  its `v24.x` branch (`https://raw.githubusercontent.com/nodejs/node/v24.x/lib/_http_agent.js`):
  `calculateServerName`, which starts from the options' host and uses the `Host` header's name
  when the request has one. Both were read through a fetch tool that summarises a page, with the
  quoted words taken from its verbatim quotes; the function's body was summarised to me, not
  quoted in full. What the run observed, the server name following `Host`, does not rest on that
  reading. The second session read the function itself, from the same address, in the night of
  2026-12-18 to 19: it
  starts from the options' host, takes the name from the `Host` header when the request has one
  (cutting a port, and the brackets of an address), and sends no name when the result is an IP
  address.
- By the second session, in the night of 2026-12-18 to 19: in the installed Vite 8.4.4,
  `bin/vite.js:26-40` (what `--debug` sets) and `dist/node/chunks/node.js:20602` (the `connection`
  header of a request sent on); the eight lines of that file cited above, each found where cited;
  each line of `ff37cff6` cited in the bullet above, found to say what it is cited for; the front
  finding's section 8, for the rows section 11 says it repeats; and
  ASP.NET Core 10.0.0's `RemoteAuthenticationHandler.cs` and `OpenIdConnectHandler.cs`
  (`https://raw.githubusercontent.com/dotnet/aspnetcore/v10.0.0/src/Security/Authentication/`,
  under `Core/src/` and `OpenIdConnect/src/`), for the constants the two login-state cookies
  carry as their values.
- Not read again: RFC 6797 and the Fetch Standard, which the host finding quotes for what an
  engine does with the header. Nginx's and each browser vendor's documentation were not read.

**Not done.**

- Anything on macOS or Windows, and any browser a person installs: the ticket's boundary.
- The second front shape, a separate reverse proxy ahead of the dev server; the ticket asks for a
  front, and the dev server is the one that ran.
- A load balancer that selects its certificate by TLS server name, and a cell on another machine
  or in another network namespace (section 10 says why not here).
- A real authorization code through a hop that fails mid sign-in (section 8).
- A search of what `control.mjs` and `hsts.mjs` wrote for those runs' own values, and any search
  that would find a value cut short, compressed or re-encoded (section 8).
- A session that ends mid-edit, a second sign-in over a live session, the table of fronts set up
  wrongly, the copied-cookie variant and a `traceparent` through the front: the front finding ran
  them with certificate errors ignored, and they were not run again under trust.
- A second registry entry under a workstation-only suffix: nothing here ran one, so what the name
  decision says of it stands as it was.
- `max-age=0`, each browser's own control for removing an entry, the HTTP cache and service
  workers across a front and a deployed app, a `WebSocket` from the https page to a plain-http
  port, and a browser set to restore its session after a restart.
- The login-state cookies under the gateway's `pingfederate` profile (`SameSite=None`): not run
  in any engine.
- A provider that shows a page, so where a browser rests after logout with no front (section 7).
- The gateway's own log beyond the cell's standard output, which was searched because it was
  there; the gateway's log is held to its canaries by its own test, not by this run.
- Anything against a cell in AWS, and anything against PingFederate.
