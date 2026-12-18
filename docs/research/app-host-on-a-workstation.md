# The app's host on a workstation: its name, its certificate, the platform cookies and a year of HSTS in Chromium, Firefox and WebKit

- **Ticket:** #1883, "The app's host on a workstation: what Chromium, Firefox and WebKit do with its
  name, its certificate, the platform cookies and a year of HSTS", on the map #1881, "Wayfinder:
  workstation loops, an adopter's app developer and API owner working on a workstation against an
  app the gateway serves".
- **Date:** 2026-12-18.
- **Branch:** `research/app-host-on-a-workstation`, pushed and never merged, as the map rules.
- **Method:** a rig built for this ticket (`docs/research/app-host-on-a-workstation/`), run on one
  macOS workstation (macOS 27.0, arm64; Docker Desktop, engine 29.9.1; node 22 and npm 10; .NET SDK
  10.0.401), and reading of the repository at `ff37cff6` (origin/main on 2026-12-18), of the
  standards and of each vendor's own documentation. The rig is one Node process: bare listeners on
  loopback that emit the gateway's four `Set-Cookie` lines and its `Strict-Transport-Security` line,
  copied by hand from the sources the ticket names, and Playwright 1.63.0's builds of Chromium
  153.0.8010.12, Firefox 155.0 and WebKit 26.6 driven at them (under node 24 in the container, node
  22 on the workstation). No gateway, no cell and no dev server
  took part. Trust was real wherever the HSTS arm was read: the runs with trust happened in a Linux
  container (`mcr.microsoft.com/playwright:v1.63.0-noble`, linux/arm64) whose own stores held a
  throwaway authority made for the run. On the workstation itself only what needs no trust was run,
  in Playwright's macOS builds of Chromium and WebKit. HTTP through `curl` in the agent's command
  sandbox is proxied and answered on the `Host` header, so no observation kept here rests on
  `curl`: the rig's requests came from the browser engines, and the verification's check of a
  published container used a raw socket. Section 10 separates what was executed from what was read.
  A second session verified the finding the same day: it re-ran the two central container runs and
  the workstation checks, added two scenarios to the rig, opened the sources again, and corrected
  the text (section 10, "Verification").
  **Not done:** no AWS call, no credential step, no terraform command and no read of the deployed
  cell (the `aws-mcp` connector failed to connect, and the map rules them out); nothing written to
  this workstation's keychain, hosts file or any system trust store, so no macOS engine ran with a
  trusted certificate; no run in Safari, Chrome, Edge or a release Firefox; Playwright's Firefox
  did not start on this macOS at all (section 9); no sign-in, which is the front research's; nothing
  against any identity provider. PingFederate was read from Ping's documentation only and no
  behaviour of the product is recorded. No cookie value, token or secret is recorded anywhere: every
  cookie the rig set carried one constant, and the records hold names and attributes.

Two names stand for the ticket's two arms throughout. **Arm (ii)** is `app1.localhost:8443`, a
second registry entry under a workstation-only suffix. **Arm (i)** is the app's own registry host
resolved to the workstation, for which the rig used `app1.estate.test:8443`. It could not use the
fixtures' `app1.spa-poc.test`: this workstation's hosts file already carries that name for the proof
cell's tunnel, and Docker Desktop's resolver answered it inside the container with a loopback
address before the rig asked for anything (section 1).

## Answer in brief

1. **A name under `.localhost` reached loopback with no hosts entry in every engine run, on both
   systems.** On macOS 27 the system resolver itself answers `app1.localhost` with `::1` and
   `127.0.0.1`. In the Linux container the system resolver refused the name and all three engines
   reached loopback anyway. A listener on both loopback addresses was reached on `::1`, and one on
   `127.0.0.1` alone was reached too. The app's own
   registry host (arm (i)) reaches the workstation only with help: a hosts-file line, a browser
   proxy setting, or Chromium's `--host-resolver-rules`; all three were run.
2. **Each engine reads a different trust store, and none reads another's.** On Linux: WebKit trusted
   the authority only from the distribution's bundle, Chromium only from the user's shared NSS
   database, Firefox only from its own profile's certificate store. Without trust the navigation
   fails in all three, no HTTP request reaches the listener, the cookie jar stays empty, and a
   `fetch` to that origin fails. On macOS the stores are read from documentation only.
3. **Under a trusted certificate the four `__Host-` cookies behave the same under either name.** All
   three engines stored `__Host-spa-session`, `__Host-spa-csrf`, `__Host-spa-corr.*` and
   `__Host-spa-nonce.*` with the attributes sent, returned all four on a same-origin `fetch` and on a
   top-level navigation, showed none to script, and returned them to another https port of the same
   name. The session and antiforgery cookies did not survive a browser restart; a browser set to
   restore its previous session was not run.
