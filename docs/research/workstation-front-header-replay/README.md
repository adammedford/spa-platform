# The rig behind `docs/research/workstation-front-header-replay.md`

Research only (#1900). Nothing here is landed, built by the solution or run by a check. A run made
with it is a run by hand and is grounds for no gate; the finding beside this directory says which
observations a test would have to hold.

It composes the two earlier rigs: the hermetic cell kept up behind the suite's TLS stand-in and the
engines through the suite's routing proxy, from `research/workstation-front-path-split`; and the
fixture, the bundlers and the violation listener from `research/bundler-dev-server-and-build-output`.
What is new is `front.mjs`, which reads the response-header set from an answer the cell gives and
lays it on what it serves itself.

## What is here

| File | What it is |
| --- | --- |
| `replay-cell.patch` | The one change to the tree, applied in a throwaway worktree and never committed as a change to `tests/`. It adds a `replay-cell <control port>` branch to `tests/e2e/Program.cs` and `tests/e2e/ReplayCell.cs`: the path-split rig's `FrontCell.cs` with two additions, the values of the response-header set in each recorded exchange, and a `POST /csp` control that adds a source to an entry's `csp` or removes the member. `git apply --check` passes on a clean tree of `ff37cff6`. |
| `front.mjs` | The front: TLS as the app's host, the reserved paths sent on to the cell untouched, everything else served from a dev server or from a build directory with the replayed set laid on it. Its header comment lists its options. |
| `lib.mjs` | The driver's library: the control listener, a loopback relay that stands for the reach to the cell and can be taken down, the engines, the bundlers, raw requests, and saving. |
| `q1-source.mjs` | Item 1: candidate requests of the front's own, and what the first document gets under each source. |
| `q2-headers.mjs` | Item 2: the value laid beside the value the cell sent, at the cell, at the front's browser side, and as each engine reports it. |
| `q3-unreachable-and-stale.mjs` | Item 3: the cell unreachable at start and later, and the entry's policy changed under a held copy. |
| `q4-report-only.mjs` | Item 4: each engine's console under report-only, for Vite and webpack-dev-server, with the enforced controls. |
| `q5-hot.mjs` | Item 5: hot reload with a signed-in page, report-only over a dev server and enforced over a watched build. |
| `q6-build.mjs` | Item 6: the enforced build mode, a relative base path, and a computed policy with no provider origin at logout. |
| `second-reader.mjs` | What the second reader ran that the six do not: the front's own request as the cell recorded it, the six values compared with no port masked, a cell that accepts a connection and never answers, a copy held across a restart of the cell, and the status webpack-dev-server gives a deep link. Its part D waits, for up to five minutes, while the cell is stopped and started again by hand. It uses port 5191 for a relay of its own. |
| `fx/` | The fixture both bundlers serve and build: the bundler rig's probes, and the path-split rig's page functions over the reference client. |
| `results/` | What each script saved on its last run: header names, statuses, codes, cookie names, console text, and the values of the six replayed headers. |

## To run it

```bash
REPO=<a checkout of research/workstation-front-header-replay>   # the rig and the patch are only on this branch
SCRATCH=<an empty directory outside the repository>

# 1. The cell, in a throwaway worktree at ff37cff6, the branch's base (origin/main on 2026-12-18).
git -C "$REPO" worktree add --detach "$SCRATCH/cell" ff37cff6
cd "$SCRATCH/cell" && git apply "$REPO/docs/research/workstation-front-header-replay/replay-cell.patch"
dotnet build tests/e2e
dotnet tests/e2e/bin/Debug/net10.0/Gateway.E2ETests.dll replay-cell 5199 &   # prints "replay-cell ready"

# 2. The rig, copied out, with its dependencies.
cp -R "$REPO/docs/research/workstation-front-header-replay" "$SCRATCH/run" && cd "$SCRATCH/run"
rm -rf results                                  # the saved results are the last run's; a run writes its own
npm init -y
npm install playwright@1.63.0 vite@8.4.4 webpack@5.114.1 webpack-cli@7.3.3 webpack-dev-server@6.4.1 \
  html-webpack-plugin@5.6.8 css-loader@7.1.5 style-loader@4.0.0 mini-css-extract-plugin@2.10.2 \
  copy-webpack-plugin@14.0.0
cp "$REPO/client/bff-client.js" fx/public/bff-client.js
python3 -I fx/gen-assets.py fx                  # the fixture's images and stand-in fonts, the same bytes every time

# 3. The front's key and certificate, trusted by no store. Every browser context ignores certificate errors.
mkdir -p tls
printf '%s\n' '[req]' 'distinguished_name = dn' 'x509_extensions = v3' 'prompt = no' \
  '[dn]' 'CN = app1.spa-poc.test' '[v3]' 'subjectAltName = DNS:app1.spa-poc.test' \
  'basicConstraints = CA:FALSE' 'keyUsage = digitalSignature, keyEncipherment' \
  'extendedKeyUsage = serverAuth' > tls/openssl.cnf
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -keyout tls/key.pem -out tls/cert.pem -config tls/openssl.cnf

# 4. One script per item of the ticket.
node q1-source.mjs
node q2-headers.mjs
node q3-unreachable-and-stale.mjs
node q4-report-only.mjs          # or: node q4-report-only.mjs vite-dev-report-only webpack-dev-report-only
node q5-hot.mjs                  # or one scenario name, quoted
node q6-build.mjs
```

Each script starts and stops its own dev servers, front and relay, and leaves the cell running.
Stop the cell with a signal when done, and remove the throwaway worktree.

`node second-reader.mjs` runs after the six, from the same directory. When it prints "RESTART THE
CELL NOW", stop the cell with a signal and start it again with step 1's last line; the script goes
on by itself once the cell answers with another provider port.

- **Browsers.** Playwright's Chromium, Firefox and WebKit for 1.63.0 were already installed on
  this workstation. Where they are not, `npx playwright install` fetches them; that was not run
  here.

- **Ports.** All fixed ports are on loopback: the front on 8443, Vite on 5173, webpack-dev-server on
  5174, the relay to the cell on 5190 and the cell's control listener on 5199 (`RIG_CONTROL` names
  another). The cell's own listeners and the routing proxy take ports the system picks.
