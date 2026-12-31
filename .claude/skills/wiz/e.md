# /wiz: sitting E, the G9 fragments run (#1011)

Read SKILL.md, c.md and d.md first. Rules 1 to 8, the prelude on every call, the remote route
and the post mode hold throughout. Start from an absent root. Run E0, E10, E1 to E5, then
E6 with E7 and E8 inside its hour, then E9, E11, E12 and ET. Never resume. After interruption
identify live commands, wait for a safe stop and offer ET only, using the original pin. A new
attempt starts at E0 with a fresh bundle.

## The decisions behind the rows

Before judging a row, drafting E12 or proposing a change to #1011, read Adam's
[Confirm](https://github.com/adammedford/spa-platform/issues/1071#issuecomment-6664726277), lines
Q31 to Q46. They answer questions 1 to 16 of #1011's grill, so Q41 answers question 11. Read each
beside its question under "Questions for Adam" on #1011, which the Confirm does not repeat. A line
that opens "yes" confirms the recommendation there with the terms the line adds. Q36, Q41 and Q44
replace it. Q39 has no line: question 9's recommendation is confirmed as it stood.

Later decisions change some of these, and the latest holds. Some are on the ticket that raised them:

- [#1933](https://github.com/adammedford/spa-platform/issues/1933#issuecomment-8074825515): O1 may
  accept a record exactly one hop short at an engine's redirect limit.
- [#1932](https://github.com/adammedford/spa-platform/issues/1932#issuecomment-8019062098): O2's and
  O3's calls go to `/pad`.
- [#1967](https://github.com/adammedford/spa-platform/issues/1967#issuecomment-8054983410): how many
  attempts a refresh's write gets, which is the budget in O2's criterion.
- [#1968](https://github.com/adammedford/spa-platform/issues/1968#issuecomment-8054983698): what O2's
  confirmation of the gates and leases depends on.
- Q40 has rows 7 to 11 inside O8's hour. Only rows 7 and 8 still run there. Row 10 runs before row 1
  (Q43), and rows 9 and 11 run after the hour (#1940), as this guide orders them.

The rest are on #961 and #1011. This lists every comment `@adammedford` posted there but the rows'
posts. Read each one that decides something, and follow its links:

```bash
for n in 961 1011; do gh api --paginate "repos/{owner}/{repo}/issues/$n/comments" --jq '.[] | select(.user.login == "adammedford" and (.body | test("^## E[0-9T]") | not)) | "\(.created_at[:10]) \(.html_url) \(.body | split("\n")[0][:110])"'; done
```

## Record and stops

Show every expanded command, its effect and its levers before asking for approval. Each approval
covers that command alone. For every reference to C or D use its commands, never its post targets.
Check `git check-ignore "$E/probe"` before writing under .scratch/sitting/log/<pinned date>/.
Keep private files mode 600, directories 700. Use captured for private reads, shown for display.
Never print raw credentials or plans. Stop if redaction cannot be assured.

Each step posts on #1011 only, headed e.g. `## E3, row 3` (E0 and ET by step alone). Include
the deployed commit, each command with exit and key lines, browser and version where applicable,
task ids without ARNs, each evidence file's name and SHA-256 (`shasum -a 256`), and rule 4's
footer. Use a fresh draft per step. Run `python3 -I tools/wiz_redact.py < "$E/post.md" > "$E/post.redacted.md"`.
Only after exit 0, human review and approval run `gh issue comment 1011 --body-file "$E/post.redacted.md"`.
Retain each URL. No relabel, unblock, close, box tick, Confirm or tag.

Post a skipped or incomplete row as such. Preserve `not proved:` and `failed:` verbatim, ask
whether to continue or go to ET. Rule 7 stops, unsafe state, failed restoration and missing
prerequisites take precedence. Never roll forward on a failed precondition. A test pulling a lever outside
the FragmentsTests header stops E. Check the header again after every fast-forward.

## Saved plans and image checks

Use N's guarded init and saved plans. For each manual apply, show
`shown terraform -chdir="$root" plan -input=false -out="$plan" <inputs>`, then
`shown terraform -chdir="$root" show "$plan"`. Use absolute, private paths. Only on a fresh
confirm after the review run `shown terraform -chdir="$root" apply -input=false "$plan"`.
E0's image change and E1's two configuration changes may each replace only
`module.cell.aws_ecs_task_definition.gateway`, with the service updated in place as in D2.
Any other replacement or destruction stops E. For deploy.sh and rollback.sh preview the image
change per C1 and confirm on launch, naming the expected replacement and image.

After each roll, wait for `shown aws ecs wait services-stable --cluster spa-poc --services gateway`.
Use C2's describe-services and describe-task-definition block, then `captured aws ecs list-tasks
--cluster spa-poc --service-name gateway` and `captured aws ecs describe-tasks --cluster spa-poc
--tasks <all running task ARNs>`. Require two healthy serving tasks on the intended revision.
Keep the gateway's pinned index digest and ECS imageDigest separately, checking the latter
against the index or its linux/arm64 member as cell-common.sh does. Rebuild C2's environment.tsv
and platform-config.json after each change, saving the previous pair under the step's name.
Recheck the tunnel with `shown tools/scripts/verify-tunnel.sh /healthz` and D2's revision wait
against both serving ids. Stop on disagreement.

## E0, rollback with live sessions

Follow #1688 and #1689 before the first fragment write. Read the landed ContinuityTests method
beside F-22, its switches and synchronization point. Resolve its exact name from the rollback
row in contracts/test-ids.md and the class. Stop before provisioning if absent or ambiguous.
Record `git rev-parse HEAD`, `git rev-parse '6d0856cc^{commit}'` and `git diff --stat 6d0856cc HEAD -- src/`.
Require different gateway sources. Use `gh run list --commit "$HEAD_SHA" --workflow ci.yml` and
`gh run view "$RUN_ID" --json jobs` to identify a CI run at that exact fragments commit whose
`Build and test` job concluded success, and `gh run view "$RUN_ID" --log` for its composed
suite. A run whose `Build and test` job was skipped still reads success and is no composed
suite. Stop on any drift.

1. Run N steps 1 to 6, with the initial apps definitions only. After step 3 save
   `cp -p infra/envs/poc/platform/terraform.tfvars "$E/terraform.tfvars.phase1"`.
   Show D2's diff adding multi_task, the DynamoDB store and data protection prefix from the
   example before N's first platform apply. Leave fragments_per_shell unset. Check the second
   platform plan for no drift before changing inputs. If an empty MockApi__FragmentClients
   disappears on ECS and causes replacement, report F-07 drift and stop (#1692).
2. In place of N step 7, build the old image first. Use a private directory outside the repo
   and `git worktree add --detach "$old" 6d0856cc`. Check its HEAD and clean status. Use the
   cell's ECR login and gateway repository from outputs, with a fresh tag. Read the
   pinned SBOM generator, `sbom="$(sed -n 's/^SBOM_GENERATOR_IMAGE=//p' tools/scripts/image-pins.env)"`,
   and stop if it is empty (#2087). Show
   `shown docker buildx build --pull --platform linux/arm64 --attest "type=sbom,generator=$sbom" --provenance=mode=max --file "$old/src/Gateway/Dockerfile" --tag "$repo:$tag" --push "$old"`.
   Resolve the tag with `captured aws ecr describe-images --repository-name spa-poc/gateway --image-ids imageTag="$tag"`.
   Pin repo@sha256 in the saved platform plan with `-var "gateway_image=$pinned" -var health_check_path=/readyz -var gateway_writable_root=false`.
   On success persist exactly these values in images.auto.tfvars as apply_images does. Refresh
   outputs with `shown tools/scripts/poc/seed.sh` without --shell. Start the tunnel as C1 does,
   check both tasks and save provenance. Show the clean worktree before confirming
   `git worktree remove "$old"`. No unapproved cleanup.
3. Stop the tunnel per C1. Run `shown tools/scripts/deploy.sh` on the verified fragments commit.
   Save its family revision number and ECS digest for E10. Restart the tunnel and verify.
   The row writes its rollback signal, a line starting `row10: run rollback.sh now`, to standard
   output. `dotnet test` keeps that output from the terminal and from any file (#1216), so launch
   the row through the suite's console runner, as D6 launches row 6. Set the deployed switches
   below and #1689's declared inputs, and start it in the background:
   `shown dotnet run --project tests/e2e -- -method "Gateway.E2ETests.Deployed.ContinuityTests.$rollback_method" -result-junit "$E/E0-row10.junit.xml" > "$E/E0-row10-test.out" &`
   In the same call, write its pid to a private file at once, since no shell variable outlives
   the call: `echo $! > "$E/E0-row10.pid"; chmod 600 "$E/E0-row10.pid"`. Require its live
   registry check (schemaVersion 1, no fragments) and sessions signed in on this build. Wait for the line starting
   `row10: run rollback.sh now` from this run in `$E/E0-row10-test.out`. Stop if the test exits
   before the line appears. Verify the previous distinct image is the pinned old one.
   Immediately before the launch, in the launch's own call, check that the row is still running
   (`kill -0 "$(cat "$E/E0-row10.pid")"`). Stop if it has exited, even if the line is already in
   the file. On launch confirm run bare `shown tools/scripts/rollback.sh`. Then wait for the row
   to end by polling `kill -0 "$(cat "$E/E0-row10.pid")"` until it fails: `wait` cannot reap a
   job another call started, and would return 0 whatever the row did, as `shown` ends with `tee`.
   Require the final `exit=0` from `shown` in `$E/E0-row10-test.out` and a fresh
   `$E/E0-row10.junit.xml` showing exactly the selected Row10 test executed and passed, with no
   skips or failures. Stop on missing or conflicting evidence. Collect both digests, zero 401s,
   5xx and SessionFormatUnknown lines, and 200 for each session on the old tasks. Stop on any
   miss. Verify a live login using D0's LoginKindsTests.
4. Inspect `git show 6d0856cc:contracts/infra-outputs.schema.json` at properties.clients.additionalProperties.
   Check it with
   `git show 6d0856cc:contracts/infra-outputs.schema.json | jq -e '.properties.clients.additionalProperties | has("properties") and (.properties | has("fragments"))'`.
   Check both pipeline exits. A successful read and jq false with additionalProperties false
   mean refusal. Quote the refusal if absent. This checks
   the old tooling's outputs schema. The gateway reads the registry, so this says nothing about
   F-31. Either schema verdict proceeds. A failed read is no verdict.
5. For infra/envs/poc/apps set `P=$(mktemp -d)` outside the repository and use `$P/apps.tfplan`
   with `-var 'definition_dirs=["../../../../fixtures/apps","../../../../fixtures/fragments"]'`.
   Review client additions, confirm, apply, then show and confirm removal of that private
   directory with `rm -rf "$P"` even on abort. Keep the path across calls. Run
   `shown tools/scripts/poc/seed.sh` without --shell to refresh outputs. Verify clients.shell
   and its fragment clients privately. Registry must still be v1. Post E0 including both
   commits, CI URL, revisions, hashes, login and rollback outcomes, schema verdict and apply.

## Row command

Give each run a step name of its own (E9a and E9b separately, a rerun as `E6-rerun`). Set step
and method to literal entries in the same call. `tools/wiz_row.sh` runs one row under `dotnet
test`. Run it first with `--print`, which starts nothing and writes nothing, and show the settings
and the whole command it prints. On approval of that command run the second line, bare and not
under `shown`: the script writes the command, the output and the exit to the record itself.

```bash
tools/wiz_row.sh --print "$step" "FragmentsTests.$method"
tools/wiz_row.sh "$step" "FragmentsTests.$method"
```

It refuses a step whose evidence directory exists or is not ignored. It exits 0 only when the row
exited 0 and its report shows exactly one test executed and passed, with none skipped, and
otherwise exits non-zero with the row's own status where there is one. Its files are `$E/$step/`,
`$E/$step.start`, `$E/$step-test.out` and `$E/results-$step/`. Check that the row's evidence is in
`$E/$step/`: the script does not judge it.

E0's rollback row and E10 write a line the operator waits for, which `dotnet test` withholds
(#1216), so they use the console runner's command in their own steps and not this script. Each
takes these exports in its own call, with a step name of its own. Before either, check
`git check-ignore "$E/$step/x"`, then create the directory with `mkdir -m 700 "$E/$step"`, and
stop if it already exists. Require exactly one executed test, no skips and its evidence.

```bash
export SPA_E2E_STACK=deployed SPA_G9_SHELL=shell
export SPA_E2E_EVIDENCE="$PWD/$E/$step" SPA_E2E_PLATFORM_CONFIG="$PWD/$E/platform-config.json"
export SPA_E2E_OUTPUTS="$PWD/infra/envs/poc/outputs.json"
```

## E10, row 10

`G9_a_pre_fragments_build_refuses_a_schemaVersion_2_document_across_a_rolling_deploy`

Export SPA_G9_PRE_IMAGE_COMMIT (full 40 characters), SPA_G9_PRE_IMAGE_DIGEST and
SPA_G9_FRAGMENTS_IMAGE_DIGEST (E0's ECS digests) with the row command's exports. Prepare
`jq '.fragments |= .[:5]' fixtures/fragments/shell.json > "$E/shell-5.json"` and check five ids.
The observer writes its ready signal, a line starting `F-31: observer polling`, to standard
output once a read of the service's tasks finds every one on the pre-fragments digest.
`dotnet test` keeps that output from the terminal and from any file (#1216), so this row alone
of the FragmentsTests rows runs through the suite's console runner, as E0's rollback row does.
After the row command's directory check and exports, start it in the background:
`shown dotnet run --project tests/e2e -- -method "Gateway.E2ETests.Deployed.FragmentsTests.$method" -result-junit "$E/E10.junit.xml" > "$E/E10-test.out" &`
In the same call, write its pid to a private file at once, since no shell variable outlives the
call: `echo $! > "$E/E10.pid"; chmod 600 "$E/E10.pid"`. The driver sends its control before it
reads the tasks. Require the ready line from this run in `$E/E10-test.out`, and check that the
row is still running, `kill -0 "$(cat "$E/E10.pid")"`, in the write's own call, immediately
before the first fragment write. Stop if it has exited, even if the line is already in the file. If the line
does not appear, hold the write and report it.
With it watching, confirm the first fragment write, `shown tools/scripts/poc/seed.sh --shell "$E/shell-5.json"`.
Check v2 and the new revision. Confirm on launch `shown tools/scripts/rollback.sh --to-revision "$fragments_revision"`
using E0's saved number. Never rebuild here. Verify task convergence, then wait for the row to end by polling `kill -0 "$(cat "$E/E10.pid")"`
until it fails, since `wait` cannot reap a job another call started.
Require the final `exit=0` from `shown` in `$E/E10-test.out` and a fresh `$E/E10.junit.xml`
showing exactly the selected test executed and passed, with no skips or failures. Stop on
missing or conflicting evidence.
Post the old tasks' refusal and the new tasks' adoption of the same revision with both digests.
No bare rollback is safe after the write.

## E1, row 1

`G9_O1_redirects_and_the_cap_are_recorded_in_each_engine_at_N_0_to_6`

Show the entry writes at each N and restoration. Show the diff appending `fragments_per_shell = 6`
to the platform terraform.tfvars (stop if already present). Raise with a saved platform
plan and confirm. This plan reads the apps state after E0's client creation (#1663).
Verify privately that the mock API receives the shell's client id and those of its fragments,
including after reversal, before E2 (#1932).
Rebuild C2's config and verify Policy.FragmentsPerShell is 6 in the file spactl uses via --config.
Run `shown tools/scripts/poc/seed.sh --shell fixtures/fragments/shell.json` and wait on both tasks.
Run the method once. Require Chromium, Firefox and WebKit counts for N=0 through 6, each hop
and the comparison with 20. A missing engine is not proved.

Even on failure, write down with `shown tools/scripts/poc/seed.sh --shell "$E/shell-5.json"`.
Read the live revision and five fragments, then run `shown spactl wait --url https://app1.spa-poc.test:8443 --revision "$revision" --instances "$id1,$id2"`
against all serving tasks. Only after convergence remove exactly the added line and confirm the separate
saved default plan and apply. Rebuild the config, check the default of five and both tasks.
Post both plans, confirms, entry revisions, waits, counts and restoration before E2.

## E2 to E11

Each line selects the row command once. Show the named effects before approval. For rows without
a listed infrastructure lever, announce none. Record each result below alongside the common evidence.

- **E2, row 2** — `G9_O2_refresh_latency_and_write_contention_are_recorded_on_one_task_and_two`.
  Scale to one task and two. Record p95 at 1+5, CAS conflicts, attempts and run ids by topology.
  Check two tasks restored. Keep the callback overlap record separate for E12.
- **E3, row 3** — `G9_O3_a_successor_obtained_during_logout_is_refused`.
  Race logout and refresh across tasks. Record successor rejection. A counterexample blocks G9
  until Adam accepts the residual on #961 and docs/gaps.md records it.
- **E4, row 4** — `G9_O4_the_record_size_and_write_capacity_are_recorded`.
  Also export SPA_G9_O4_TABLE from Session.TableName in the current config. Record serialized
  bytes and DynamoDB write units for 1+5.
- **E5, row 5** — `G9_O5_the_hashed_import_map_cases_in_each_browser`.
  Publish the shell release, change the entry and restore release and CSP. Check restoration.
  Record strict hash, wrong hash, CRLF with LF hash and sha384 source in each engine.
- **E6, row 6** — `G9_O8_the_fallback_is_page_less_inside_the_managed_login_hour_and_prompts_after_it`.
  Start in the background. Keep the Chromium session alive. The row picks the live
  entry's last fragment at its start and uses it again after the hour, so nothing changes the
  shell's fragment list while it runs. During its managed-login hour run E7, then E8. E10 already
  ran. Join E6 before E9, whatever its verdict. Post E6 once with both timestamps, elapsed time,
  prompt-free first half and prompted second half. Report any overrun.
- **E7, row 7** — `G9_O9_header_limits_are_recorded_against_the_merged_csp_at_the_cap`.
  Require five live fragments and the mock API ids from E1. Record merged CSP size, the ALB
  limit and each browser limit. Record no Kestrel limit: the cell cannot measure one. In its
  place record the local test the row names and the header size that test sends, which must be
  at least the ALB's figure. A /pad client_not_admitted is missing evidence.
- **E8, row 8** — `G9_O12_the_entry_module_imports_and_its_relative_chunk_resolves`.
  Record entry.js load and relative assets chunk resolution in Chromium.
- **E9, row 9** — first `G9_O13_the_chain_completes_and_each_step_s_fetch_metadata_is_recorded`,
  then `G9_O13_a_replayed_foreign_or_expired_step_lands_on_root`.
  The [E9 decision](https://github.com/adammedford/spa-platform/issues/1632#issuecomment-7721849305)
  permits two guide writes around these calls. The class itself pulls no new lever.

  1. After E8, and once E6's process has ended, verify the live shell matches E1's
     five-fragment entry, including order, releases and CSP. Save its revision and entry
     privately. Check the saved definition's hash, then run
     `jq '.fragments |= .[:2]' "$E/shell-5.json" > "$E/shell-2.json"`.
     Verify exactly the first two ids remain and no other field changed. Leave the cap alone.
  2. Show the seed's normal app and release steps and the shell change. On separate rule 2
     confirm run `shown tools/scripts/poc/seed.sh --shell "$E/shell-2.json"`. Read back the
     new live revision and two expected fragments. Repeat E1's spactl wait with that revision
     and fresh serving ids. Require both tasks, rechecking membership after the wait.
  3. Only after convergence run E9a and E9b separately in the order above. Verify N=2 before
     each. Record each hop's Sec-Fetch-Site, Mode and Dest and completion per engine. Record
     replay, foreign continuation and expiry after five minutes landing at / with unchanged
     record.
  4. On every exit after the setup attempt, including a failed test, inspect live state.
     If the two-fragment write landed, show the restoration and obtain a fresh rule 2 confirm
     for `shown tools/scripts/poc/seed.sh --shell "$E/shell-5.json"`. Compare the restored
     entry to the saved five, then repeat E1's wait for the restoration revision on every
     serving task. On unexpected drift, a declined confirm or uncertain convergence, stop,
     report the live state and hold E11. Never overwrite an intervening edit.
  5. Post both commands, exits, definition hashes, counts, revisions, task ids and wait
     results with row 9, including both test outcomes. Require verified restoration before
     continuing to E11. Keep the original test verdict even when restoration succeeds.
- **E11, row 11** — `G9_O10_F_T5_two_racing_publishes_on_the_cell_s_bucket_complete_once`.
  Show activation of the winner. Record both publishes, one completion and the S3 412 or 409 refusal.

## E12, row 12

Run `git grep -nE 'FragmentsPerShell|MergeBudget|fragments_per_shell|merge_budget'`. Inventory
every placeholder declaration, including defaults, schemas, tests and prose. Draft a change
request with current and proposed text, ownership, citations and acceptance checks. Derive the
cap from O1 and MergeBudget from the callback contention record (attempts, tasks and elapsed
bound), never the refresh measurements. Hold if either record is insufficient. Show the draft,
redact in post mode, run `python3 -I tools/ticket_shape.py --since "$draft_start_utc" --title "$title"`
and resolve possible duplicates. Only after Adam approves the exact create command run
`gh issue create --title "$title" --label change-request --body-file "$E/request.redacted.md"`.
Post the figures, rationale and URL or held reason. Edit no defaults here.

## ET

Wait for live commands to finish. Before destruction use C2's block again and save the deployed
task definition environment, platform config and index and task digests in the private bundle
for #1011's configuration-equivalence check. Hash them. Stop on a missing capture. Close the
tunnel. Show T's complete case list and obtain launch confirm for `shown tools/scripts/teardown.sh --yes`.
It runs `verify-teardown.sh --cell poc` itself. Require both verdicts and exits. Restore the
saved Phase 1 tfvars as D10 does and verify with diff. Post hashes, teardown and verification
results and restoration. Print posted URLs and held work. G9 gate evidence and the tag wait
for E12's request to be edited and the evidence to be checked for configuration equivalence.
