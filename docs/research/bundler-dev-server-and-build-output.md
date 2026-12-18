# A bundler's dev server and build output: Vite and webpack behind another host, under the baseline policy and against the release layout

- **Ticket:** #1884, "A bundler's dev server and build output: what Vite and webpack do behind
  another host, under the baseline policy and against the release layout", a research ticket of the
  map #1881, "Wayfinder: workstation loops, an adopter's app developer and API owner working on a
  workstation against an app the gateway serves".
- **Date:** 2026-12-18.
- **Branch:** `research/bundler-dev-server-and-build-output`, cut from origin/main at `ff37cff6`,
  pushed and never merged. Every `file:line` below is at that commit.
- **Method:** executed on one macOS workstation (Darwin, arm64) with node 22.22.0, npm 10.9.4, the
  .NET SDK 10.0.401 (ASP.NET Core runtime 10.0.12) and Playwright 1.63.0 driving its own headless
  builds: Chromium 153.0.8010.12, Firefox 155.0 and WebKit 26.6. The bundlers are Vite 8.4.4 (on
  Rolldown 1.5.1), webpack 5.114.1 with webpack-dev-server 6.4.1, `@vitejs/plugin-react` 6.3.1 and
  `@vitejs/plugin-legacy` 8.2.5, installed from the npm registry into a scratch directory outside
  the repository; the rig's README lists every package and version. **No gateway ran**, as the ticket rules: a plain TLS
  reverse proxy stood in for a front, a static server that answers as
  `src/Platform.Hosting/Assets.cs` does and sends the response headers of
  `contracts/http-contract.md:216-249` stood in for the deployed document, and an echo server stood
  in for an upstream. The app's host was `app1.spa-rig.test`; the identity provider origin in
  `form-action` was the placeholder `https://idp.spa-rig.test`, and no identity provider ran. The
  browsers reached the name through a forward proxy of the rig's own (CONNECT to a loopback port),
  with certificate errors ignored, because the certificate was made for the run and trusted by no
  store; a control run showed each engine a secure context under the name with a `wss` socket
  open, before anything was measured. Nothing was intercepted in a page (no `page.route`, no
  `bypassCSP`); the one thing added to a page was a listener for `securitypolicyviolation` events.
  Request headers were read at the servers, never in the browser. `curl` was not used: in this
  sandbox it is proxied and answered on the `Host` header, so every request whose `Host` mattered
  came from a browser or from node's own client. Playwright's Firefox build started only with
  `CFFIXED_USER_HOME` pointed at a scratch directory. Read, not run: the repository files cited,
  the installed packages' sources and READMEs, and the bundlers' own documentation pages listed in
  the last section, which were read through a fetch tool that summarises a page, so a quotation
  from them is that tool's and was checked against the installed source where the last section
  says so. **Not done:** no AWS call, no credential step,
  no `terraform` command and no read of the deployed cell (the `aws-mcp` connector failed to
  connect); no container was started, though Docker 29.9.1 is present; no `spactl` command ran, because
  every verb that reads a release needs the bucket, so what a publish would refuse is read from
  the contract; nothing ran against the hermetic cell; no hosts file, keychain or trust store was
  touched; PingFederate is not involved. No session exists anywhere in the rig: sign-in is the
  front's research and tokens are the token research. The rig is in
  `docs/research/bundler-dev-server-and-build-output/`, with what it takes to run it. A run by
  hand proves nothing; section 10 lists the observations a test would have to hold.
- **Limits:** Playwright's builds are not the browsers a person installs. Its Chromium is a
  Chromium build and not Chrome, its Firefox is not the shipped Firefox, and its WebKit is not Safari; all
  ran headless, on one macOS workstation, on one day. `contracts/support-statement.md:27` records
  Firefox and WebKit as owed, and nothing here changes that line.
- **Checked:** a second agent, which did not write the finding, re-ran the rig from its scratch
  copy on 2026-12-18 and compared the outcomes with the tables below: the control, thirteen of
  the `dev.mjs` scenarios (ten of them in all three engines), `builds.mjs`, eight `served.mjs`
  scenarios, `client.mjs` in both modes, `proxy.mjs` for both bundlers and the content-type
  program. Every outcome re-run matched. It added what is marked "second pass" below: the handshake
  with no forward proxy (`rig/ws-direct.mjs`), six more changes of one file each to the builds
  (`rig/builds-more.mjs`), the cache header webpack-dev-server sends on files webpack marks
  immutable, and the documentation re-read from its source files.

## Answer in brief

1. **Both dev servers refuse the app's host at their stock settings, and one setting each admits
   it.** Vite answers `403` naming `server.allowedHosts`; webpack-dev-server answers `403 Invalid
   Host header`. With the host listed, both serve the page through the front in all three engines.
   A front that rewrites `Host` to the dev server's own address passes both checks with no
   setting.
2. **Vite's hot-reload socket follows the page; webpack-dev-server's does not.** Vite's client
   opens `wss://{page host}/` with a `token` query parameter, so it goes through the front and is
   same-origin. webpack-dev-server's client keeps the dev server's own port
   (`wss://{page host}:8080/ws`), which the front does not answer, until
   `client.webSocketURL: 'auto://0.0.0.0:0/ws'` is set. With those settings a module edit and a
   stylesheet edit reached the page in place, in all three engines, for both bundlers.
3. **The hot-reload handshake carries `Origin` in all three engines and `Sec-Fetch-Site` in two.**
   Chromium 153 sent no `Sec-Fetch-*` header on the upgrade. Firefox 155 and WebKit 26.6 sent
   `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Mode: websocket`. All three sent both `__Host-`
   cookies the document had set, the `SameSite=Strict` one included. The same was seen with no
   forward proxy, and with Playwright's full Chromium build in its new headless mode as with its
   headless shell. This is handed to the upstream-streams decision as an observation of these
   builds, not of Chrome or Safari, and decides nothing there.
4. **Neither dev server sends the gateway's header set, and each sends some the gateway never
   would.** Vite echoes `Access-Control-Allow-Origin` to any loopback origin; webpack-dev-server
   sends `X-Powered-By`, no `Access-Control-*` header, and
   `Cache-Control: public, max-age=31536000, immutable` on the files webpack marks immutable: the
   emitted image and font, and most of its hot-update files. It sent a
   `Cross-Origin-Resource-Policy` of its own on every
   response when the front rewrote `Host`, and on none when the host was listed. At its defaults
   webpack-dev-server also listens beyond loopback.