4. **The two names differ in what plain http gets.** Under `app1.localhost`, with the cookies set
   over https, a plain-http listener on another port of the same name (a dev server's own port)
   received all four `Secure`, `__Host-` cookies from Chromium and Firefox on a navigation driven
   from outside the page and on a same-origin `fetch` from a page that port served. Requests made
   by the https page differed: Firefox sent all four on a `fetch`, an image and a followed link;
   Chromium sent none on the `fetch` and the image, and the three `Lax` ones on the link. Both
   stored the four when a plain-http response on a `.localhost` name set them. Linux WebKit sent
   and stored none. Under the app's own host no engine sent or stored any of them over plain http.
5. **The year of HSTS breaks plain http on every other port of the app's own host, in all three
   engines, after one https response.** A request to `http://app1.estate.test:5173` was rewritten to
   `https://…:5173` and failed against the plain listener; port 80 went to 443; the entry survived a
   browser restart. A name below it was not touched, as the header has no `includeSubDomains`; a
   sibling was run only under `.localhost`, and was not touched there.
6. **Under `.localhost` the same header did nothing to plain http in Chromium and Firefox, and
   everything in WebKit.** What Chromium and Firefox did matches the Fetch Standard's exemption for
   `localhost` names. Chromium's intent to ship says it ignores the header on responses from
   localhost URLs; no Mozilla page on it was read.
   WebKit's matching bug is open, and Linux WebKit upgraded plain http on `app1.localhost` exactly
   as on any other name.
7. **After the entry exists, a certificate error on the app's own host offered no way on in
   Chromium or Firefox.** Before the entry, on the same name, Chromium's interstitial reported
   itself overridable and Firefox's error page showed an exception button. After it, Chromium's
   reported itself not overridable and showed no proceed link, and Firefox's showed no exception
   button. Under `.localhost` Chromium still offered to proceed, and Firefox did not: Firefox did
   not upgrade plain http on a `.localhost` name but did hold the name to its certificate.
   Playwright's WebKit shows no error page of its own.
8. **One https response with `max-age=0` over a trusted connection cleared the entry wherever one
   had taken effect:** in all three on the app's own host, and in WebKit under `.localhost`. The
   gateway never sends that value. Each browser's own control for removing an entry was not run,
   and no vendor page describing one was found.
9. **An ordinary user on this macOS cannot bind 443 on `127.0.0.1` or `::1`, and can bind it on the
   wildcard address.** The refusal is `EACCES`, and 80 and 1023, the other two ports tried under
   1024, were refused the same way. Each port tried from 1024 up bound on every address. A
   container published on `127.0.0.1:443` answered a raw socket.
10. **Arm (i) makes one name mean two places, and the browser keeps everything by name.** Cookies
    and storage written while the name pointed at one listener were sent to and read at the other
    after the switch. In every run the first navigation after the switch was still answered by
    the first place. With a browser proxy setting the engines followed within 10 to 20 seconds;
    with a hosts-file rewrite inside the container Firefox followed after 60 seconds and Chromium
    and WebKit had not followed after 240, though a browser started afterwards did at once.
11. **The registry validator's check, run through `spactl registry validate --offline`:**
    `app1.localhost:8443` passes under the suffix `.localhost:8443`; `localhost:8443` is refused
    under that suffix and under the undotted `localhost:8443`.
12. **No provider read treats a `.localhost` name specially.** Cognito's and Entra's loopback
    exceptions name `localhost`, `127.0.0.1` and (Cognito) `[::1]` only; an https callback on
    `app1.localhost:8443` is an ordinary https redirect URI that must be registered exactly.

## 1. Resolution

**Names under `.localhost`.** RFC 6761 section 6.3 says name resolution APIs "SHOULD recognize
localhost names as special" and "SHOULD always return the IP loopback address", and that application
software "MAY recognize localhost names as special, or MAY pass them to name resolution APIs". What
ran:

| | macOS 27, this workstation | Linux container |
| --- | --- | --- |
| The system resolver (`getaddrinfo`, and `dscacheutil` on macOS) for `app1.localhost` and `x.app1.localhost` | `::1` and `127.0.0.1` | not found |
| Chromium, plain http to `app1.localhost` | reached | reached |
| Firefox | not run (section 9) | reached |
| WebKit | reached | reached |

Where a listener was on both `::1` and `127.0.0.1` every engine arrived on `::1`. Where it was on
`127.0.0.1` alone every engine still reached it. No hosts entry existed for the name on either
system.

**The app's own registry host.** `app1.estate.test` resolved nowhere without help, in any engine.
Three kinds of help were run in the container, each with the trusted certificate:

| Help | Chromium | Firefox | WebKit | What it changes, and who can change it (read) |
| --- | --- | --- | --- | --- |
| A hosts-file line for the name (the container's own file) | reached | reached | reached | Every program on the machine. On this workstation `/etc/hosts` is owned by root, mode 644, so the edit needs administrator rights. |
| A browser proxy setting, sending the name to a routing proxy on loopback | reached | reached | reached | One browser or profile. The repository's precedent is `RoutingProxy` in `tests/e2e/Stack/FragmentsBrowsers.cs`. Firefox has its own proxy settings; whether Chrome's and Safari's use of the system's proxy settings can be changed without administrator rights on a managed machine was not read. |
| `--host-resolver-rules` | reached | no such switch | no such switch | One Chromium process, by a launch flag (`FragmentsBrowsers.cs:147-149` says the same of Firefox and WebKit). |

A resolver file under `/etc/resolver` is the fourth kind on macOS; that directory does not exist on
this workstation and nothing was written there.

**Docker Desktop passes the workstation's hosts entries into containers.** The first probe asked the
container's resolver for `app1.spa-poc.test` with no entry of the container's own and got
`127.0.0.1`: the workstation's hosts file has that line, for the proof cell's tunnel
(`tools/scripts/poc/certs.sh:649`). The verification asked again with `getent hosts` in a fresh
container: that name answered `127.0.0.1` with no line for it in the container's own hosts file,
and `app1.estate.test` and `app1.localhost` were not found. A front or a test run in a container
on a developer's machine inherits such lines.

## 2. Trust

**Which store each engine read (executed, Linux container).** The "good" throwaway authority was
written to one place per run, and each engine asked for `https://app1.localhost:8443`:

| The authority was written to | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| nowhere | `ERR_CERT_AUTHORITY_INVALID` | `SEC_ERROR_UNKNOWN_ISSUER` | "Unacceptable TLS certificate" |
| the distribution's bundle (`update-ca-certificates`) | error | error | trusted |
| the user's shared NSS database, `$HOME/.pki/nssdb` | trusted | error | error |
| Firefox's `policies.json`, `Certificates.Install`, system-wide and beside the build | error | error | error |
| a Firefox profile's own `cert9.db` | error | trusted | error |

Firefox ran with `security.enterprise_roots.enabled` set in every row but the last, as
`FragmentsBrowsers.cs` sets it, and it made no difference on Linux, where Mozilla documents the
matching policy as working "only … on Windows and macOS". The Firefox policy row says only that
Playwright's build did not act on the file; it is not a
statement about a release Firefox, whose documentation says the policy installs certificates. The
runs for sections 3 to 6 used the bundle, the NSS database and the seeded profile together.

**What a developer would change on macOS (read, nothing run).**

- Chrome uses its own root store and verifier and "automatically consumes certificates added to" the
  platform's stores on Windows and macOS, on macOS the "Default and System Keychains" (Chrome Root
  Store FAQ). That Safari takes its trust from
  the system's keychains is assumed here and not established: no Apple page saying so was read.
  `FragmentsBrowsers.cs:149-150` records that Playwright's engines on this workstation trust "what
  the workstation trusts". On that reading the change for both is a trusted authority in a
  keychain. `tools/scripts/poc/certs.sh` shows the two
  forms (lines 455-467): the system keychain with `sudo security add-trusted-cert -d`, which the
  script says "needs administrator rights", or the login keychain with `security add-trusted-cert`
  and no `sudo`. Apple's page on changing a certificate's trust settings does not say whether the
  second asks for the user's password, and it was not run.
- Firefox keeps its own store. Its `ImportEnterpriseRoots` policy, which sets
  `security.enterprise_roots.enabled`, has it "trust certificates that have been added to the
  operating system certificate store", and "only works on Windows and macOS" (Mozilla's policy
  templates). Otherwise the authority is imported into the profile.
