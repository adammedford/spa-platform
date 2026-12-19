# The rig behind `docs/research/workstation-front-trusted-certificate.md`

A research rig, run by hand for ticket #1899. It is not a test, not part of the gateway and not a
reference for an adopter. Nothing here is landed, built by the solution or run by a check, and a
run made with it is never proof for a gate.

Everything runs inside Linux containers on one Docker network of the rig's own,
`front-trust-1899`, with no port published on the workstation. Nothing is written to the
workstation's keychain, trust stores or hosts file. No certificate error is ignored anywhere:
`check-results.sh` lists every place the rig could turn checking off.

## The shape

One container, `ft1899`, holds both sides, on two loopback addresses:

```
engine --https://app1.spa-poc.test:8443--> 127.0.0.1:8443  the front: a dev server (Vite), leaf from the `front` authority
                                              |  document, modules, hot-reload socket: served here
                                              |  reserved paths: sent on, Host kept, the cell's certificate verified
                                              v
                                           127.0.0.2:8443  the cell's load-balancer stand-in, leaf from the `estate` authority
                                              |
                                              v
                                           the gateway, the test identity provider, the upstreams (loopback, chosen ports)
engine --http--> the test identity provider (loopback, direct, plain http)
```

The container's hosts file points `app1.spa-poc.test` at `127.0.0.1` (the front) for every script
but `control.mjs`, which moves the line to `127.0.0.2` (the cell) and back. A second container,
`ft1899-notrust`, is the same image with no store written and no cell.

## Files

| File | What it is |
| --- | --- |
| `front-cell-trusted.patch` | The one change to the tree, applied to a clean export and never committed: the `front-cell` entry point of #1882's rig (`tests/e2e/Program.cs`, `tests/e2e/FrontCell.cs`), and a second `StartAsync` on `tests/e2e/Stack/TlsLoadBalancer.cs` so the stand-in presents a certificate it is given, on an address and port it is given, and reports each connection's TLS server name |
| `Dockerfile`, `build.sh` | The image `front-trust-1899:1`: Playwright 1.63.0's Linux browsers, the .NET SDK, `certutil`, `openssl`, `faketime`, Vite 8.4.4, and the hermetic cell built from a clean export of `ff37cff6` with the patch applied |
| `make-certs.sh` | Three throwaway authorities and their leaves, made inside the container; each authority's key is deleted once its leaves are signed |
| `entry.sh`, `sync.sh` | Inside the container: write the `front` and `estate` authorities to the three stores the engines read, copy the rig's files, start the cell |
| `up.sh`, `run.sh`, `down.sh`, `all.sh` | On the workstation: start a container, run one script in it, remove everything, run every script in order |
| `front/vite.config.mjs` | The front: the dev server's configuration file, with the hop to the cell as four separate settings |
| `spa/` | The page the dev server serves (from #1882's rig); `client/bff-client.js` is copied into its `public/` folder inside the container |
| `lib.mjs` | The driver's library: the dev server as a process, the engines on profile directories, the cell's control listener, and the search for values in what was written |
| `notrust.mjs` | Item 1, engine side, the control: no store holds the authority |
| `tlshop.mjs` | Item 1, front side: the hop to the cell with one setting changed per row |
| `flow.mjs` | Items 1 to 5 and 8: the joined run, and the search of the workstation side's logs for the values that run produced |
| `control.mjs`, `compare.mjs` | Item 7: the same steps with no front, and the two arms side by side |
| `hsts.mjs` | Item 6: the entry across a restart, and what a replaced certificate meets |
| `written.mjs` | Item 8: what the container wrote since the cell started, by place, and which of it a run's search read; and, for every dev-server log left behind, how many lines name a callback, a query pair or a platform cookie |
| `versions.mjs` | What the container holds |
| `check-results.sh` | On the workstation: no saved result is shaped like a credential or holds a value where a name belongs, and nothing turns certificate checking off |
| `results/` | What each script saved: header names, cookie names with their random tail cut, statuses, codes and outcomes, never a value. `run-order.txt` says how each script ended |

## Running it

From this directory, with Docker running:

```bash
./build.sh            # the image, from a clean export of ff37cff6 with the patch applied
./all.sh              # both containers afresh, every script in order, results/ rewritten
./down.sh             # remove the containers and the network
```

Or one script at a time, after `./up.sh trusted` (and `./up.sh untrusted` for `notrust.mjs`):

```bash
./run.sh versions.mjs
./run.sh -c ft1899-notrust notrust.mjs                    # results/notrust.json
./run.sh tlshop.mjs                                        # results/tlshop.json
./run.sh flow.mjs                                          # results/flow.json, flow-logsearch.json
RIG_LABEL=flow-debug RIG_FRONT_DEBUG='vite:*' ./run.sh flow.mjs   # the same with the dev server's debug logging
RIG_LABEL=flow-proxy RIG_POINT=proxy ./run.sh flow.mjs     # the name pointed by a browser proxy setting
RIG_LABEL=flow-rules RIG_POINT=rules ./run.sh flow.mjs     # the name pointed by Chromium's resolver rule
./run.sh control.mjs                                       # results/control.json
./run.sh compare.mjs                                       # results/compare.json (needs flow.json and control.json)
./run.sh hsts.mjs                                          # results/hsts.json
./run.sh written.mjs                                       # results/written.json (run it last)
./check-results.sh
```

Each of `flow.mjs`, `control.mjs`, `hsts.mjs` and `notrust.mjs` takes engine names as arguments and
runs all three without any. A script exits 0 whether or not a phase failed: read its output for
`FAILED`, and `results/run-order.txt` after `all.sh`.

`up.sh` makes new authorities and leaves each time, valid for two days, so a container older than
that has expired certificates: run `up.sh` again. `hsts.mjs` adds the `other` authority to a store
and removes it again; if it is interrupted between the two, run `up.sh` again.

No key, certificate, profile directory or dependency tree is committed: they are made inside the
container and go with it.