5. **Under the enforced baseline policy, Vite's dev mode needs inline style and nothing else;
   webpack's needs `eval` until one setting changes.** Vite injects every imported stylesheet as a
   `<style>` element, so a page has no CSS until `style-src` gains `'unsafe-inline'`, which the
   registry schema admits. webpack's default dev `devtool` is `eval`: the page never starts, and
   no registry `csp` can grant it; with `devtool: 'source-map'` the need is gone. In both, the
   hot-reload socket on the page's own origin is inside `connect-src 'self'` in all three
   engines.
6. **One thing observed can run under no policy the registry admits, and two more need a source
   the baseline lacks.** webpack's `eval` dev `devtool` needs `'unsafe-eval'`. A build made with
   `@vitejs/plugin-legacy` does not run at all under the bare baseline; with the plugin's four
   published hashes in `script-src` it ran in all three engines, but on its legacy chunks, because
   its modern entry begins with a static `import 'data:text/javascript,...'` and `data:` is
   rejected in `script-src`. The plugin's README says its hashes can change between minor
   versions. `@vitejs/plugin-react` injects an inline script in dev that the
   baseline blocks; a hash source would be admissible (not run), `'unsafe-inline'` never.
7. **A stock Vite build fits the release layout with no setting; webpack fits once told where to
   put things.** `index.html` at the root, everything the bundler emits under `assets/` with a
   content hash, files from the copied directory unhashed at the root. webpack with no
   configuration emits `main.js` and no `index.html`.
8. **Two builds of the same source were byte-identical, in the same directory and in another.**
   A changed module gave a new name and left every other `assets/` path with the same bytes. Both
   builds ran on this workstation from one set of installed packages; another machine, operating
   system or lock file was not tried.
9. **Two cases put other bytes behind an `assets/` path the earlier build also holds.** A file
   copied in unhashed under `assets/`, when it changes; and a source map, after a change that
   minification removes (a comment, or white space): the chunk keeps its name, so
   `assets/{chunk}.js.map` keeps its name with other bytes. The write-once claim
   (`contracts/s3-layout.md:60-76`) refuses a release in both cases, as read; no publish ran. A
   changed module of the entry, and five further kinds of change in the second pass, gave no third
   case.