- `certs.sh fetch-ca` is the precedent for handing an authority to a second workstation "with no key
  material" (lines 15-16, 398-409): the second workstation can trust the authority and cannot issue
  under it or hold the leaf's key. A workstation front needs a leaf key as well as trust, so that
  precedent covers trust only.

**What a certificate error does to the flow (executed, both systems).** With no trust, a navigation
to the name failed in every engine, no HTTP request reached the listener (the rig records requests,
not connections, so the TLS connection itself is not in the records), the cookie jar stayed empty,
and a `fetch` to that origin from a page on `http://localhost` failed ("Failed to fetch",
"NetworkError when attempting to fetch resource.", "Load failed"). With no response received, no
header was there to note. Chromium's interstitial and
Firefox's error page each offered a way on while no HSTS entry existed (section 4). Playwright's
WebKit, on Linux and on macOS, failed the navigation and showed no page of its own; the warning page
a person sees in Safari is Safari's and was not run.

## 3. Cookies

The lines the rig emitted, in the order ASP.NET Core writes attributes, each with the constant value
elided here:

```
__Host-spa-session=…; path=/; secure; samesite=lax; httponly
__Host-spa-csrf=…; path=/; secure; samesite=strict; httponly
__Host-spa-corr.rig=…; expires=<15 minutes>; path=/; secure; samesite=lax; httponly
__Host-spa-nonce.rig=…; expires=<15 minutes>; path=/; secure; samesite=lax; httponly
```

They follow `src/Platform.Identity/CookieOptionsSetup.cs:38-54`,
`src/Platform.Security/PlatformAntiforgery.cs` and `src/Platform.Identity/OidcOptionsSetup.cs:100-109`.
The session and antiforgery cookies carry no expiry because no code sets `IsPersistent`. The
`SameSite=None` form the `pingfederate` profile gives the login-state cookies was not emitted.

The prefix rule, as read: a cookie whose name begins with `__Host-` "will have been set with a
Secure attribute, a Path attribute with a value of /, and no Domain attribute", and "Ports are the
only piece of the origin model that __Host- cookies continue to ignore"
(draft-ietf-httpbis-rfc6265bis-22 section 4.1.3.2). All four lines meet it, and the port rows below
are that second sentence observed.

**Over https on the registry port, under a trusted workstation authority (executed, container).**
The same in Chromium, Firefox and WebKit, under `app1.localhost:8443` and under
`app1.estate.test:8443` (by hosts entry, by browser proxy setting and, for Chromium, by resolver
rules):

| Observation | Result in all three |
| --- | --- |
| Stored after one response | all four; `Secure`, `HttpOnly`, path `/`, host-only; `Lax` except the antiforgery cookie, `Strict`; session and antiforgery cookies with no expiry |
| Returned on a same-origin `fetch` from a page of the origin | all four |
| Returned on a top-level navigation | all four |
| Visible in `document.cookie` | none |
| Returned to https on port 443 of the same name (not run under the browser proxy setting) | all four: a cookie is scoped to the name, not to the port |
| Left after the browser closed and started again on the same profile | the two login-state cookies only. A browser set to restore its previous session was not run. |

**Where the two names part: plain http.**

Each row is a navigation driven from outside the page (Playwright's `goto`, the nearest thing here
to an address typed by a person), except where it names a response or a property.

| Observation | Chromium | Firefox | WebKit (Linux) |
| --- | --- | --- | --- |
| Cookies set over https on `app1.localhost:8443`, then plain http to port 5173 of that name | all four sent | all four sent | none sent |
| The same under `app1.estate.test` | none sent | none sent | none sent |
| The four lines set by a plain-http response on `http://app1.localhost:5173` | stored and returned | stored and returned | none stored |
| The same on `http://localhost:5173` | stored and returned | stored and returned | none stored |
| The same on `http://app1.estate.test:5173` | none stored | none stored | none stored |
| `window.isSecureContext` on the plain-http page | true on both `.localhost` forms, false on the other name | the same | the same |

**What the plain-http port receives from requests a page makes** (executed in the verification,
container, trusted certificate, `results/v-localhost.jsonl` and `results/v-hosts.jsonl`). The four
cookies were set over https on port 8443 of the name; the https page then made each request to
port 5173 of the same name.

| Request, under `app1.localhost` | Chromium | Firefox | WebKit (Linux) |
| --- | --- | --- | --- |
| `fetch` with credentials from the https page | arrived, no cookie | arrived, all four | did not arrive ("Load failed") |
| An image the https page asked for | arrived, no cookie | arrived, all four | arrived, no cookie |
| A link on the https page, followed by the page | the three `Lax` cookies, not `__Host-spa-csrf` | all four | no cookie |
| Same-origin `fetch` from a page the plain port served | all four | all four | no cookie |