- **Engines.** `RIG_ENGINES=chromium` runs one engine. Playwright's Firefox is started with its
  Core Foundation home (`CFFIXED_USER_HOME`) pointed at a scratch directory (`ffhome/`, made by the
  library), the launch the path-split rig found it to need on this workstation;
  `docs/dependencies.md` records the default launch's failure for the suite (#1411).
- **Node.** The saved results were made on node 22.22.0. Steps 2 to 4 were followed once more from a
  clean export of the committed rig on node 26.8.1, for `q1-source.mjs` only, with the same outcomes.
- **Followed again.** On 2026-12-19 a second agent followed steps 1 to 4 for all six scripts, on
  node 22.22.0, with the same outcomes (the finding's section 9 lists the differences, none an
  outcome). Its one departure: it applied the patch in a detached worktree of this branch and
  built the cell there, not in a worktree at `ff37cff6`. The two trees differ only under
  `docs/research/`. That run's results are not kept; `results/second-reader.json` is.
- **Exit code.** A script exits 0 whether or not a phase failed: a failed phase is in the result
  as `"failed"`. Read the output.
- **What a saved result never holds.** A cookie value, a token, an authorization code, a state or
  nonce value, or the dev server's socket token. The library removes every query value from a URL
  or a console line before it keeps it, collects in memory every cookie value and query value the
  run met, and refuses to write a result in which one appears. Each result ends with `valueScan`:
  how many values were collected, the names they travelled under, and `foundInThisFile: "none"`.
  Loopback ports are written as `<port>`, but for webpack-dev-server's fixed port where a
  violation event names the socket address it blocked.
- **Not committed.** The dependency tree, the builds (`fx/dist-*`), the key and certificate, the
  generated images and fonts, and the copy of the reference client.

## What "stock" means here

Each dev server runs at its defaults except for what a scenario names and for what this run could
not leave alone:

- `allowedHosts` names the app's host on both dev servers: at their defaults both refuse it
  (the bundler finding, answer 1).
- Vite is started with `--host 127.0.0.1 --port 5173 --strictPort`: its defaults but for the
  strict port.
- webpack-dev-server is given `port: 5174`, because its default 8080 is not a port this run was
  given, and `host: '127.0.0.1'`, because at its default it listens beyond loopback. The second
  setting changes the address its stock client opens for hot reload: here `ws://127.0.0.1:5174/ws`,
  where the bundler finding saw `wss://{page host}:8080/ws`.
- webpack itself has no stock form that serves a page: `fx/webpack.config.cjs` is `mode:
  'development'`, `style-loader`, `html-webpack-plugin`, and `devtool` at its default. It also
  sets `output.publicPath: '/'` and `output.clean: true` in every variant, the dev server's
  included. webpack's own default `publicPath` is `auto`, the relative base that
  `q6-build.mjs` shows failing at a deep link, so no dev-server row here ran on webpack's
  default base.