10. **A base path other than `/` breaks under the document fallback.** A relative base (`./`, or
    webpack's `publicPath: 'auto'`) loads at `/` and fails at any deep link, where the document
    is served and its relative asset paths answer `404 not_found`. An absolute base names keys
    the release does not hold, unless it is a fragment's `/fragments/{fragmentId}/`; that
    sentence is read from the layout and from the built files, and no absolute base was served.
11. **Under the gateway's headers a stock build of either bundler ran in all three engines, less
    three things.** Small assets the bundler inlines as `data:` are refused by `img-src` and
    `font-src` (grantable, and the bundler can be told not to); a `<style>` element or `style`
    attribute written by script is blocked (`el.style`, a constructable stylesheet and an emitted
    CSS file are not); a `blob:` worker is blocked, by `script-src` standing in for the absent
    `worker-src`. A worker emitted as a file and every dynamic import ran.
12. **A published source map is permanent, cached for a year and readable by every signed-in user
    of the app**, as read; in the stand-in it was served as `text/plain`, `immutable`, with the
    sources inside. `spactl release publish` uploads every file under the directory and filters
    none.
13. **The reference client works in both bundlers as a `<script src>` from the copied directory
    and as a side-effect import, and in no form as a named or default import.** webpack's
    production build minifies the copy it is given, so its bytes are no longer the reference's.
    Vite's dev server serves a classic script from the sources that its build then leaves out.
14. **A stock dev-server proxy table passes the browser's `Cookie`, `Authorization`,
    `Sec-Fetch-*` and (on an unsafe method) `Origin` to the target unchanged, keeps the prefix,
    and printed no request header at its default level or at the verbose settings tried.** The `Origin` it passes
    is the dev server's own. The target's `Set-Cookie` and `Access-Control-*` headers reach the
    browser; Chromium and Firefox stored a `Secure` `__Host-` cookie set that way on
    `http://localhost`, and WebKit did not.
15. **A team holding only its draft app definition can compute every source of its policy but
    one**, the identity provider origin in `form-action`, and no `spactl` verb prints the merged
    header.

## 1. The dev server behind another host over https

The front (`rig/front.mjs`) listens with TLS as `app1.spa-rig.test` and sends every request, the
upgrade included, to the dev server on loopback, with `Host` unchanged.

| | Vite 8.4.4 | webpack-dev-server 6.4.1 |
| --- | --- | --- |
| Stock settings, `Host: app1.spa-rig.test` | `403`, `text/plain`: "Blocked request. This host ("app1.spa-rig.test") is not allowed", naming `server.allowedHosts` | `403`, body `Invalid Host header` |
| The setting that admits the host | `server.allowedHosts: ['app1.spa-rig.test']` | `devServer.allowedHosts: ['app1.spa-rig.test']` |
| With the front rewriting `Host` to the dev server's own address, stock settings | page and hot reload work | page loads; the socket still fails (next row) |
| Address the hot-reload client opens | `wss://app1.spa-rig.test/?token=...`, subprotocol `vite-hmr`: host and port from the page | `wss://app1.spa-rig.test:8080/ws`: host and scheme from the page, the dev server's own port |
| The setting that puts the socket on the page's origin | none needed | `devServer.client.webSocketURL: 'auto://0.0.0.0:0/ws'`, then `wss://app1.spa-rig.test/ws` |
| Hot reload through the front, host listed, socket on the page's origin | module edit and stylesheet edit applied in place; error overlay shown; Chromium, Firefox, WebKit alike | the same, in all three |

Read, from the installed sources and the documentation:

- Vite's default is `server.allowedHosts: []`, which admits `localhost`, names under `.localhost`
  and IP addresses; the check is skipped altogether when the dev server itself serves https
  (`server.https`). webpack-dev-server's default `'auto'` admits `localhost`, its `host` and
  `client.webSocketURL.hostname`.
- Vite's client builds the address from the page's host and port unless a port is configured, and
  when that socket fails with no port configured it falls back to the dev server's own address,
  past any reverse proxy. Vite 8 deprecates the connection settings under `server.hmr` in favour
  of `server.ws` (its own deprecation message, in the installed source); the old names still
  worked here.
- Vite's socket carries a `token` query parameter. Its value is in neither this finding nor the
  rig: the front's log keeps a query string's keys only.
- webpack-dev-server's default address, `wss://app1.spa-rig.test:8080/ws`, never left the
  browser's side of the rig: the forward proxy maps the name on port 443 only and refused the
  tunnel. What a browser whose resolver gives the name a loopback address would meet on that port
  (a TLS handshake against the dev server's plain listener) was not seen.

**The handshake, per engine**, as the front received it. The same headers arrived for Vite's
socket, for webpack-dev-server's, and for a bare `new WebSocket` in the control run. Second pass
(`rig/ws-direct.mjs`): the bare socket again from a page on `https://localhost:8443` with no
forward proxy, and in Chromium twice, as Playwright's headless shell and as its full build in the
new headless mode. The table was the same, with `Origin` the page's own.

| Engine | `Origin` | `Sec-Fetch-Site` | `Sec-Fetch-Mode` | `Sec-Fetch-Dest` | Cookies sent |
| --- | --- | --- | --- | --- | --- |
| Chromium 153.0.8010.12 | `https://app1.spa-rig.test` | not sent | not sent | not sent | both |
| Firefox 155.0 | `https://app1.spa-rig.test` | `same-origin` | `websocket` | `empty` | both |
| WebKit 26.6 | `https://app1.spa-rig.test` | `same-origin` | `websocket` | `websocket` | both |

"Both" is two cookies the front set on the document, shaped like the platform's pair
(`__Host-`, `Secure`, `HttpOnly`, `Path=/`, one `SameSite=Lax` and one `SameSite=Strict`). Read
beside it: `contracts/request-gate.md:33` makes a missing `Sec-Fetch-Site` on `/api` a rejection,
and the upstream-streams finding (`research/upstream-streams`) saw the gateway refuse a handshake
without it. Whether that matters to a hot-reload socket is not this ticket's: the map records that
no loop sends one through the gateway.

**A socket that goes round the front.** With Vite told to open `ws://localhost:5173` from the
https page, Chromium and Firefox opened it and hot reload worked; WebKit opened no socket and no
edit reached the page, and its console called the address insecure content that it blocked. In
this rig that socket also travelled through the forward proxy, which passes loopback names on; a
browser with no forward proxy was not run for this case.

**What the dev servers send of their own**, as header names seen at the front, and by direct
request for the `Origin` cases:

| | Vite | webpack-dev-server |
| --- | --- | --- |
| On every response | `Cache-Control: no-cache`, `ETag`, `Vary: Origin`, `Content-Type`; `Last-Modified` on files | `X-Powered-By`, `Accept-Ranges`, `Content-Encoding`, `Vary: Accept-Encoding`, `Content-Type` |
| A cache header | `no-cache` on everything | none on the document, `main.js` and the chunks; **`public, max-age=31536000, immutable`** on the emitted image and font, whose names are content hashes, and on the `*.hot-update.json` and `*.hot-update.js` files of three of the four rounds of edits in each of the two logs read (the third round, in order, carried none). Second pass, from the front's log. The rule is in the installed `webpack-dev-middleware` 8.9.1 (`dist/middleware.js:963-964`): it sends the header for an asset webpack's own asset information marks `immutable`, not for a name that looks hashed |
| Any header of the gateway's set (`contracts/http-contract.md:218-226`) | none | `Cross-Origin-Resource-Policy: same-origin` on every response in the one run where the front rewrote `Host` at stock settings (8 of 8), and on none in the runs with the host listed |
| A request naming a loopback `Origin` | `Access-Control-Allow-Origin` echoing it | no `Access-Control-*` |
| A request naming another `Origin`, the app's included | no `Access-Control-*` | no `Access-Control-*` |
| A preflight from an `Origin` that is not loopback | `204` with `Access-Control-Allow-Methods` and no `Access-Control-Allow-Origin` | `204`, no `Access-Control-*` |
| Content types | a stylesheet or an asset imported by a module is served as `text/javascript` | bundled into scripts |

Two more facts from the dev servers' own output. webpack-dev-server at its defaults printed an "On
Your Network" address: it listens beyond loopback. Vite printed "Network: use --host to expose".
Vite 8 also writes the page's console errors to the dev server's terminal.

Read beside the cache header: the asset endpoint's own are `private` on every response
(`src/Platform.Hosting/Assets.cs:62-74`). A front that passes webpack-dev-server's headers through
sends the browser a `public`, year-long cache header under the app's origin, at paths such as
`/{hash}.png`. Whether an engine kept such an entry, and whether a later page from the gateway
would ask for such a path, was not run.

## 2. The bundler's dev mode under the baseline policy

The front laid the gateway's response headers over every dev-server response, as the gateway lays
them over an upstream's (`src/Platform.Security/SecurityHeaders.cs:48-66`), enforced and then as
`Content-Security-Policy-Report-Only`. The fixture's own probes (an `eval`, a WebAssembly
instantiation, a `blob:` worker, a script-written `<style>`) are section 4's and are left out
here: this table is what the bundler's own dev mode asks for. "Admissible" and "could grant", here
and in section 4, mean that `contracts/registry.schema.json` does not reject the source. The
schema is the only place a source is checked: `src/Platform.Registry/RegistryValidator.cs:357-360`
reads `csp` once the schema has passed and adds no rule, and
`ContentSecurityPolicy.Merge` drops only a source that carries `;`, `,`, white space or a control
character. No registry write was made here.

| Need | Vite dev | webpack dev | Could a registry `csp` grant it (`contracts/registry.schema.json:213-243`) |
| --- | --- | --- | --- |
| `eval` | none | **yes, at the default `devtool` (`eval`)**: enforced, the page never starts, in all three engines; as Report-Only, 46 reports on one load in Chromium and in Firefox (WebKit raised none). None with `devtool: 'source-map'` | **never**: `'unsafe-eval'` is rejected in every directive |
| Inline script | none from Vite. **`@vitejs/plugin-react` adds one** in dev: blocked, the page throws "can't detect preamble" and renders nothing, in all three | none | `'unsafe-inline'` **never** in `script-src`; a hash source is admissible for a shell (not run) |
| Inline style | **yes**: each imported stylesheet is a `<style>` element. Enforced: no CSS at all and a stylesheet edit never reaches the page; the error overlay's element appears, with more inline-style refusals counted as it does, so its own styles are taken to be refused (inferred from the count, not looked at) | **yes with `style-loader`**; none with CSS extracted to files (`mini-css-extract-plugin`) | yes: `'unsafe-inline'` is rejected only in `script-src`. Run: with it in `style-src`, CSS and hot reload worked in both |
| Hot-reload socket | on the page's origin: inside `connect-src 'self'` in all three engines, WebKit included | at the default address (another port): outside `'self'`, reported as `connect-src`. On the page's origin with the setting of section 1: inside | a socket elsewhere needs its origin in `connect-src`; a source such as `ws://localhost:5173` is admissible (not run) |
| `data:` assets | none in dev: assets keep their URLs | yes, as in the build (section 4) | yes, outside `script-src` |

Run, enforced, with only admissible grants and each bundler's settings above: Vite with
`style-src 'unsafe-inline'`, and webpack with `devtool: 'source-map'` and extracted CSS, both
loaded and hot-reloaded a module and a stylesheet in all three engines.

Two facts about a nonce. Vite's `html.cspNonce` puts a nonce on the tags it writes, and its
documentation says the value must be replaced on every request. The gateway's header is one string
per entry (`SecurityHeaders.cs:21-32`, a cache keyed by the app), so a source an entry adds is the
same on every response.

Report-Only blocked nothing, as expected, and the two modes named the same directives, with two
engine differences: under Report-Only WebKit raised no event for `eval`, and in neither mode did it
raise one for the refused WebAssembly instantiation, which threw all the same. How each engine
delivers a report is `research/browser-release-health-and-csp-signals`' subject.

## 3. The production build against the release layout

`contracts/s3-layout.md:13-15` asks for `index.html` at the release root, `assets/**` as
immutable, and everything else revalidated. One fixture (`fx/`) was built by both bundlers: an
entry, a lazy chunk with its own stylesheet, a worker, an image and a font under each bundler's
inline limit and one of each over it, three files in the copied directory (`public/`), one of
them under `public/assets/`.

| | Vite, no build setting | webpack, no configuration file | webpack, configured |
| --- | --- | --- | --- |
| `index.html` at the root | yes | **none emitted** | yes, from `html-webpack-plugin` |
| Emitted by the bundler | `assets/{name}-{hash}.{ext}`: entry, chunks, stylesheets, worker, the large image and font | `main.js`, `480.js` at the root, **no hash** | `assets/{name}.{contenthash}.{ext}` once `output.filename`, `chunkFilename`, `assetModuleFilename` and the CSS plugin's names say so |
| Copied in | `public/**` to the same path, unhashed: `bff-client.js`, `favicon.svg`, `robots.txt` at the root, **`assets/logo.svg` under `assets/`** | n/a | the same, through `copy-webpack-plugin` |
| Small image and font | inlined as `data:` under 4096 bytes (`build.assetsInlineLimit`, the default in the installed source) | n/a | inlined as `data:` under 8096 bytes with `type: 'asset'` (the default in the installed source) |

**Builds compared**, file by file by SHA-256 (`rig/builds.mjs`), for both bundlers with the same
result:

| Second build | `assets/` paths in both with other bytes | Other paths with other bytes |
| --- | --- | --- |
| Same source, same directory, fresh process | none; all 12 files identical | none |
| Same source, copied to a deeper directory elsewhere | none; all 12 identical | none |
| One module changed | none: the entry chunk has a new name, every other asset the same name and bytes | `index.html` |
| The file copied in under `assets/` changed | **`assets/logo.svg`** | none |
| Source maps on, a comment added to one module | **`assets/{chunk}.js.map`** (section 5) | none |

No emitted file, map or not, held an absolute path of the build directory.

Second pass (`rig/builds-more.mjs`), six more changes of one file each, for both bundlers,
without maps and with hidden maps: a lazy chunk's stylesheet, the entry's stylesheet, a lazy
module, the worker, the large image, and white space alone in a module, each built and compared
with the first build in the same way. The first five gave no `assets/` path other bytes, with
maps or without: each changed file took a new name, and so did each file that names it. White
space alone changed nothing without maps, and with maps it is the comment case again: the chunk's
`.js.map` kept its name with other bytes. "The same source" in the
first two rows means the same files, the same installed packages and the same node on this
workstation; the builds were not repeated on another machine or operating system.

Read against the contract: an `assets/` URL "names the same bytes in its namespace, across every
release", and `spactl` holds it with a claim per `assets/` key whose digest must match, or the
release is refused and nothing is written under that key (`s3-layout.md:60-76`). So the two bold
rows are refusals, by reading; no publish ran. A path outside `assets/` has no claim and is
`no-cache` (`s3-layout.md:87-90`), so a changed `robots.txt` or `bff-client.js` at the root is
an ordinary release.

**A base path other than `/`.** Built with each, then read, and two served (section 4's stand-in):

| Setting | What the build references | Under the layout |
| --- | --- | --- |
| Vite `base: '/sub/'` | `/sub/assets/...`, `/sub/bff-client.js`; the files are where they were | the keys `sub/...` are not in the directory built; and a file under `sub/assets/` would not be under the release's `assets/` (`Assets.cs:258`). Read, not run |
| Vite `base: './'` | `./assets/...` | **run:** at `/orders/42` the document is served by the fallback (`Assets.cs:171`), then `/orders/assets/...` and `/orders/bff-client.js` answer `404 not_found`; nothing runs, in all three engines |
| webpack `publicPath: 'auto'` | `assets/...`, relative | **run:** the same failure at `/orders/42` |
| webpack `publicPath: '/sub/'` | `/sub/assets/...` for what webpack emits; the template's own `/bff-client.js` is left as written | as Vite's `/sub/` |
| either, `/fragments/frag-one/` | `/fragments/frag-one/assets/...` | the path a fragment's release is served under (`s3-layout.md:27-29`), `{rest}` under `assets/`. Read, not run |
| either, `/` (the default) | `/assets/...` | **run:** `/orders/42` loads and runs |

**Content types.** The gateway derives the type from the extension with ASP.NET Core's
`FileExtensionContentTypeProvider` and nothing else (`Assets.cs:82`, `:276`;
`s3-layout.md:85-86`). The same class, run here on runtime 10.0.12 by a scratch program of four
lines that the rig's README holds, gave:

| Extension | Type | Extension | Type |
| --- | --- | --- | --- |
| `.html` | `text/html` | `.map` | `text/plain` |
| `.js`, `.mjs` | `text/javascript` | `.json` | `application/json` |
| `.css` | `text/css` | `.wasm` | `application/wasm` |
| `.svg` | `image/svg+xml` | `.webmanifest` | `application/manifest+json` |
| `.png`, `.jpg`, `.gif`, `.webp`, `.avif` | their `image/` types | `.ico` | `image/x-icon` |
| `.woff2`, `.otf` | `font/woff2`, `font/otf` | `.woff`, `.ttf` | `application/font-woff`, `application/x-font-ttf` |
| `.txt` (a `.LICENSE.txt` included) | `text/plain` | `.gz` | `application/x-gzip` |
| `.cjs`, `.br`, `.vtt`, `.jsonld`, `.glb`, `.tsx`, `.vue`, `.yaml` | `application/octet-stream` (unknown) | `.ts`, `.jsx` | `video/vnd.dlna.mpeg-tts`, `text/jscript` |

Everything either build emitted was served by the stand-in under these types with `nosniff` and
accepted by all three engines as a document, a script, a module, a worker, a stylesheet and an
image. The fixture's two font files are not fonts (random bytes under a `.woff2` name), so for a
font only this was seen: the large one was requested and served as `font/woff2` with no
violation, and no engine could decode it. No type carries a charset; a non-ASCII string literal in the source arrived intact
from both builds in all three engines. Whether the gateway image's runtime has this same table was
not checked.

## 4. The build served under the gateway's headers

The stand-in (`rig/standin.mjs`) serves a build directory as `Assets.cs` serves a release prefix:
the fallback to `index.html`, `404 not_found` otherwise, the type from the extension, the two
cache policies by path, and the header set, enforced or Report-Only. Results were the same in
Chromium, Firefox and WebKit unless a row says otherwise.

| Mechanism | Baseline, enforced | Directive in the violation | With an admissible grant |
| --- | --- | --- | --- |
| The bundler's entry, chunks and stylesheets | run. Neither bundler put an inline script or style in `index.html` | none | none needed |
| `@vitejs/plugin-legacy` at its defaults | **nothing runs.** `index.html` gains four inline scripts, and the two a current engine evaluates are refused; the modern entry's static `import 'data:text/javascript,...'` is refused, so the entry module never evaluates. As Report-Only the same build ran whole, on its modern chunks | `script-src-elem` (inline; `data`) | With the plugin's four published hashes in `script-src` (admissible): **it ran in all three engines, on the legacy chunks.** The `data:` import was still refused, the plugin's inline fallback then loaded its polyfills and SystemJS entry, and the lazy chunk's stylesheet was no longer applied (more inline-style refusals). `data:` in `script-src` is rejected by the schema; a nonce source and `'strict-dynamic'` are not, and neither was tried. The plugin's README says the hash values "could change between minor versions", so an entry that lists them follows the plugin's version (read) |
| An asset inlined as `data:`, from script or from CSS | image not loaded; the font's `data:` URL refused | `img-src`, `font-src` | `data:` in `img-src` and `font-src`: the image loads and the font's URL raises no violation (the fixture's font is not a font, so none was ever decoded). Or the bundler told not to inline (`build.assetsInlineLimit: 0`; `asset/resource`), not run |
| A `<style>` element written by script | not applied | `style-src-elem` | `'unsafe-inline'` in `style-src`: applied |
| A `style` attribute written by script (`setAttribute`) | not applied | `style-src-attr` | the same grant |
| `element.style.x = ...` | applied | none | none needed |
| A constructable stylesheet (`adoptedStyleSheets`) | applied | none | none needed |
| A lazy chunk's stylesheet, added as a `<link>` by the bundler's runtime | applied | none | none needed |
| webpack with `style-loader` in the production build | **no CSS at all** | `style-src-elem` | `'unsafe-inline'` in `style-src`: all applied |
| A worker emitted as a file under `assets/` | runs; requested with `Sec-Fetch-Dest: worker`, served `text/javascript` | none | none needed |
| A `blob:` worker: by hand, or Vite's `?worker&inline` in a build | refused | **`worker-src`** in all three, with no such directive in the policy: Chromium's message says `script-src` is the fallback | an entry cannot add `worker-src` (not one of the ten). `blob:` in `script-src` is admissible: with it both ran |
| A dynamic `import()` | runs; Vite adds `<link rel="modulepreload">`, webpack adds a `<script>` | none | none needed |
| `new Function` | throws | `script-src` | never |
| `WebAssembly.instantiate` | throws | `script-src` in Chromium and Firefox; WebKit raised no event | `'wasm-unsafe-eval'` in `script-src` is not rejected by the schema: with it, it ran |

Three notes. The composition research (`research/runtime-composition-same-origin`, section 10)
read runtime `<style>` injection as blocked with constructable stylesheets and emitted CSS files
as the ways round; the rows above ran that and agree. Vite marks its script and stylesheet tags
`crossorigin`, so the browser asks for them with `Sec-Fetch-Mode: cors`, where webpack's go out
`no-cors`; both are same-origin requests. And the Vite documentation itself says not to allow
`data:` in `script-src`.

As Report-Only the same page ran everything and reported the same directives, with the WebKit
differences of section 2.

## 5. Source maps

| Setting | Where the map goes | Reference in the chunk | Sources inside |
| --- | --- | --- | --- |
| Vite, default | none | | |
| Vite `build.sourcemap: true` | `assets/{chunk}-{hash}.js.map`, beside every script chunk and worker; none for CSS | `//# sourceMappingURL=` | yes; `sources` relative to the map |
| Vite `'hidden'` | the same files | none | yes |
| Vite `'inline'` | inside the chunk, as a `data:` URI | inline | yes |
| webpack, production default (`devtool: false`) | none | | |
| webpack `'source-map'` | `assets/{name}.{hash}.js.map` and `.css.map`, beside each | comment | yes; `sources` as `webpack:///./src/...` |
| webpack `'hidden-source-map'` | the same files | none | yes |
| webpack `'nosources-source-map'` | the same files | comment | no |

With Vite, `true` gives every script chunk a new name, because the reference is part of what is
hashed; `'hidden'` keeps the names of a build without maps.

**The same-name case.** A comment added to one module leaves its minified chunk byte-identical, so
the chunk keeps its name, and the map beside it keeps its name with other bytes. Run: this
happened with Vite's `true` and `'hidden'`, and with webpack's `'source-map'`,
`'hidden-source-map'` and `'nosources-source-map'` (a map without sources still records
positions). With Vite's `'inline'` the map is part of the chunk, so the chunk's name changed
instead.

**Under the layout**, as read: a map under `assets/` is an `assets/` key like any other. It is
claimed at publish and its URL is bound to those bytes for good, a failed publish included
(`s3-layout.md:60-76`); nothing but the teardown principal deletes under `apps/`
(`s3-layout.md:39-55`); it is cached for a year as `immutable` and needs a session like every
asset (`s3-layout.md:87-90`). `spactl release publish` takes every file under the directory
(`tools/spactl/Commands.cs:1112-1115`), so a map in the build directory is published. Run, in the
stand-in only: a page fetched its own `assets/index-{hash}.js.map` and got `200`, `text/plain`,
`private, max-age=31536000, immutable`, with `sourcesContent` inside. The stand-in has no session,
so "served behind the session" is read, not seen. webpack's documentation says of `source-map`
that the server should refuse the map to normal users, and of `hidden-source-map` that the map
should not be deployed to the web server.

The options these facts leave: a map in the release (permanent, readable by every signed-in user
of the app, and able to refuse a release whose only change is a comment); a map kept out of the
directory that is published (nothing in `spactl` does that for a team); a map without sources; or
an inline map, which is larger and renames its chunk.

## 6. The reference client as it stands

`client/bff-client.js` is a classic script: one immediately invoked function in strict mode that
sets `window.BffClient`, with no `import` or `export`. Six ways of taking it (`fx-client/`), in
each bundler's dev server behind the front and in its build under the stand-in, baseline enforced,
in Chromium (what a bundler emits does not depend on the engine):

| How the app takes it | Vite, dev | Vite, build | webpack, dev | webpack, build |
| --- | --- | --- | --- | --- |
| `<script src="/bff-client.js">`, file in the copied directory | global set | global set; copied to the root, **same bytes as the reference**, unhashed, so `no-cache` | global set | global set; copied to the root, **minified: other bytes than the reference** |
| `<script src="/src/bff-client.js">`, file among the sources | **global set** | **`404`**: the build warns that the tag "can't be bundled without type="module" attribute" and leaves the file out | `404` | `404` |
| `import './bff-client.js'` | global set | global set; the client is inside the entry chunk, minified, under `assets/` | global set | the same |
| `import { session } from './bff-client.js'` | page fails: the module "does not provide an export named 'session'" | **build fails**: `MISSING_EXPORT` | no message; `session` is `undefined` at run time, global set | the same, no warning |
| `import BffClient from './bff-client.js'` | page fails, as above | **build fails**: `MISSING_EXPORT` | no message; the import is an empty object, not the client; global set | the same |
| `import url from './bff-client.js?url'`, then a `<script>` element (Vite only) | global set | global set; emitted as `assets/bff-client-{hash}.js`, same bytes as the reference | n/a | n/a |

In every row where the global was set it was frozen and held `session`, `api`, `login`,
`fragmentLogin` and `logout`, and the baseline raised no violation.

`rig/client.mjs` keeps a successful build's standard output only, so that warning is not in the
script's record. Second pass: the same variant built directly, with the two streams kept apart,
printed it on standard error and not on standard output, and webpack's build of the named import
printed nothing on standard error and no warning on standard output.

## 7. A stock dev-server proxy table

The table was one line, `'/api'` to the echo server, with nothing else set: Vite's `server.proxy`
(built on `http-proxy-3`) and webpack-dev-server's `proxy` (built on `http-proxy-middleware`
4.2.2). The page was on the dev server's own origin, `http://localhost:5173` or `:8080`, with no
front, and called `/api/echo/items` with `fetch`, having a cookie of its own and an
`Authorization` header, both carrying a canary made at run time and never written down.

| | Vite `server.proxy` | webpack-dev-server `proxy` |
| --- | --- | --- |
| `Cookie` | reached the target, canary included | the same |
| `Authorization` set by the page | reached the target, canary included | the same |
| Another header the page set (`X-CSRF-TOKEN`, a placeholder value) | reached the target | the same |
| `Sec-Fetch-Site` / `-Mode` / `-Dest` | `same-origin` / `cors` / `empty`, from all three engines | the same |
| `Origin` | not sent on `GET`; on `POST` it reached the target as the dev server's origin, `http://localhost:5173` | the same, `http://localhost:8080` |
| `Host` at the target | the target's own, `127.0.0.1:9081`. The table's string form sets `changeOrigin: true` (installed source, `dist/node/chunks/node.js:21539-21541`); an object entry without it was not run | the dev server's, `localhost:8080`: the entry is an object with no `changeOrigin` |
| `X-Forwarded-*`, `Forwarded`, `Via` | none added | none added |
| The prefix | kept: the target saw `/api/echo/items?x=1`. Removed only by `rewrite` | kept. Removed only by `pathRewrite` |
| The target's `Access-Control-*` headers | reached the page | the same |
| The target's `Set-Cookie` | reached the browser | the same |
| Target unreachable, as the page sees it | `502`, `text/plain`, empty body | `504`, body "Error occurred while trying to proxy: localhost:8080/api/echo/items" |
| Target unreachable, in the dev server's terminal | "http proxy error: /api/echo/items" and the connection error | "[HPM] Error occurred while proxying request ..." |
| Canary in the dev server's output, default level | absent | absent |
| Canary in the output at the verbose settings tried (`--debug` and `DEBUG=*`; `DEBUG=*` and `infrastructureLogging.level: 'verbose'`) | absent; the proxy table's target is printed | absent; the request line is printed |

**What the browser did with the target's `Set-Cookie`** (one `__Host-` cookie with `Secure`,
`HttpOnly`, `SameSite=Lax`, `Path=/`, and one plain cookie), on `http://localhost`:

| Engine | `__Host-`, `Secure` cookie | Plain cookie | Sent on the next call through the dev-server proxy |
| --- | --- | --- | --- |
| Chromium 153 | stored | stored | both |
| Firefox 155 | stored | stored | both |
| WebKit 26.6 | **not stored** | stored | the plain one only |

The request was same-origin to the dev server, so no engine consulted the target's
`Access-Control-*` headers; a page could read them, as it could the target's other headers.

Read beside these: the gate requires `Origin`, when sent, to equal the app's origin
(`contracts/request-gate.md:75`, rule `gate.origin`). The `Origin` a dev-server proxy passes on an
unsafe method is the dev server's. No call went to a gateway here: sign-in and the refusals are
the front's research.

## 8. What a team holding only its draft app definition can compute of its header

Read, not run. The header is `ContentSecurityPolicy.Merge(shell, formActionOrigin)`
(`src/Platform.Abstractions/ContentSecurityPolicy.cs:51-91`): for each of the ten baseline
directives in order, the baseline source, then the shell's additions, then each fragment's in
registry order, de-duplicated; `form-action` also gets the issuer's `BrowserOrigin`; a source
carrying `;`, `,`, whitespace or a control character is dropped; `'none'` goes once anything is
added. The other five headers are constants (`SecurityHeaders.cs:48-66`).

- **`spactl` prints it nowhere.** Its verbs are `registry validate`, `apply` and `rollback`,
  `release publish` and `activate`, `fragment publish` and `activate`, `app validate`, `add`,
  `remove`, `list` and `show`, and `wait` (`tools/spactl/SpactlApp.cs:18-39`).
  `ContentSecurityPolicy.Merge` occurs in `tools/spactl` at `Commands.cs:833`, a comment, and
  `:872`, the import-map admission check, which reads `script-src` and prints only a refusal.
  `app validate` prints one line saying the definition is valid (`Commands.cs:398-406`), and it
  needs the platform configuration, which the operator may or may not share
  (`docs/runbooks/onboarding.md:160-169`). `app show` prints the registry entry, and reads the
  bucket.
- **What the team can compute:** every source of every directive but one. The baseline and the
  merge rule are in `contracts/http-contract.md:228-249`; the draft definition holds the team's
  own `csp` and its `fragments[]` with theirs (`contracts/app-definition.schema.json:31-52`).
- **What it cannot:** the second source of `form-action`, `Issuers:{name}:BrowserOrigin`, which is
  platform configuration; whether the validator will admit its sources, without that
  configuration; and, for a fragment's team, the shell's additions and its siblings', which apply
  to the whole document.
- **What it can observe instead:** the header on any response from its deployed app.

## 9. Other bundlers, read only

None of these was run.

- **Rspack**: its dev server is `@rspack/dev-server`, with `allowedHosts` defaulting to `'auto'`,
  `client.webSocketURL` and a proxy table built on `http-proxy-middleware`, as
  webpack-dev-server's. Its
  documented dev default for `devtool` is `cheap-module-source-map`, which is not an `eval`
  value. Rsbuild has a dev server of its own.
- **Parcel**: a dev server on port 1234 that by default "accepts connections on all interfaces",
  hot reload through `module.hot`, and a proxy table in a `.proxyrc` file that also uses
  `http-proxy-middleware`. The page read says nothing of a host check, the socket's address or a
  content security policy.
- **esbuild**: a serve mode with live reload over server-sent events (`EventSource` on
  `/esbuild`), not a WebSocket; no hot module replacement for scripts; an `Access-Control-Allow-Origin`
  only when its `cors` origin option matches; and by default a server "available on all IPv4
  network interfaces".
- **Rolldown** is what Vite 8 builds with, so section 3 to 5's Vite rows are its output through
  Vite's configuration. Rollup alone, Turbopack and the framework dev servers built on these were
  not read.

## 10. What a test would have to hold

Every observation above is one run by hand, against bundler versions that will move. The ones the
later tickets might lean on, stated as what a test would assert:

- **A handshake's headers per engine** (section 1): for each of Chromium, Firefox and WebKit, that
  a same-origin WebSocket upgrade carries `Origin` equal to the page's, and whether it carries
  `Sec-Fetch-Site`. The server must read them; a browser's own report of its request is not it.
- **The baseline against a bundler's build** (section 4): for a built fixture served under the
  header `ContentSecurityPolicy.Merge` returns for a baseline entry, that the entry, a lazy chunk,
  its stylesheet and a file worker run with no violation, and that a `data:` asset, a
  script-written `<style>` and a `blob:` worker are each refused under the directive named. The
  fixtures in the tree are hand-written, so nothing holds this today.
- **The same bytes for the same source** (section 3): two builds of one source in two directories
  give identical bytes for every `assets/` path.
- **The claim's refusals** (sections 3 and 5): that a publish of a build whose copied-in
  `assets/` file changed, and of one whose only change is a source map, is refused by the claim
  and writes nothing under that key. This needs `spactl` against an object store and was only
  read here.
- **The document fallback against a relative base** (section 3): that a deep link in a build with
  a relative base answers `404 not_found` for its assets, from the gateway and not a stand-in.
- **The content-type table** (section 3): that the image's runtime gives the types of the table
  above for the extensions a build emits.
- **A dev-server proxy's forwarding** (section 7): which request headers reach the target, and
  that no request header is written to the dev server's output, per bundler version.
- **The `__Host-` cookie on `http://localhost` per engine** (section 7).

## What was executed and what was only read

**Executed**, all on 2026-12-18, on the workstation and versions of the Method line, by the
scripts in `docs/research/bundler-dev-server-and-build-output/rig/`:

- The control: three engines, the app's name, a secure context, a `wss` socket (`control.mjs`).
- Each dev server behind the front, in three engines, with hot reload exercised by editing a
  module and a stylesheet and by breaking an import (`dev.mjs`): Vite at stock settings, with the
  host rewritten, with the host listed, with the socket sent direct, under Report-Only, enforced,
  enforced with `style-src 'unsafe-inline'`, and with `@vitejs/plugin-react`; webpack at stock
  settings, with the host rewritten, with the host listed, with the socket setting, under
  Report-Only and enforced at the default `devtool`, and enforced with `devtool: 'source-map'`
  with CSS extracted and with `style-loader`. Stock-settings refusals were run in Chromium only.
- The builds: each bundler built repeatedly in two directories and compared by SHA-256; three
  source-map settings each; three base paths each; webpack with no configuration file
  (`builds.mjs`). Run twice, the second time from the script as committed, with the same
  outcomes.
- The builds under the stand-in, in three engines (`served.mjs`): Vite and webpack enforced, as
  Report-Only and enforced with grants; Vite with `@vitejs/plugin-legacy` enforced, as Report-Only
  and enforced with the plugin's hashes; Vite with maps; webpack
  with `style-loader`; a deep link with the default base, with Vite's relative base and with
  webpack's `publicPath: 'auto'`.
- The reference client six ways, in dev and in the build, in Chromium (`client.mjs`).
- A stock proxy table for each bundler in three engines, the target stopped once, the dev server
  restarted with its verbose settings, and the table's own rewrite (`proxy.mjs`); the dev servers'
  answers to requests naming an `Origin`, by direct request.
- `FileExtensionContentTypeProvider` on the extensions of section 3's table, by the scratch
  program in the rig's README.
- The second pass, by another agent on the same day and workstation: the re-runs the Checked line
  of the header lists, each from the rig's scratch copy; a bare WebSocket per engine with no
  forward proxy, Chromium as headless shell and as full build (`ws-direct.mjs`); six more changes
  of one file each, built and compared (`builds-more.mjs`); and the classic-script-tag variant of
  section 6 built directly, with standard error kept.

**Executed with a caveat:** the socket that goes round the front (section 1) travelled through the
rig's forward proxy. The stand-in and the front reproduce the gateway's headers and the asset
endpoint's rules from reading them; they are not the gateway, and nothing here shows the gateway
doing any of it. The engines are Playwright's headless builds and not the browsers a person
installs, so an engine row says what that build did on this workstation on this day. Every
"admissible" grant was laid over the stand-in's or the front's header by the rig; none went
through the registry validator or a registry write.

**Only read**, all on 2026-12-18:

- Repository, at `ff37cff6`: `contracts/http-contract.md:216-249`; `contracts/s3-layout.md:11-90`;
  `contracts/registry.schema.json:179-243`; `contracts/app-definition.schema.json:31-52`;
  `contracts/request-gate.md:20-75`; `contracts/support-statement.md:27`;
  `src/Platform.Hosting/Assets.cs`; `src/Platform.Security/SecurityHeaders.cs`;
  `src/Platform.Abstractions/ContentSecurityPolicy.cs`;
  `src/Platform.Registry/RegistryValidator.cs:357-360`; `tools/spactl/SpactlApp.cs:18-112`;
  `tools/spactl/Commands.cs:166-190`, `:246-281` (the publish loop, which filters no file),
  `:398-406`, `:828-880`, `:1112-1115`; `client/bff-client.js`;
  `docs/runbooks/onboarding.md:155-175`. The second pass opened each of these ranges, and of the
  files named whole the lines a section cites, and found each to say what the finding says of it.
- Earlier findings: `research/runtime-composition-same-origin` sections 9 and 10;
  `research/upstream-streams`, the answer in brief; `research/development-run-what-exists`, for
  the form.
- Installed sources: `vite@8.4.4` `dist/node/chunks/node.js` (the host check and its https
  exemption, the default CORS origin pattern, the default inline limit) and `dist/client/client.mjs`
  (the socket address and its fallback), and its `server.hmr` deprecation message;
  `webpack-dev-server@6.4.1` `lib/Server.js` (the default `allowedHosts`, `Invalid Host header`,
  `Cross-Origin-Resource-Policy`); `webpack@5.114.1` `lib/asset/AssetModulesPlugin.js` (the 8096
  byte limit) and `lib/config/defaults.js` (the dev `devtool`);
  `webpack-dev-middleware@8.9.1` `dist/middleware.js` (the cache header on a file with a hash in
  its name); `@vitejs/plugin-legacy@8.2.5` `README.md`, "Content Security Policy".
- Documentation, each through a summarising fetch: `https://vite.dev/config/server-options` (`server.allowedHosts`, `server.cors`,
  `server.ws`, `server.proxy`); `https://vite.dev/guide/features` (the content security policy
  section, inline workers); `https://webpack.js.org/configuration/dev-server/` (`allowedHosts`,
  `client.webSocketURL`, `proxy`); `https://webpack.js.org/configuration/devtool/` (the defaults,
  the `eval` values, the notes on deploying a map); `https://rspack.rs/config/dev-server` and
  `https://rspack.rs/config/devtool`; `https://parceljs.org/features/development/`;
  `https://esbuild.github.io/api/` (serve and live reload, the first 100,000 characters of the
  page).
- The same documentation from its source, by the second pass, with no summarising step: the files
  `docs/guide/features.md` and `docs/config/server-options.md` of `vitejs/vite`,
  `src/content/configuration/devtool.mdx` and `dev-server.mdx` of `webpack/webpack.js.org`,
  `website/docs/en/config/devtool.mdx` and `dev-server.mdx` of `web-infra-dev/rspack`, and
  `src/features/development.md` of `parcel-bundler/website`, each as GitHub served it raw from
  the `main` branch (`v2` for Parcel's); and the whole of `https://esbuild.github.io/api/` as HTML, searched as text. Every
  statement this finding takes from those pages is in those files: Vite's host default and its
  https exemption, the `server.hmr` options deprecated for `server.ws`, the nonce to replace on
  each request, and "Do not allow `data:` for `script-src`"; webpack's `eval` default in
  development, its two warnings on deploying a map, `allowedHosts: 'auto'` and
  `webSocketURL: 'auto://0.0.0.0:0/ws'`; Rspack's `cheap-module-source-map` default and its
  `http-proxy-middleware` proxy table and `allowedHosts` default; Parcel's port, its `.proxyrc` and its listening on all
  interfaces; esbuild's `EventSource` on `/esbuild`, its `cors` origin option and its listening on
  all IPv4 interfaces.

**Not done:** anything through a gateway, a session or a cell; any `spactl` command; a registry
write or a run of the registry validator on any grant; a browser with no forward proxy, but for
the bare socket of the second pass; a person's own browser, and so Chrome and Safari themselves;
a build on another machine or operating system; `build.assetsInlineLimit: 0` and `asset/resource`;
a hash source for the `@vitejs/plugin-react` inline script; a nonce source or `'strict-dynamic'`
for the `@vitejs/plugin-legacy` build; a real font file; a `connect-src` grant for a socket
elsewhere; a fragment's build mounted under `/fragments/{fragmentId}/`; any bundler but Vite and
webpack; any earlier major version of either.