Under `app1.estate.test` the `fetch` and the image from the https page did not arrive in any engine,
the followed link arrived with no cookie, and the plain port's own page sent none. Why a request
did not arrive (those two, and WebKit's `fetch` under `app1.localhost`) was not established: a
request the engine blocked or upgraded says nothing about its cookie rules. A `WebSocket` from the
https page to the plain port, the request a hot-reload client would make to a dev server directly,
was not run.

So under arm (ii) a dev server listening in plain http on another port of `app1.localhost` receives
the session cookie the front's https port set: from Firefox on every request run, and from Chromium
when a person or a link navigates to that port and on every request that port's own pages then
make. A front that answered in plain http on that name would have its `__Host-` cookies accepted by
both. Under arm (i) none of it happens in any engine. Which rule in Chromium withholds the cookies
from the https page's `fetch` and image was not read. The reading behind the rest: the cookie draft
leaves "secure" to the user agent
("where 'secure' is defined by the user agent", draft-ietf-httpbis-rfc6265bis-22 section 4.1.2.5),
Secure Contexts makes a `.localhost` host potentially trustworthy where the user agent itself
resolves such names to loopback, and MDN records that "the https:
requirements are ignored when the Secure attribute is set by localhost".

On the workstation itself, with certificate errors ignored by a switch because no store could be
written (cookie arm only): Chromium behaved as in the container; macOS WebKit stored and returned
the four over https, stored none from a plain-http response on either `.localhost` form, and **did**
send the four to plain http on port 15173 of `app1.localhost`, where Linux WebKit sent none. The two
WebKit ports disagree on that row.

**Across sites.** A `fetch` with credentials from a page on `http://localhost:5173` to the https
origin carried no cookie in Chromium and Firefox under either name, and none in WebKit under
`app1.estate.test`. Linux WebKit sent all four, the `Strict` one included, from the `http://localhost`
page to `https://app1.localhost:8443`, as if `localhost` and `app1.localhost` were one site; the
verification run repeated it. macOS WebKit, with errors ignored, sent none on the same step. The
mechanism was not established, and a sibling pair (`app1.localhost` to `app2.localhost`) was not
run.

## 4. HSTS

The line is `Strict-Transport-Security: max-age=31536000`, with no `includeSubDomains`
(`src/Platform.Security/SecurityHeaders.cs:57`). RFC 6797 is the reading: a user agent ignores the
header unless "there are no underlying secure transport errors or warnings" (8.1); when it rewrites a
URI "an explicit port component that is not equal to '80' … MUST be preserved" and port 80 becomes
443 (8.3); "max-age=0" "signals the UA to cease regarding the host as a Known HSTS Host" (6.1.1); and
on any transport error the user "should not be presented with a dialog giving her the option to
proceed" (12.1). The Fetch Standard's main fetch sets the scheme to https only when, among its
conditions, the URL's host "is a domain" and that host's "public suffix is not 'localhost' or
'localhost.'" (the step is cited by its words, since its number moves).

**Executed, container, trusted certificate.** Each row starts from a fresh profile, one plain-http
request to port 5173 of the name (reached, in every case), then one https response from port 8443
carrying the header.

| After the entry | `app1.estate.test` (arm (i)), all three engines | `app1.localhost` (arm (ii)), Chromium and Firefox | `app1.localhost`, WebKit (Linux) |
| --- | --- | --- | --- |
| Plain http, port 5173 of the name (a dev server's own port) | rewritten to https on 5173, fails against the plain listener | reached in plain http | rewritten, fails |
| Plain http, port 8080 of the name (another service) | rewritten, fails | reached | rewritten, fails |
| Plain http, no port | goes to https on 443; WebKit arrives without `__Host-spa-csrf`, the others with all four | reached on port 80 | goes to https on 443, without `__Host-spa-csrf` |
| Plain http to a name below it (`x.` + name) | reached | reached | reached |
| Plain http to a sibling (`app2.localhost`) and to bare `localhost` | not applicable | reached | reached |
| A certificate from an untrusted authority on another port of the name | see below | see below | navigation fails |
| After one https response with `max-age=0` | plain http on 5173 reached again | reached, which shows nothing: it was never rewritten | reached again |
| The same profile after the browser closed and started again | still rewritten | reached | still rewritten |

The three ways of pointing arm (i)'s name at the workstation gave the same rows, except that the
"no port" row was not run under the browser proxy setting. WebKit's missing cookie on that row is
the `SameSite=Strict` one: the rewrite from http to https reached port 443 with the three `Lax`
cookies only, where a direct https navigation to port 443 carried all four (section 3).

**A later certificate error.** With no entry, Chromium's interstitial reported `overridable: true`
and showed its proceed link once the details were opened, and Firefox's error page showed an
exception button in its advanced panel. The first runs took that baseline on `app2.localhost` only;
the verification took it on each arm's own name in a fresh profile (`app1.estate.test` and
`app1.localhost`, the `cert-base` scenario) with the same result. After the entry:

| | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| `app1.estate.test` | `overridable: false`, no proceed link | marked `badStsCert`, no exception button | navigation fails, no page of its own |
| `app1.localhost` | still overridable, proceed link shown | marked `badStsCert`, no exception button | navigation fails, no page of its own |

So Firefox notes the entry for a `.localhost` name and applies it to certificate errors while not
rewriting plain http on that name; Chromium ignores the header on `.localhost` altogether (its
intent to ship, milestone 132: "ignoring Strict-Transport-Security headers on responses from
localhost URLs"). Whether Firefox still marks the name after the `max-age=0` response was not
checked. For the app's own host the consequence is one a developer meets when a throwaway
authority is replaced or a leaf expires: the name stops loading in that profile with no way past the
error until the certificate is right again or the entry is cleared.

**Requests from another site's page.** From a page on `http://localhost:5173`, with the entry for
`app1.estate.test` in place: Chromium rewrote and failed both a `fetch` to
`http://app1.estate.test:5173` and a `WebSocket` to `ws://app1.estate.test:5173`; Firefox sent both
in plain form and both arrived; WebKit sent the `fetch` in plain form and did not open the socket.
No run opened a socket in WebKit against this listener with no entry in place, so its socket row
cannot be laid to HSTS. MDN lists HSTS among the network state Firefox partitions by top-level site
(State Partitioning, network partitioning on since Firefox 85), which fits its result. This is not
the workstation front's own shape, where the page and its hot-reload socket
are on the app's host, and it is recorded because a dev server's page on another origin would meet
it.

**The control the ticket asked for.** With certificate errors ignored by a switch and an untrusted
certificate on `x.app1.estate.test`: Chromium and Firefox stored the cookies and did **not** note
the entry (plain http on 5173 was reached afterwards), which is the false "no effect" the ticket
warned of; Linux WebKit noted the entry even so. The same control on macOS WebKit used a
`.localhost` name and showed no rewrite, which cannot be told apart from WebKit on macOS not noting
the header under ignored errors.

**How an entry is cleared.** Executed: a response with `max-age=0` over a trusted connection, and a
fresh profile, which starts with none. Read: Chromium's HSTS page says the rules can be seen "using
a tool on the `about://net-internals#hsts` page" and says nothing of deleting one. No vendor page
found in this session states how a person removes one entry in Chrome, Firefox or Safari; the only
descriptions found were answers on Mozilla's support forum, which are not relied on here. The
gateway never sends `max-age=0`, so the first way exists only through something other than the
gateway answering as that name with a trusted certificate.

## 5. The port

A registry host carries its port and the gateway matches the request's authority to it exactly, by
ordinal equality (`src/Platform.Hosting/HostResolution.cs:18-26`; the schema's `host` is "the exact
authority the browser sends … with the port when one is used", `contracts/registry.schema.json:65-71`).
A browser omits the port from `Host` only when it is the scheme's default. So a front under arm (i)
listens on the port the app's own host uses, or the authority it presents is not the app's.

**Executed on this workstation, as an ordinary user, each socket closed at once:**

| Bind | 80 | 443 | 1023 | 18443 and 28443 |
| --- | --- | --- | --- | --- |
| `127.0.0.1` | refused, permission denied | refused | refused | bound |
| `::1` | refused | refused | refused | bound |
| `0.0.0.0` and `::` | bound | bound | bound | bound |

8443 itself was held on `127.0.0.1` by another session's process during the run, so the rig's own
high ports stand in for it; one earlier attempt on `::1` port 18443 was refused as in use and bound
on the repeat, unexplained. The table is the run made outside the agent's command sandbox; the run
inside it gave the same refusals under 1024. The verification repeated the binds from its own
shell with 1024 and 8443 added: every refusal was `EACCES`, and 1024, 8443, 18443 and 28443 bound
on all four addresses, 8443 being free by then. A listener on the wildcard
address answers on every interface of the workstation, not on loopback alone. A container started
with its port published as `127.0.0.1:443` was reachable there: Docker Desktop made the binding with
no prompt, and in the verification a raw socket to `127.0.0.1:443` got the container's answer.
Linux's default floor for unprivileged ports is not shown by the container, where Docker lowers it.

**What follows from sections 3 and 4 for the port (executed):** cookies set on port 8443 of a name
are returned to port 443 of it and the reverse, and an HSTS entry made on one port governs every
port of the name. The port separates origins, so storage and the registered callback differ by
port; it separates neither cookies nor HSTS.

## 6. One name, two places (arm (i))

Under arm (i) the browser must reach the front by the app's host, the front must reach the cell by
the same host, and at other times the same browser reaches the deployed app by that host.

**What was executed.** Two TLS listeners held a trusted certificate for `app1.estate.test:8443`: one
on `127.0.0.1` standing for the front, one on `127.0.0.2` standing for the deployed app. A page
loaded through the first set the four cookies and wrote one `localStorage` item; the name was then
pointed at the second.

| | Pointed by a browser proxy setting (the routing proxy's table) | Pointed by a hosts-file line (the container's own) |
| --- | --- | --- |
| The next navigation, at once | the first place answered, in all three. A connection still open is the likely cause; the rig did not record connections. | the same |
| Asked again every 10 seconds; the listeners close an idle connection after 4 | followed after 10 s (Chromium, Firefox), 20 s (WebKit) | followed after 60 s (Firefox); not within 240 s (Chromium, WebKit) |
| Cookies sent to the second place once it answered | all four | all four (Firefox) |
| `localStorage` written at the first, read at the second | present | present (Firefox) |
| A browser started after the change | the second place at once | the second place at once, in all three |

The hosts-file column is a Linux container's: its hosts file is a bind-mounted file, which may hide
the rewrite from a file watcher, and macOS resolves through its own cache. The times do not carry
over. What does: a running browser can keep the old place after the name moves, and a restart
followed in every case.

**Which arrangements give the two meanings (read, with the executed parts marked).**

- *A hosts-file line.* The whole workstation, the front included, then resolves the app's host to
  loopback, so the front must be told the cell's address apart from its name and still present the
  name for TLS and `Host`. `tools/scripts/tunnel.sh` with `certs.sh` is the repository's precedent
  for the first half: a hosts line pointing the app hosts at `127.0.0.1` and a forwarded port.
  Reaching the deployed app again means removing the line, with administrator rights each way, and
  the browser may lag (executed, above).
- *A browser proxy setting or profile that sends only the app's host to the front.* The system
  resolver is untouched, so the front resolves the app's host as any program does. Executed for all
  three engines through Playwright's proxy option. Under HSTS each engine's plain-http request
  failed with a TLS error and never reached the plain listener, as without the setting; that the
  rewrite happens before the request is handed to the routing proxy is inferred from that error,
  since the kept records leave out what the routing proxy saw.
- *Chromium's `--host-resolver-rules`.* One browser process, Chromium only (executed: reach, cookies
  and HSTS matched the hosts-file rows).
- *A separate browser profile for the front.* A fresh profile started with no cookie and no HSTS
  entry in every run; nothing else about profiles was run.

**What the same profile shares between the two places, because the browser keys it by name:** the
cookie jar (executed), origin storage (executed for `localStorage`), and the HSTS entry (executed:
it persists and applies to the front's certificate too). The HTTP cache and service workers are
keyed the same way by the standards and were not run. Whether a session cookie issued through one
place is honoured through the other is the front research's question, not this one's.

**What the front's certificate must be under arm (i):** valid for the app's own host and chained to
an authority the developer's browser trusts, in a profile that may already hold the deployed app's
HSTS entry, where an error cannot be clicked through in Chromium or Firefox (section 4).

## 7. The registry validator's own check

`tools/spactl` was built from the worktree and `spactl registry validate <registry> --config
<platform-config> --offline` run eight times. Each registry was `contracts/registry.example.json`
cut to its first app with only `host` changed; each configuration was
`contracts/platform-config.example.json` with only `Policy:AllowedHostSuffixes` changed.

| `AllowedHostSuffixes` | `host` | Result |
| --- | --- | --- |
| `.localhost:8443` | `app1.localhost:8443` | valid |
| `.localhost:8443` | `localhost:8443` | refused, `host-suffix-not-allowed` |
| `localhost:8443` | `localhost:8443` | refused, `host-suffix-not-allowed` |
| `localhost:8443` | `app1.localhost:8443` | valid |
| `.localhost:8443` | `app1.localhost:5173` | refused |
| `.localhost:8443` | `app1.localhost` | refused |
| `.spa-poc.test:8443`, `.localhost:8443` | `app1.localhost:8443` | valid |
| `.localhost` | `app1.localhost` | valid |

The verification built `tools/spactl` again and re-ran rows 1 to 6 and 8 from files it derived
itself from the two contract examples, with the same seven results.

This is `HostPolicy.EndsWithSuffix` as written (`src/Platform.Registry/HostPolicy.cs:16-24`): a host
equal to the suffix never passes, and an undotted suffix must meet the host at a label boundary. The
schema's `host` pattern admits all eight hosts, and the suffix pattern admits all four suffixes
(`contracts/platform-config.schema.json:91-100`). The suffix is the cell's: a registry entry under
`.localhost:8443` exists only in a cell whose platform configuration lists it, and the validator's
message says so ("a new host suffix is a cell change, made by an operator"). No existing test names
a `.localhost` suffix (`Host_ends_with_an_allowed_suffix` and the test after it in
`tests/Platform.Registry.Tests/RegistryValidatorTests.cs` hold the rule with other names).

## 8. The redirect URI at the provider (read)

The gateway builds the callback from the host it saw, `https://{host}/signin-oidc` (the map's
Notes). Arm (i) keeps the app's one registered callback. Arm (ii) adds a second entry, so a client
whose registered callbacks include `https://app1.localhost:8443/signin-oidc`. What each provider's
documentation says of such a URI for a client with a secret:

| Provider | What its documentation says |
| --- | --- |
| Amazon Cognito | A callback URL must be absolute and pre-registered. "Amazon Cognito requires HTTPS over HTTP except for `http://localhost`, `http://127.0.0.1`, and `http://[::1]` for testing purposes only." For those three hosts it "accepts any port at runtime"; "Other hosts require an exact match". |
| Microsoft Entra ID | "Redirect URIs must begin with the scheme `https`, with exceptions for some localhost redirect URIs"; `https://localhost` is valid; the port "is ignored for the purposes of matching a localhost redirect URI" and "in all other cases, the port component is not ignored"; the page prefers `127.0.0.1` to `localhost`. It suggests "separate app registrations for development and production". |
| Okta | "The URIs must be absolute URIs"; a wildcard for subdomains exists and "is discouraged". The page read says nothing of https or of loopback names. |
| Keycloak | Read from its own page in the verification. For a client's valid redirect URIs, "Exact (case sensitive) string matching is used to compare valid redirect URIs. You can use wildcards at the end of the URL pattern"; a full wildcard `*` exists with "Please do not use it in production environments". The paragraph says nothing of https or of loopback names. Elsewhere the guide lists a client-policy executor, "Secure Redirect URIs Enforcer", that can validate "IPv4 and IPv6 loopback addresses, HTTP scheme, wildcards". The first session's search summary also said `127.0.0.1` is advised over `localhost` for native applications; that sentence was not found in the paragraph read. |
| PingFederate (documentation only) | The client's redirect URI field takes "a fully qualified URL"; "Wildcards are allowed, but you should make the URL as restrictive as possible"; the example is an https URL. The page read does not mention http or loopback names for this field. |

None of the pages read speaks of a name under `.localhost`. Cognito's and Entra's exceptions are
written for the literal loopback hosts, so `https://app1.localhost:8443/signin-oidc` is, to each
page read, an https redirect URI on an ordinary host with an explicit port.

## 9. Limits, and what a test would have to hold

**Limits.**

- Playwright's WebKit is not Safari. On Linux it is the WPE/GTK port on libsoup, which reads the
  distribution's bundle and keeps its own HSTS and cookie behaviour; on macOS it uses the system's
  network stack and the two ports already disagreed on one cookie row (section 3). Nothing here
  says what Safari does with HSTS on a `.localhost` name.
- Playwright's builds read trust differently from the shipped browsers: its Firefox ignored a policy
  file a release Firefox is documented to read, and its Chromium on Linux was given the authority
  through the NSS database at `$HOME/.pki/nssdb`, which Chromium's documentation calls the older
  location.
- A Linux container does not show macOS's resolver, its keychain, its port rules or its hosts-file
  caching. The trust table, every HSTS row and every row with a trusted certificate are Linux
  observations. On macOS only resolution, plain-http cookies, certificate errors and binds were
  executed, in Chromium and WebKit.
- Playwright's Firefox 155.0 did not start on this macOS 27 workstation: the process exited with
  "Could not find profile folder" for a temporary profile, a scratch profile and one under the home
  directory, inside and outside the command sandbox. Firefox has no macOS observation here.
- The rig's listeners are not the gateway. They send its cookie and HSTS lines and nothing else of
  its response, so nothing here shows the gateway's behaviour.
- Every run was by hand, once or twice, on one machine, and none is evidence. The verification's
  repeat of two runs is a second run by hand and changes nothing about that. In particular nothing
  here counts toward the lines `contracts/support-statement.md` records as owed for Firefox and
  WebKit.
- Every browser run used a fresh or a single-purpose profile with default settings. A browser set
  to restore its previous session, a profile with extensions or a managed policy, and private
  windows were not run.

**Observations a test would have to hold, if the spec comes to rest on them.** Each is stated as the
assertion, with the precedent in the tree that could carry it.

1. A name under the workstation-only suffix reaches loopback with no hosts entry, per engine and per
   operating system the spec names. No test resolves a `.localhost` name today.
2. Under a trusted certificate for the name, the four cookies are stored with their attributes,
   returned on same-origin requests and hidden from script, per engine. `PlaywrightEngines` and
   `RoutingProxy` in `tests/e2e/Stack/FragmentsBrowsers.cs` launch the three engines with
   `IgnoreHTTPSErrors = false` against the deployed stack only.
3. Which engines send the `Secure` cookies to plain http on another port of a `.localhost` name, and
   on which kinds of request (a navigation, a link, a `fetch` or a subresource from the https page,
   a same-origin request from the plain port's own page), if the spec says anything of a dev
   server's own port under arm (ii).
4. After one https response from the name, plain http on another port of it is rewritten, for a
   name that is not under `.localhost`; and per engine whether a `.localhost` name is exempt. This
   needs real trust in the test, or the assertion passes falsely (section 4's control).
5. A certificate error on the name offers a way on before the entry and none after it, per engine,
   on the same name.
6. `app1.localhost:8443` passes the validator under `.localhost:8443` and bare `localhost:8443`
   never does: a row in `tests/Platform.Registry.Tests/RegistryValidatorTests.cs`, with no browser.

**What the facts leave open for the name decision,** stated as the differences and no more:

- Arm (i) keeps one registry entry, one client and one callback, and the app's own cookies and
  storage; it needs the name moved (administrator rights for a hosts line, or a per-browser
  setting), a leaf key for the app's own host on the workstation, the app's own port (443 means a
  wildcard bind, a published container port or elevated rights on this macOS), and it leaves the
  year of HSTS on a name whose certificate errors cannot then be passed.
- Arm (ii) needs no resolution help in any engine run and no administrator rights to bind 8443; it
  needs a cell whose configuration allows the suffix, a second entry and a callback registered for
  it, a certificate for a `.localhost` name trusted in each browser's own store, and it gives
  Chromium and Firefox a name on which a plain-http port of the same name receives the session
  cookie (from Firefox on every request run, from Chromium on a navigation to that port and on its
  own pages' requests) and on which HSTS does not rewrite plain http, while WebKit on Linux treats
  the name like any other.
- Who may hold either certificate or authority in an estate is the name decision's, not this
  finding's.

## 10. Executed and read

**Executed on 2026-12-18.** The rig is `docs/research/app-host-on-a-workstation/`: `Dockerfile`,
`make-certs.sh` (two throwaway authorities and leaves, written to a directory outside the
repository that was deleted after the runs; the authorities' keys are deleted as soon as the leaves
are signed),
`entry.sh` (writes the authority into the container's own stores) and `rig.mjs`. The records each
run printed are in `results/` beside it, one JSON object per observation, holding cookie names and
attributes, header-derived outcomes and error text, and no value.

| Run | Where | Records |
| --- | --- | --- |
| Which store each engine reads: five runs, one store each | container | `results/trust-*.jsonl` |
| Arm (ii): resolution, certificate error, cookies, HSTS, restart, plain-http cookies | container, trusted | `results/a-localhost.jsonl` |
| Arm (i) by a hosts line: the same, and the switch | container, trusted | `results/b-hosts.jsonl` |
| Arm (i) by a browser proxy setting: cookies, HSTS, restart, the switch | container, trusted | `results/c-proxy.jsonl` |
| Arm (i) by `--host-resolver-rules`: reach, cookies, HSTS, Chromium only | container, trusted | `results/d-rules.jsonl` |
| Resolution and plain-http cookies, Chromium and WebKit | this workstation, no TLS | `results/n-http.jsonl` |
| Certificate error with no trust, and the ignored-errors control | this workstation, untrusted | `results/n-certerror.jsonl` |
| Cookies over https with errors ignored by a switch (cookie arm only) | this workstation, untrusted | `results/n-cookies-ignored.jsonl` |
| The system resolver for the four names (`getaddrinfo`, `dscacheutil`) | this workstation | section 1 |
| Binds of 80, 443, 1023, 18443 and 28443 on four addresses; a container published on `127.0.0.1:443` | this workstation | section 5 |
| `spactl registry validate --offline`, eight cases | this workstation | section 7 |
| Ownership and mode of `/etc/hosts`; absence of `/etc/resolver` | this workstation, read-only | section 1 |

Two things about the runs themselves. The stand-in for arm (i) was changed from `app1.spa-poc.test`
to `app1.estate.test` after the first probe (section 1), and every record kept is from after the
change. On the workstation the rig's ports were moved up by 10000 because other processes held 5173
and 8443. Every container and process the rig started was stopped by name or exited by itself.

**Verification, executed on 2026-12-18 by a second session.** New throwaway authorities and leaves
were made for it in a scratch directory outside the repository and deleted afterwards.

| Run | Where | Records |
| --- | --- | --- |
| Arm (ii) again: `cookies` and `hsts`, with the two added scenarios `cert-base` and `page-plain` | container, trusted | `results/v-localhost.jsonl` |
| Arm (i) by a hosts line again: `cookies`, `hsts` and `persist`, with `cert-base` and `page-plain` | container, trusted | `results/v-hosts.jsonl` |
| The system resolver for the four names; binds of 80, 443, 1023, 1024, 8443, 18443 and 28443 on four addresses, with the error name | this workstation | sections 1 and 5 |
| A container published on `127.0.0.1:443`, asked by a raw socket and stopped by name | this workstation | section 5 |
| `getent hosts` for three names in a fresh container | container | section 1 |
| `spactl registry validate --offline`, seven of the eight cases, from files derived again | this workstation | section 7 |

The records of the two repeated runs were compared with `results/a-localhost.jsonl` and
`results/b-hosts.jsonl` by a script, keyed on scenario, engine, name and step: 54 and 51 shared
rows, none differing. Not repeated: the trust-store matrix, the
browser proxy setting and resolver-rules arms, the switch, `persist` under `.localhost`, and every
browser run on the workstation itself, the failed launch of Firefox included. The quotations from
the RFCs, the Fetch Standard, Secure Contexts, the cookie draft, MDN, Mozilla's policy templates,
the Chrome Root Store FAQ, Chromium's HSTS page and intent to ship, the WebKit bug, and Cognito's,
Entra's, Okta's and Ping's pages were each matched against the source again; Apple's page was
opened and holds no statement on a password prompt; the Keycloak page was read for the first time;
and the repository line references were opened.

**Read on 2026-12-18, not run.**

- Repository, at `ff37cff6`: `src/Platform.Identity/CookieOptionsSetup.cs`,
  `src/Platform.Security/PlatformAntiforgery.cs`, `src/Platform.Identity/OidcOptionsSetup.cs`,
  `src/Platform.Security/SecurityHeaders.cs`, `src/Platform.Registry/HostPolicy.cs` and
  `RegistryValidator.cs`, `src/Platform.Hosting/HostResolution.cs`, `tools/spactl/Commands.cs`,
  `tools/scripts/poc/certs.sh`, `tools/scripts/tunnel.sh` (header), `tools/scripts/verify-tunnel.sh`
  (the hosts-line checks), `tests/e2e/Stack/FragmentsBrowsers.cs`, `contracts/registry.schema.json`,
  `contracts/platform-config.schema.json`, `contracts/http-contract.md` (Cookies), and the map #1881.
- RFC 6761, sections 6.2 and 6.3: https://www.rfc-editor.org/rfc/rfc6761.html
- RFC 6797, sections 6.1.1, 6.1.2, 8.1 to 8.4 and 12.1: https://www.rfc-editor.org/rfc/rfc6797.html
- Fetch Standard, main fetch, the step that sets the scheme to https for a known HSTS host:
  https://fetch.spec.whatwg.org/
- Secure Contexts, W3C Candidate Recommendation Draft of 10 November 2023, section 3.1:
  https://www.w3.org/TR/secure-contexts/ ; and the draft it cites,
  draft-ietf-dnsop-let-localhost-be-localhost-02, expired:
  https://datatracker.ietf.org/doc/html/draft-ietf-dnsop-let-localhost-be-localhost
- draft-ietf-httpbis-rfc6265bis-22, sections 4.1.2.5, 4.1.3 and 5.7 (the first 100,000 characters of
  the page; sections 4.1.2.5 and 4.1.3.2 again from the text form in the verification):
  https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis
- MDN, `Set-Cookie`: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie ;
  MDN, State Partitioning: https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_Partitioning
- Chromium: "Intent to Ship: Ignore Strict-Transport-Security for localhost",
  https://groups.google.com/a/chromium.org/g/blink-dev/c/WJnjKYY2iSs ; the Chrome Root Store FAQ,
  https://chromium.googlesource.com/chromium/src/+/main/net/data/ssl/chrome_root_store/faq.md ;
  Linux certificate management,
  https://chromium.googlesource.com/chromium/src/+/main/docs/linux/cert_management.md ; the HSTS
  page, https://www.chromium.org/hsts/
- WebKit bug 282054, "HSTS should ignore strict-transport-security response headers from localhost",
  status NEW, last changed 2024-11-08: https://bugs.webkit.org/show_bug.cgi?id=282054
- Mozilla policy templates, `Certificates`: https://mozilla.github.io/policy-templates/ . Mozilla's
  support page on certificate authorities did not load and is not relied on.
- Apple, "Change the trust settings of a certificate in Keychain Access on Mac":
  https://support.apple.com/guide/keychain-access/change-the-trust-settings-of-a-certificate-kyca11871/mac
- Amazon Cognito, app client terms:
  https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-client-apps.html
- Microsoft Entra, redirect URI restrictions: https://learn.microsoft.com/en-us/entra/identity-platform/reply-url
- Okta, OIDC app integration wizard:
  https://help.okta.com/en-us/content/topics/apps/apps_app_integration_wizard_oidc.htm
- Keycloak, Server Administration Guide, "Valid Redirect URIs" under a client's access settings,
  read in the verification (the first session reached only a search summary):
  https://www.keycloak.org/docs/latest/server_admin/index.html
- ASP.NET Core's `OpenIdConnectOptions.cs` on its main branch, read in the verification for the
  nonce cookie's lifetime (`NonceLifetime`, fifteen minutes, as the rig's line has it):
  https://github.com/dotnet/aspnetcore/blob/main/src/Security/Authentication/OpenIdConnect/src/OpenIdConnectOptions.cs
- PingFederate 13.1 documentation, "Configuring OAuth clients", documentation text only:
  https://docs.pingidentity.com/pingfederate/13.1/administrators_reference_guide/pf_configuring_oauth_clients.html

**Not done, and why.**

- Chromium and WebKit on macOS with a trusted certificate, and so every HSTS row on macOS: both read
  the keychain, which the ticket rules out touching.
- Firefox on macOS: Playwright's build did not start (section 9).
- Safari, Chrome, Edge and release Firefox: not driven; the engines are Playwright's builds.
- Whether macOS asks for a password when an authority is trusted in the login keychain: not run and
  not stated on the page read.
- Each browser's own control for removing one HSTS entry: not run, and no vendor page describing it
  was found.
- That Safari takes its trust from the system's keychains: assumed, no Apple page read.
- A Mozilla page on why Firefox does not rewrite plain http on a `.localhost` name, and the rule by
  which Chromium withholds the cookies from an https page's `fetch` and image to the plain port:
  not read.
- A socket opened in WebKit against the rig's listener with no HSTS entry, as a control for its
  socket row; whether Firefox still marks a `.localhost` name after `max-age=0`.
- A browser set to restore its previous session, for the restart row.
- A `WebSocket` from the https page to a plain-http port of the same name.
- A sibling pair under `.localhost` for the cross-site cookie row; the `SameSite=None` login-state
  cookies of the `pingfederate` profile; the HTTP cache and service workers across the two places.
