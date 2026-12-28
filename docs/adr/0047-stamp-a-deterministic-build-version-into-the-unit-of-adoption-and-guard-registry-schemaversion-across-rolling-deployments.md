# ADR-0047: Stamp a deterministic build version into the unit of adoption and guard registry `schemaVersion` across rolling deployments

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Adam, on [Wayfinder: gateway runtime hygiene, old-asset continuity, and supportability (MR-1, MR-6)](https://github.com/adammedford/spa-platform/issues/1580) (#1580): [What is a gateway build's version (MR-1), and where do /readyz, logs, and OpenTelemetry report it?](https://github.com/adammedford/spa-platform/issues/1585#issuecomment-7228209496) (#1585) and [The spec: gateway build-version reporting (MR-1) and error-to-log correlation and metric schema (MR-6), written up by /to-spec from the map's decisions](https://github.com/adammedford/spa-platform/issues/1602#issuecomment-7241550551) (#1602); [Gateway build-version reporting (MR-1) and error-to-log correlation and metric schema (MR-6): GatewayBuild, /readyz and startup version surfaces, rolling schemaVersion guards, X-Trace-Id and normative metrics; the spec](https://github.com/adammedford/spa-platform/issues/1607) (#1607)
- **Plan ref:** No decision row. Gap MR-1 in `docs/roadmap.md` (`GAP-3` in `docs/gaps.md`); roadmap ladder stage S10, gate G8. Completes the remaining half of MR-1 noted in ADR-0019 → Consequences; applies ADR-0039's unit-of-adoption boundary.

## Context

ADR-0019 established that a gateway build accepts exactly the `schemaVersion` values in its embedded `contracts/registry.schema.json` and refuses any value outside that set, and explicitly left two parts of MR-1 for multi-task rolling deployments:

1. **Identifying the build in running tasks and operator tooling.** Neither the gateway assembly/image nor `spactl` stamps or reports a build version. `Directory.Build.props` sets no `InformationalVersion`; `src/Gateway/Dockerfile` and `fixtures/MockApi/Dockerfile` pass neither `VERSION` nor `REVISION` into `dotnet publish`, and `docker_build` in `tools/scripts/cell-common.sh` passes no `--build-arg`; OpenTelemetry's `Resource` omits `service.version`; `GET /readyz` `200` reports `revision` and `instance` without `version`; `GatewayInstance` logs nothing on the happy ECS metadata path and never logs a build version; `RegistryPoller` starts without logging the build version or the `schemaVersion` integers it accepts; and `spactl` has neither `--version` nor per-instance version output in `spactl wait`.
2. **Guarding `schemaVersion` across rolling deployments and rollbacks.** During an ECS rolling deployment (S8), old and new tasks run concurrently against one S3 `registry/registry.json`. Nothing in CI prevents a schema change from dropping an older `schemaVersion` integer, no tracked fixture corpus pins parser and `EntryFingerprint` stability across `1..max`, no two-host harness test proves mixed-build `schemaVersion` behaviour, and `tools/scripts/deploy.sh` builds and pushes an image before checking whether the checkout accepts the cell's live `schemaVersion`.

## Decision

1. **Deterministic compile-time build version across the unit of adoption.** `Directory.Build.props` stamps `InformationalVersion` into both `Gateway` and `spactl` from MSBuild properties `SpaVersion` and `SpaRevision` (with git fallback when `.git` is present and `SpaRevision` is omitted, and `IncludeSourceRevisionInInformationalVersion=false`): `<VERSION>+<12-hex-sha>` when both a release `SpaVersion` and a commit SHA are available (`<VERSION>` alone when `SpaRevision` is `unset`), `0.0.0-dev+<12-hex-sha>` when `SpaVersion` is omitted or `unset` and a commit SHA is available, and `unset` when neither is available; either form carrying a commit SHA appends `.dirty` when `SpaRevision` ends in `-dirty` or tracked files differ. `src/Gateway/Dockerfile` and `fixtures/MockApi/Dockerfile` pass `-p:SpaVersion` and `-p:SpaRevision` in `build` and add zero `ENV` variables to `final`. `docker_build` in `tools/scripts/cell-common.sh` passes `SOURCE` (with `userinfo@` stripped), `REVISION` (`HEAD` plus `-dirty`, or `unset` outside git), and `VERSION=${SPA_BUILD_VERSION:-unset}` (never treating gate tags as release versions).
2. **`GatewayBuild` and bounded runtime surfaces.** `Platform.Abstractions.GatewayBuild` exposes `Version` (`GatewayBuild.Current` from `AssemblyInformationalVersionAttribute`, defaulting to `unset`). The gateway reports `GatewayBuild.Version` in four places and nowhere else:
   - OpenTelemetry `Resource` attribute `service.version` (resolved from DI in `AddPlatformTelemetry`);
   - `GET /readyz` `200` JSON (`{"revision": N, "instance": "<id>", "version": "<version>"}`; `503` remains bodiless);
   - one structured `Information` startup event on `Platform.Hosting.Instance` across every instance resolution path (ECS metadata, generated, fallback, and fixed harness instances) carrying `instance` and `version`;
   - one structured `Information` startup event on `Platform.Registry`, written by a startup hosted service that `AddPlatformRegistry` registers beside `RegistryPoller`, carrying `version` and `schema_versions` as a JSON integer array (`[1, 2, ...]`).
   Per-request JSON log lines remain fixed at their 15 fields. `spactl --version` prints `GatewayBuild.Current.Version` and exits `0`, and `spactl wait` renders `(version <v>)` per instance whenever `/readyz` carries a non-empty `"version"`.
3. **Four-layer rolling-deployment `schemaVersion` guard.**
   - **CI monotonicity:** `tools/schema_version_monotonicity.py` in CI's `Documents` job (`fetch-depth: 0`) verifies `HEAD`'s `contracts/registry.schema.json` accepts a contiguous `1..max` superset of every `schemaVersion` accepted by `$BASE` and by the latest merged gate tag.
   - **Canonical corpus:** Tracked valid registry documents `contracts/registry-corpus/schema-version-<N>.example.json`, one for every `schemaVersion` `<N>` in `1..max` and read for their shape as every `*.example.json` is, are enforced for completeness in `Contracts.Tests` and pinned for `AppDefinition` projection and `EntryFingerprint` stability in `Platform.Registry.Tests`.
   - **Composed mixed-build proof:** `RegistrySource` and `GatewayHarness` expose an optional per-host `maxSchemaVersion` test ceiling so a two-host `GatewayHarness` proves an older build refuses a newer `schemaVersion` under `schema` at `/schemaVersion` and keeps serving last known good while a newer build adopts it.
   - **Operator preflight and two-step transitions:** `tools/scripts/deploy.sh` Step 1 verifies the cell's live S3 `registry/registry.json` `schemaVersion` is accepted by the checkout's `contracts/registry.schema.json` before `docker_build` runs, and `docs/runbooks/deploy.md` and `docs/runbooks/rollback.md` record the two-step forward (deploy widening image, then raise `schemaVersion`) and backward (roll registry back to a shared `schemaVersion` and converge, then roll image back) order.

## Alternatives rejected

- **Runtime `ENV` variable in the container image.** Mutates build identity outside the binary and breaks `tools/bench/startup_tests.py`'s runtime environment invariants.
- **Deriving release `VERSION` from `git describe` over gate tags.** Gate tags (`g2-local-slice`, `g6-continuity`) mark verification milestones, not SemVer product releases.
- **Refusing dirty worktrees in `deploy.sh`.** Blocks iterative proof-cell diagnostics when stamping `.dirty` records worktree state accurately without ambiguity.
- **Adding `version` to every request log line.** Multiplies log volume across every request for a value invariant over the lifetime of a task, already bound to `instance` and `trace_id` via startup logs, `/readyz`, and OpenTelemetry `service.version`.
- **Adding a gateway build version field inside `registry.json`.** Rejected in ADR-0019: `schemaVersion` already names the document contract, and `schema_versions` in startup logs plus `deploy.sh`'s preflight tie builds to documents without a second schema axis.

## Consequences

- Every gateway binary, container image, and `spactl` invocation carries one deterministic build version readable across `/readyz`, startup logs, OpenTelemetry resources, and convergence waits.
- Widening `schemaVersion` requires a forward rollout before activation and a registry rollback before an image rollback across the boundary; for a deploy from a checkout, CI, corpus tests, two-host harness tests, and `deploy.sh` Step 1 enforce that rule mechanically, while a `tools/scripts/rollback.sh` rollback, which reapplies an earlier task definition's gateway image rather than one built from the checkout, is held to it by `docs/runbooks/rollback.md`.
- Completes MR-1 (`GAP-3`), with a Status-line pointer on ADR-0019 to this ADR. This ADR amends none of ADR-0019's decisions.

## Evidence

- #1585's resolution (2026-11-27, read on trunk at `4da18a1d`) and #1602's session decision (2026-11-28, read on trunk at `12b6e35d`).
- The new MR-1 hermetic `F-` row in `contracts/test-ids.md`, `tools/schema_version_monotonicity_tests.py`, `tools/image_build_tests.py`, and `tools/scripts/deploy_tests.py`.
