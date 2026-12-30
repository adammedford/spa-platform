# Architecture decisions

One file per decision, numbered, in the format every file here follows: status, date, deciders,
plan ref, then Context, Decision, Alternatives rejected, Consequences, Evidence.

A draft carries no number until it is committed. It is titled, and cited, as `ADR draft: <title>`,
and the session that commits it takes the next free number at that moment. A scripted session
drafts an ADR and never commits one (ADR-0021 decision 4), so a number chosen while drafting is
only the one free then, and another ADR can take it before the draft lands (#116). When two
branches take the same number, the one that lands second renumbers its ADR before it merges.

ADR-0001 to ADR-0012 restate decisions D1 to D12 from the Plan tab, which is exported to
`docs/plan/01-plan.md`. The plan is a **frozen export** whose source of truth is the Claude Doc, so
it is never edited in place. These files are the **live record** of the decisions that meet the
threshold in "Where a decision lives" below. An amendment to one is a new ADR, and no decision is
an edit to `docs/plan/`.

Owner: integrator (`docs/plan/01-plan.md` → Workstreams).

| ADR | Decision | Plan |
| --- | --- | --- |
| [0001](0001-host-resolved-scheme-provider.md) | Resolve per-app schemes by host through a registry-backed scheme provider | D1 |
| [0002](0002-registry-as-versioned-s3-document.md) | Keep the registry as one versioned JSON document in S3 | D2 |
| [0003](0003-client-secrets-in-parameter-store.md) | Reference client secrets in SSM Parameter Store by name and version | D3 |
| [0004](0004-server-side-sessions-via-ticketstore.md) | Keep sessions in the cookie handler with `ITicketStore` and `SaveTokens` | D4 |
| [0005](0005-token-management-behind-iaccesstokensource.md) | Use Duende.AccessTokenManagement behind our own `IAccessTokenSource` | D5 |
| [0006](0006-yarp-routes-generated-from-registry.md) | Generate YARP routes from the registry | D6 |
| [0007](0007-host-prefix-and-fetch-metadata-over-samesite.md) | Defend across apps with `__Host-` cookies, Fetch Metadata and antiforgery, not `SameSite` | D7 |
| [0008](0008-session-required-before-any-asset.md) | Require a session before serving any asset | D8 |
| [0009](0009-immutable-release-prefixes.md) | Publish releases as immutable prefixes named by the registry | D9 |
| [0010](0010-wildcard-ingress-with-no-listener-rules.md) | Serve every host from one wildcard listener with no listener rules | D10 |
| [0011](0011-idp-differences-behind-iidpprofile.md) | Put identity-provider differences behind `IIdpProfile`, chosen per issuer | D11 |
| [0012](0012-cell-as-deployment-unit.md) | Make the cell the deployment unit | D12 |
| [0013](0013-platform-tag-and-bootstrap-exemption.md) | Name the platform tag `Platform = spa-platform`, and exempt the bootstrap root | — |
| [0014](0014-teardown-role-in-bootstrap.md) | Create the teardown role in `infra/bootstrap`, and derive its name from the cell | — |
| [0015](0015-shared-constants-across-a-workstream-boundary.md) | Keep a contract-fixed shared constant in `Platform.Abstractions`, and a dependency-measured one where it is measured | — |
| [0016](0016-plan-policy-without-aws-credentials.md) | Assert plan policy with mock providers, and keep AWS credentials out of CI | — |
| [0017](0017-g0-findings-fold-into-the-identity-contracts.md) | Fold Gate G0's Cognito findings in: adopt the reserve refresh design, and put the client credential style on the profile | — |
| [0018](0018-telemetry-is-the-outermost-stage.md) | Put `UsePlatformTelemetry` first, so every rejection the application answers is logged and counted under its rule id; name stages, never number them, outside the pipeline table | — |
| [0019](0019-registry-documents-a-build-accepts.md) | A build accepts the registry `schemaVersion` its schema names; refusing a value no build could apply is not a new version | — |
| [0020](0020-tickets-live-in-github-issues.md) | Tickets and specs live in GitHub Issues, worked through `gh`; the contracts, ADRs, glossary and merge bodies stay in the repository, and the markdown tickets filed before it are a read-only archive | — |
| [0021](0021-pre-accepted-answers-are-provisional.md) | A pre-accepted answer is provisional: a scripted session commits only to confirmed answers, to the documents a session steers by, and the human lands | — |
| [0022](0022-review-at-the-merge-path.md) | Hold review at `tools/land.sh`: merge only a head whose latest review record says merge, pinned to it, never `--admin`; no gate tag over an open review; required approving reviews rejected while one person holds the only account | — |
| [0023](0023-lane-code-may-rest-on-a-pre-accepted-answer.md) | A lane's code may rest on a pre-accepted answer; a steering document changes only on a cited authority, which the steering check requires and the reviewer weighs | — |
| [0024](0024-session-gate-in-process-and-refresh-lease-across-tasks.md) | One refresh per session across tasks: the in-process session gate stays, and a refresh lease, a contract type independent of the session record, is taken before the provider is called | — |
| [0025](0025-one-key-ring-per-cell-registered-by-hosting.md) | One data-protection key ring per cell, named `spa-platform-{cell}` and kept in Parameter Store under a per-cell prefix, registered by hosting; nothing registered when the section is absent | — |
| [0026](0026-track-the-workflow-scripts.md) | The workflow scripts under `.claude/workflows/` are tracked, as integrator code and not a steering document; every edit lands before the launch it is for, and CI parses each script the way the Workflow tool reads it | — |
| [0027](0027-track-the-project-skills-and-the-test-companion.md) | The overnight script's test companion, its fixtures and the project skills under `.claude/skills/` are tracked under the workflow scripts' rule; CI runs the companion on every push, a project skill is integrator code whose edits land before the sitting that runs them, and the user-level skills stay outside the repository | — |
| [0028](0028-back-channel-logout-outside-bff-by-subject.md) | Back-channel logout at `/signout-backchannel-oidc`, outside `/bff`, ends a subject's sessions on one app through a session index that removes by subject and lands with its endpoint at G7; a `sid`-only token is refused and cross-task `jti` replay is accepted | — |
| [0029](0029-prove-teardown-through-every-reader-of-the-platform-tag.md) | Prove teardown through every reader of the platform tag: IAM's own API for roles and customer managed policies, the cell's roles by name, and the tag query in the selected Region with INACTIVE ECS records and unknown EC2 ids dropped; amends ADR-0013's premise, not its decision | — |
| [0030](0030-workflow-test-companions-run-on-a-workflow-change.md) | The workflow test companions run when a file under `.claude/workflows/` changes, every one of them, in CI's Documents job and in `tools/check.sh --full`; a workflow script with no companion fails both | — |
| [0031](0031-contract-fixed-behaviour-lives-once-in-abstractions.md) | A contract-fixed behaviour every workstream would copy lives once in `Platform.Abstractions` as a public static type (`Rejection`, `Problems`), pinned by `PublicSurfaceTests` and held to the contract's own tables by a test; extends ADR-0015 decision 1 from a value to a behaviour | — |
| [0032](0032-change-requests-are-issues-and-each-decision-has-one-layer.md) | A change request is a `change-request` issue the human decides in a decision comment, which is a confirmed answer, and its own number is never authority; a steering change its ticket does not ask for is proposed as one; `contracts/changes/` is a closed archive; each statement about a decision has one layer, and only a new ADR amends an ADR; amends ADR-0020 decision 2, ADR-0021 decision 4 and ADR-0023 decisions 2 to 4 | — |
| [0033](0033-seven-startup-clocks-against-a-startup-floor-budgeted-at-twice-the-worst-max.md) | Time a gateway cold start by seven startup clocks against a startup floor, budget each clock at 2 × the worst max of its basis (local 4 / 6 / 7 s, the deployed column empty until #178), prove `B-` ids by the startup benchmark's verdict on their tiers (B-01 in L and D, B-02 in D), and open the tuning effort on a valid breach | — |
| [0034](0034-a-wrong-full-landing-on-main-stands-and-the-guard-sits-before-the-merge.md) | A wrong full landing on main stands: no trunk rebuild, no demotion form and no issue-reading pass in the roadmap derivation, the record corrected in prose; the guard sits before the merge, holding a full-landing subject while an open part ticket declares its row, and the merge of a row's last open part names the row once the carrier has landed it in part and never when the row is already landed whole (#332 D7, as #476 Q2 amended it) | — |
| [0035](0035-analyze-every-build-in-two-tiers-ramped-to-error-with-codeql-required.md) | Analyze source in every build at `10-all`, in a strict and a relaxed tier, with every security rule at error, ramped through pending lines in `.globalconfig`; CodeQL `security-extended` as a required job | — |
| [0036](0036-scan-every-image-in-ecr-and-in-ci-attest-with-buildkit-and-defer-signing.md) | Scan every image in ECR on push at the basic level and in CI with Trivy, failing CI on a HIGH or CRITICAL finding that has a fix; attest each image with BuildKit's SPDX attestations; defer signing until a verifier other than the signer exists; the pins sweep reads the base-image digests monthly; ECR encryption is AES256 | — |
| [0037](0037-foreground-confirm-posting.md) | Permit a foreground session to post the human's explicit, parser-checked confirmation with provenance; amends ADR-0021 decision 2 | — |
| [0038](0038-fragments-compose-into-one-shell-at-one-host-each-with-its-own-client-and-release.md) | Fragments compose into one shell at one host, each with its own client and release; one session record holds a token set per client, each with its own session gate and refresh lease; a fragments document is `schemaVersion: 2`; amends ADR-0024 decision 1 and ADR-0001's decision | — |
| [0039](0039-the-unit-of-adoption-is-the-gateway-image-its-contracts-and-spactl-the-infrastructure-is-a-reference.md) | The unit of adoption is the gateway image, its contracts and spactl; the infrastructure is a reference | — |
| [0040](0040-the-sign-in-chain-step-accepts-any-sec-fetch-site-protected-by-its-continuation.md) | The sign-in chain step, `GET /bff/chain`, is the one `/bff` path that accepts any `Sec-Fetch-Site`, protected by its continuation; refused steps end under `auth.chain`; amends ADR-0007's Fetch Metadata defence | — |
| [0041](0041-issues-carry-three-derived-label-groups.md) | Issues carry three label groups beside the triage labels, `kind:`, `area:` and `vendor:`, derived deterministically from the issue alone, written by the Actions workflow when an issue is opened, edited, reopened, labelled or unlabelled and reconciled by a daily run over every open issue (a parent's `kind:parent` waits for that run, since adding a sub-issue fires no event on it), never chosen by a session; the seven unused default labels are retired and `enhancement` and `bug` kept; extends ADR-0020 decision 1 | — |
| [0042](0042-the-gateway-validates-its-platform-configuration-at-start-up-and-refuses-to-start-on-a-failure.md) | The gateway validates its platform configuration at start-up and refuses to start on a failure; `Authority` and `BrowserOrigin` admit plain http on `127.0.0.1` and `[::1]` | — |
| [0043](0043-the-gated-session-rules-live-in-one-module-above-isessionstore-the-ticket-store-stays-an-ungated-adapter.md) | Keep the gated session rules in one module above `ISessionStore`, and the ticket store an ungated adapter | — |
| [0044](0044-a-body-rewrite-posts-its-changed-paragraphs-as-a-diff.md) | A body rewrite posts its changed paragraphs as a diff naming the questions applied, and the issue's edit history holds the previous body verbatim; amends ADR-0021 decision 6 | — |
| [0045](0045-audit-events-are-fixed-shape-lines-on-the-log-stream-from-one-writer-with-a-per-instance-sequence.md) | Audit events are fixed-shape lines on the log stream, `msg` `audit`, from one writer, `IAuditEvents`, implemented by `Platform.Telemetry`, with a per-instance `seq`; delivery is at least once to the P2-7 stand-in and a loss shows as a gap; a logout is one event about the session removal; neither the request line's nor the audit event's fields are renamed or removed | — |
| [0046](0046-the-workflow-folder-tracks-each-scripts-companion-and-the-commands-beside-the-scripts.md) | The workflow folder tracks each script's test companion, the fixtures and each command beside the scripts, each by a negation line of its own; amends ADR-0026 decision 1 and ADR-0027 decision 1 | — |
| [0047](0047-stamp-a-deterministic-build-version-into-the-unit-of-adoption-and-guard-registry-schemaversion-across-rolling-deployments.md) | A deterministic build version is stamped at compile time into the gateway and `spactl` and reported on `/readyz`, two start lines and `service.version`, never on the request line; registry `schemaVersion` is guarded across rolling deployments by a CI monotonicity check, a canonical per-version corpus, a two-host mixed-build test and a deploy-time preflight; completes MR-1, with a Status-line pointer on ADR-0019 | — |
| [0048](0048-apps-are-assigned-to-cells-by-risk-class-placed-by-data-classification.md) | Apps are assigned to cells by risk class, placed by data classification alone; the registry entry states it, platform configuration lists what a cell accepts, and the shared validator refuses the rest; criticality is recorded outside the contract; amends ADR-0019 decision 1 | P2-8 |
| [0049](0049-cells-in-one-project-share-the-operator-and-the-accounts-control-plane-and-nothing-a-cell-can-own.md) | Cells in one project share the operator and the account's control plane and nothing a cell can own; the compromise drill's claim is a compromised gateway process; one statement per path, held by plan policy, with a cell key on the ring; teardown's proof stays project-wide; amends ADR-0029 decisions 1 and 6 | P2-8 |
| [0050](0050-watch-every-dependency-daily-and-move-it-to-a-deadline-set-by-what-a-stale-one-can-harm.md) | Watch every dependency daily with a scheduled job and no agent, and move it to a deadline set by its dependency tier; every exception is dated; amends ADR-0036 decision 5 | — |

Those three open items closed on 2026-10-16, when Gate G0's items 2 and 3 passed against Cognito.
ADR-0017 records what the run found and amends each of them: ADR-0001's mechanism held, ADR-0005's
reserve refresh design is now **adopted** rather than held in reserve, and ADR-0011's profile gains
a client credential style. No decision carries open gate work at G0 now; the next gate work is
ADR-0011's PingFederate profile at G7.

## Where a decision lives

A decision is written as up to four statements: the rule as it holds now, its why, its provenance
and its authority. Each statement has one layer to live in, and a reader reads the layers in this
order. The plan is a snapshot and holds none of them going forward.

| Layer | For | Read |
| --- | --- | --- |
| A contract, `GLOSSARY.md` or another steering document other than an ADR (the set: `docs/agents/landing-work.md` → "A commit that changes a steering document") | The rule as it holds now | First, always |
| ADR | Why a hard-to-reverse choice was made, and what it rejected | Second, when the governing file cites it or a change would contradict it |
| Merge body | Provenance: which issue and decision moved the file, and the why of a decision with no ADR | When asking why a sentence changed |
| Issue comment (decision, grill record) | Authority and discussion; nothing is built on it directly | Last, for history |
| `docs/plan/` | The 11 October 2026 snapshot; a contract or ADR that differs wins | Background |

A change-request decision gets an ADR when any of these holds:

- (a) it amends or supersedes an ADR;
- (b) it is a change that waits for a gate under `contracts/README.md` → "What may land between
  gates" (changed stage, owner, signature, narrowed schema, rule id, renamed field);
- (c) it is hard to reverse, surprising without context, and the result of a real trade-off.

Otherwise the merge body states the why and cites the decision comment.

An ADR is amended only by a new ADR. The new ADR's Plan ref names the decisions it amends, the
older ADR's Status line gains `**Amended <date> by [ADR-NNNN](<file>):**` and what changes, and the
older body is not edited. A fact in an accepted ADR that a later change made stale, with no decision
changed, is not an amendment and gets no body edit either: the Status line gains a Status-line
pointer, one sentence naming the issue or commit that holds the current fact, restating no rule.
A change that would alter what a decision says is an amendment, however small, and takes a new ADR.
The "amended by change request" notes on ADR-0007, ADR-0009, ADR-0014,
ADR-0016 and ADR-0024, and the one in ADR-0014's body, stay as history.
