# The rig behind `docs/research/workstation-front-path-split.md`

Research only (#1882). Nothing here is landed, built by the solution or run by a check, and a run
made with it proves nothing.

- `front-cell.patch`: the one change to the tree, applied in a throwaway worktree. It adds a
  `front-cell <control port>` branch to `tests/e2e/Program.cs` and `tests/e2e/FrontCell.cs`, which
  keeps the hermetic cell up behind the suite's TLS stand-in and serves a loopback control
  listener. It is kept as a patch so that this branch changes no file the build reads.
- `lib.mjs`: the driver's library: the dev server as the front, the engines through the cell's
  routing proxy, and observation that keeps header names and outcomes.
- `step3.mjs`, `step4.mjs`, `step5.mjs`, `step6.mjs`, `step7.mjs`, `extras.mjs`, `headers.mjs`: one
  script per step of the ticket; each file's header says what it runs.
- `step4b.mjs` and `modules.mjs`: added by the session that checked the finding. The first starts
  an unsafe call and a safe call in one tick after the session is removed; the second reads, at
  the dev server, the cookie names on the requests it serves.
- `shapeb.mjs`: the second front shape, nginx in a container ahead of the dev server. It writes
  its `nginx.conf` into the directory `RIG_NGINX_DIR` names, which also holds the front's
  certificate and key as `front.crt` and `front.key`, the key readable by the container's user.
- `spa/`: the page the dev server serves. `public/bff-client.js` is not here: copy
  `client/bff-client.js` to `spa/public/` before a run.

To run it: apply the patch in a throwaway worktree and `dotnet build tests/e2e`; start
`dotnet tests/e2e/bin/Debug/net10.0/Gateway.E2ETests.dll front-cell 19081`; in a scratch directory
outside the repository `npm install playwright@1.63.0 vite`, copy these files in, make a key and a
self-signed certificate for `app1.spa-poc.test`, and run a step with `RIG_KEY` and `RIG_CERT`
naming them, `RIG_CONTROL` the control listener's address if it is not `http://127.0.0.1:19081`,
`RIG_FFHOME` an empty directory for Firefox, and `RIG_FRONT_PORT` a free loopback port. A script
exits 0 whether or not a phase failed: read its output for `"failed"`. Each writes a result file
under `results/` beside itself, so run the copies, not the files in this directory. No key,
certificate, dependency tree or result file is committed.
