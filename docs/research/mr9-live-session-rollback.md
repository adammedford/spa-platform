# MR-9: has a gateway rollback with live durable sessions been run on a deployed cell

- **Ticket:** #1675, "MR-9: has a gateway rollback with live durable sessions been run on a deployed cell", on the map #1672 (mature-release residuals).
- **Date:** 2026-12-13
- **Branch:** `research/mr9-live-session-rollback`, from `origin/main` at `1ef2d105`
- **Method:** I read G6's sitting record (#348, the body and all 25 comments), the two other sittings that ran
  `rollback.sh` on a cell (#242 and #244), `docs/runbooks/rollback.md`, `docs/runbooks/deploy.md`, `contracts/gates.md` → "G6
  Multi-task continuity", `contracts/changes/p2-1-dynamodb-session-store.md`, the session store's source and
  tests, and the continuity spec #332. Every file was read from `origin/main` with `git show` and every tracker record with `gh`. I
  searched the tracker for `rollback.sh` (58 issues) and `"rolling back to"` (4 issues) to find every posted
  rollback run. Nothing was deployed, applied or run against AWS. Nothing was run against PingFederate.

## Answer in brief

1. **No.** No record shows a gateway rollback to an older build while sessions in the durable store were live. That
   holds on the cell and in the composed suites. G6's sitting (#348) never ran `rollback.sh`. Each "rollback" in its
   record is the ECS circuit breaker's `rollback: true` setting, read as configuration.
2. **`rollback.sh` has run twice on a deployed cell**, both times on #242, and both times on a one-task cell with
   sessions in memory, not the durable store. Neither run observed any session. The 2026-11-29 walk on #244 recorded its
   fresh-login observable as "not taken", and Adam ticked the box anyway.
3. **The closest deployed proof is G6's row 6 (F-22),** a rolling `deploy.sh` with live durable sessions on two tasks. It
   passed: no sign-out and no 401 or 5xx. But it rolled *forward* to a new image built from the *same* commit
   (`fc85d4c`), so no older build ever read items a newer build wrote.
4. **The hermetic proof is one store-level test pair over the DynamoDB fake.** One test plants `format` 2 on an item and the
   store reads it as absent and logs once. The other removes `format` and gets the same result. No suite runs two builds
   against one store.
5. **No cell could have held a newer-format item.** Every build so far writes `format` 1. The constant has not changed since
   it landed (`a71e97b6`, 2026-10-24). "Reads the one before it" has no code yet, because there is no format before 1. So
   today a deployed rollback can only prove that sessions of the *same* format survive a rollback. The "unknown newer
   format reads as absent" branch cannot be exercised on a cell until some build writes format 2.

Verdict for the map: **partly.** The hermetic half has landed. A deployed rollback has run, but with no durable store and
no session observed. A deployed rollback with live durable sessions has not run.

## Did any row roll the image back to an older build while sessions written by the newer build were live?

**G6's sitting, #348.** Rows 1 to 10, as rewritten in the body, are: configuration reads, the cutover, a session crossing tasks,
graceful replacement (`stop-task`), a login crossing tasks, a rolling deployment (`deploy.sh`), onboarding app 3 during a
reload, fifty parallel calls, cross-task logout, and teardown. No row names `rollback.sh` or an older build. In the whole
record, "rollback" appears only in row 1's configuration reads ("circuit breaker `enable: true, rollback: true`"), e.g.
https://github.com/adammedford/spa-platform/issues/348#issuecomment-6895444617. The sign-off maps every G6 acceptance
sentence to a row, and none of them is a rollback
(https://github.com/adammedford/spa-platform/issues/348#issuecomment-6908291641).

**The G6 gate register,** `contracts/gates.md` → "G6 Multi-task continuity". The exit test is F-12 to F-18 and N-28 to
N-31 hermetic, plus F-19 to F-23, N-32, F-07 and P-05 deployed. Its criteria are P2-1 to P2-5's sentences. None is a rollback
across builds. (#332's failure-matrix row **F13**, "Rolled-back image reads a newer item format", is a matrix row
assigned to T4. It is not test id **F-13**, which G6 maps to "Killing a task loses no session".) The gate-evidence
record #1209 does not name the format test.

**The composed suites.** On `origin/main`, every rollback mention under `tests/Gateway.IntegrationTests` and `tests/e2e`
is a release or registry rollback: `Functional/ReleaseSwitchTests.cs:57`, `Fragments/ActivationTests.cs:72`,
`Fragments/SpactlRuns.cs:23` and `Stack/IBrowserStack.cs:153`. One test under `tests/e2e` plants a `format` value:
`Deployed/FragmentsObserverTests.cs:201`, where `format` 2 sits in a scan answer used to check an item-size sum. It does not
read a session through the store. No suite builds or runs two gateway builds.

**The two deployed `rollback.sh` runs,** both posted on #242:

| Run | Cell shape | Builds | Sessions observed |
| --- | --- | --- | --- |
| 2026-10-27, at `9d8a001` (https://github.com/adammedford/spa-platform/issues/242#issuecomment-6453596006) | One task, sessions in memory: the preceding deploy's plan says "`session_store` stays `memory`" (https://github.com/adammedford/spa-platform/issues/242#issuecomment-6451775906) | `:7` `4b4796b4` (`9d8a001`) back to `:6` `446cbc43` (`dc5d066`) | None. The post records the digest and `/readyz` only |
| 2026-11-29, at `195c5552` (https://github.com/adammedford/spa-platform/issues/242#issuecomment-7264931947) | One task, sessions in memory. This is inferred, because the record never states the store. The cell was built from nothing with `platform-tfvars.sh` (40 to add, no NAT gateway, https://github.com/adammedford/spa-platform/issues/242#issuecomment-7264931423). The walk saw 1 healthy target. The teardown deleted "0 key ring parameters" (https://github.com/adammedford/spa-platform/issues/242#issuecomment-7265091096). G6's durable shape added a NAT gateway and destroyed 49 resources | `:27` `63b5b02a` (`195c5552`) back to `:26` `ddedf1a3` (`cc9ccbb2`): two builds with different `src/` | None. #244's walk: "fresh login: not taken" on both sides (https://github.com/adammedford/spa-platform/issues/244#issuecomment-7264932179). Adam ticked the box anyway (https://github.com/adammedford/spa-platform/issues/244#issuecomment-7265456031). An earlier walk, on 2026-11-02, did not run: the cell held one gateway build (https://github.com/adammedford/spa-platform/issues/244#issuecomment-6611654667) |

On a one-task memory cell, `docs/runbooks/rollback.md` expects a rollback to sign every user out. So even a session
observed across these runs would have shown only that expected sign-out, not that the session survived.

**Others found and not run.** #1011 (G9's deployed run) and #1632 (its `wiz` sitting E) plan to use
`rollback.sh --to-revision` to roll *forward* to a fragments build. Both are open and neither has run it.

## If so: which row or test, at which commit, and did the sessions survive or read as absent?

None did, so this question has no row to name. For the record, the deployed rows nearest to it, and what each showed:

- **G6 row 6 (F-22), third deployment, passed**
  (https://github.com/adammedford/spa-platform/issues/348#issuecomment-6897603476). The cell was two tasks on the durable
  store. `deploy.sh` moved it from task definition 23, gateway `sha256:936c2cdb…`, to 24, gateway `sha256:95e771b1…`,
  both built from `fc85d4c`. The verdict was "refreshed once, inside the interval, and no call was refused as
  unauthenticated or session_ended or got a 5xx". Sessions written by the old image were read by the new one, so they
  survived. The driver came from `0333539` (later `661ef0c`), and Adam decided this evidence counts
  (https://github.com/adammedford/spa-platform/issues/348#issuecomment-6898201479). The two runs before it were
  not proved (https://github.com/adammedford/spa-platform/issues/348#issuecomment-6896489518,
  https://github.com/adammedford/spa-platform/issues/348#issuecomment-6897276464). In those runs every session call that
  got an answer got 200.
- **G6 row 4 (F-20), graceful replacement, passed**
  (https://github.com/adammedford/spa-platform/issues/348#issuecomment-6896222419). It ran on the same image, with no
  build change.

## If not: the closest existing proof, and what a deployed rollback row would have to add

**Hermetic.** `tests/Platform.Identity.Tests/DynamoDbProtocolTests.cs` holds the hermetic proof:

- `An_item_in_an_unknown_newer_format_reads_as_absent_and_is_logged_once` (line 237) plants `format` 2 on two items
  in the fake. Both read as absent, and one Warning line names "format 2". The test's mutation comment is "read format 2 as
  format 1, and the record comes back; log on every read, and there are two lines".
- `An_item_with_no_format_reads_as_absent_as_an_unknown_one_does` (line 260) covers an item with no `format`.
- Line 61 asserts that a written item carries `format` 1.

The code: `src/Platform.Identity/DynamoDbSessionStore.cs` defines `internal const int Format = 1` (line 44). The read
returns absent when `format != FormatNumber` and logs `SessionFormatUnknown` once per process (lines 390 to 404). A comment there
says "Format 1 is the first, so there is no 'one before it' yet; the build that writes format 2 reads 1 as well". So the
rule "a build reads its own format and the one before it"
(`contracts/changes/p2-1-dynamodb-session-store.md`, the item table's `format` row) is today only "reads its own". `git
log -S'internal const int Format = 1'` finds only `a71e97b6` (2026-10-24, Task P2-1), so no build has written any
other format.

**Deployed.** G6 row 6 above proved, on two tasks, that an image change with live durable sessions signs no one out. It did not prove this
for an older build. `docs/runbooks/deploy.md` claims the same for any rolling deployment on that shape ("a task of either build reads them
(`g6-continuity`)"). `docs/runbooks/rollback.md` carries the same claim over to `rollback.sh`: "on two tasks with the durable
session store, no one". `rollback.sh` applies the platform root with the older digest and waits as `deploy.sh`'s step 5
does, so ECS replaces the tasks by the same rolling mechanism. The only difference is the build's age. No record tests
that carried-over claim.

**What a deployed rollback row would have to add,** in two halves that can be proved at different times:

1. **Same format (provable today).** Use a cell of the durable two-task shape (`multi_task = true`,
   `session_store = "dynamodb"`). It holds two gateway builds with different `src/`, deployed in order. Sign sessions in on the
   newer build, and keep them calling through the roll, as row 6's driver does. Run `rollback.sh` to the older build.
   The row passes when no call is answered 401 or 5xx, the old-build tasks are identified as serving the same sessions, and
   no `SessionFormatUnknown` line is logged. This proves the runbook's "signs out no one" for a rollback.
2. **Across a format change (provable only once a build writes format 2).** Use the same setup with the newer build
   writing `format` 2. After `rollback.sh`, each session written by the newer build reads as absent. Its next request is
   challenged, which is the expected sign-out, not a 500. Each old-build task logs one `SessionFormatUnknown` line naming
   format 2. A fresh login succeeds. This half cannot be built now: no build writes format 2, and no ticket
   proposes one.

The map's open item, "MR-9's decision", is whether half 1 is owed, at which sitting, and whether half 2 waits for the
first format change. That decision is not answered here.

## What was executed and what was read

**Executed:** only read-only commands on 2026-12-13. `git fetch origin --tags`, `git show`, `git grep` and `git log -S` ran
against `origin/main` at `1ef2d105`. `gh issue view` and `gh search issues` ran on the tracker. No `dotnet test` ran.
No AWS command, apply, sitting, deployment or PingFederate run took place.

**Read**, all on 2026-12-13:

- #1675 and its map #1672
- #348, the body and all comments, including the row posts and sign-off cited above
- #242's comments, including the R, C1, C1′, N and T posts cited above
- #244's comments, including both "Gateway rollback" posts and the decision of 2026-11-30
- #1011 and #1632, searched for `rollback.sh` runs. #1209, searched for the format test
- #332, its body and comments: user story 17, failure-matrix row F13, and T4
- `origin/main:docs/runbooks/rollback.md`, `docs/runbooks/deploy.md` (lines 6 to 22), `contracts/gates.md` (G6 section)
- `origin/main:contracts/changes/p2-1-dynamodb-session-store.md` (the item table, line 208)
- `origin/main:src/Platform.Identity/DynamoDbSessionStore.cs` (lines 40 to 55 and 385 to 420)
- `origin/main:tests/Platform.Identity.Tests/DynamoDbProtocolTests.cs` (lines 51, 61, and 230 to 275)
- `origin/main:tests/e2e/Deployed/FragmentsObserverTests.cs` (lines 185 to 205), and the rollback mentions in `tests/Gateway.IntegrationTests` and `tests/e2e/Stack/IBrowserStack.cs`
- `origin/main:tools/scripts/rollback_tests.py` (header): its companion runs `rollback.sh` against doubles and touches no sessions
- `origin/main:docs/roadmap.md` (MR-9) and `docs/gaps.md` (GAP-11)
