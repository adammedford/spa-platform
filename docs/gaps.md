# The enterprise gap register

Each entry is one known gap between what Phase 1 delivers and what an enterprise adoption would
need. Workstream 6 keeps it current from findings (plan row 6.8,
`docs/plan/03-workstreams-and-tasks.md`): a review, a test, a walk or a decision that finds a gap
adds an entry here, and the entry closes when the row or ticket it names lands. G5's sign-off on #63
states that this register was reviewed.

An entry says what is missing, the risk it leaves, where it was found, and what would close it: a
Phase 2 row in `docs/plan/06-phase-2-and-risks.md`, a ticket, or "accepted for Phase 1, no plan". An
entry that a section elsewhere already argues in full points at that section rather than copying
it. `docs/plan/06-phase-2-and-risks.md` → "Enterprise gaps" is a source the register carries in
full: each of its areas has an entry, or names the entry that carries it, in GAP-17 to GAP-27 below.

## From decisions

### GAP-1. The task shares the load balancer's trusted subnets

- **Missing.** In Phase 1's shape, the cell's default (`multi_task = false`), the task sits in the
  load balancer's two subnets, so its own address is inside `ForwardedHeaders:TrustedNetworks`.
  Under `multi_task = true` the tasks sit in the private subnets, which that setting does not name
  (`infra/modules/cell/README.md` → "What the two-task cell adds"), so this gap is Phase 1's shape
  alone.
- **Risk.** In that shape, a tunnel holder can forge forwarded headers (threat T6), by the path
  `infra/modules/cell/README.md` → "One gap the shared subnets leave" sets out. Only operators hold
  that tunnel, and they can already run commands in the task (GAP-15).
- **Found.** `.scratch/overnight/issues/03-1.2-cell-network.md`: question 5 kept the shared subnets
  as a Phase 1 gap, and question 11 sent the entry here, which `.scratch/overnight/questions.md` Q23
  confirmed.
- **Closes with.** P2-4 (private subnets) and P2-9 (no ECS Exec). Accepted for Phase 1.

### GAP-2. Ending an app's sessions leaves the provider's session

- **Missing.** Ending every session of one app ends the gateway's sessions only. It is done with
  four `spactl` steps (`docs/runbooks/end-app-sessions.md`): `spactl app remove <app>`,
  `spactl wait` for that revision, `spactl app add` with the same definition and release, and
  `spactl wait` again. The app's host answers 404 between the remove and the add.
- **Risk.** The provider's session survives, so a user whose sign-in session at the provider is
  still live may be signed back in with no prompt. Nothing is revoked at the provider either.
- **Found.** #244, Q89 and Q94, which said #62 would note this gap here; #62 closed without it.
- **Closes with.** Accepted for Phase 1, which asks for no new lever. Provider logout and
  back-channel logout are P2-6's decisions, and ending one subject's sessions is ADR-0028's
  (`docs/adr/0028-back-channel-logout-outside-bff-by-subject.md`).

### GAP-28. No result against the real PingFederate is published

- **Missing.** The project runs PingFederate under Ping's DevOps evaluation licence. It treats
  Ping's subscription agreement as barring publication of test results or opinions about the
  product (#1269), so the repository publishes no evidence of the gateway against the real
  PingFederate. G7's public evidence is the composed suites in the `pingfederate` profile against
  `fixtures/TestIdp`. The run against the product is recorded only in a local store with no remote.
- **Risk.** An adopter cannot read from this repository that the gateway works with PingFederate.
  The profile's fit rests on the test provider's emulation of it.
- **Found.** #1269's resolution, 2026-11-16, Q4 and Q9.
- **Closes with.** An adopter's run of the composed suites against its own licensed PingFederate,
  or Ping's written consent to publish conformance results. Accepted, no plan.

### GAP-29. The connection bound does not bound an upstream that negotiates HTTP/2

- **Missing.** `ProxyLimits.MaxHttp11ConnectionsPerApi` in `Platform.Proxy` bounds the HTTP/1.1
  connections one app's API holds open in one task, and N-35 proves it over a cleartext upstream.
  Under an upstream that negotiates HTTP/2 the constant bounds neither connections nor concurrent
  requests: YARP 2.3.0 enables multiple HTTP/2 connections by default
  (`EnableMultipleHttp2Connections`, set in `ForwarderHttpClientFactory.ConfigureHandler`), and
  .NET 10's HTTP/2 connection injection consults no `MaxConnectionsPerServer`; only HTTP/1.1's does
  (`HttpConnectionPool.Http1.cs` against `HttpConnectionPool.Http2.cs`). The sources are cited in
  the constant's own comment.
- **Risk.** One app's API on an https upstream that speaks h2 can open as many connections, and
  carry as many concurrent calls, as its traffic asks for, so the bound gives no protection to the
  task or to the upstream in that case.
- **Found.** #715 Q5, which kept YARP's HTTP/2 default and sent this gap here; #738 Q1 named the
  constant for what it bounds; #741 added this entry. Related: GAP-6 (MR-4), the roadmap's row for
  the upstream timeout and the per-app bound, which this entry leaves as it is.
- **Closes with.** P2-10's measurement (`docs/plan/06-phase-2-and-risks.md`), and then either a
  demonstrated mitigation with its exit evidence or a written acceptance of the measured residual
  risk, as P2-10's "Findings closed or accepted in writing" asks; a measurement alone sets no limit
  (#799, Confirm Q22). Open. P2-10 has not landed.

### GAP-30. An entry whose secret cannot be read holds back every later registry change

- **Missing.** No check, at the write or before it, that the task role can read the secret a new
  or changed entry names. `spactl app add` builds the secret reference from the outputs document
  and makes no Parameter Store call (`tools/spactl/AppEntry.cs`); #1481 item 5 declined a metadata
  check there, because it would prove the operator's access and not the task role's. Once a
  snapshot is live, `src/Platform.Registry/RegistrySource.cs` rejects a whole registry document
  that names an unreadable secret (`RefreshOutcome.SecretsUnreadable`), keeps the live snapshot and
  reads the document again on the next poll. At a cold start only the affected apps are left out,
  unless no app's secret can be read: then the document is not applied and the task stays not ready.
- **Risk.** On a live cell, one such entry holds back every later registry change, an unrelated
  release activation or another app's onboarding among them, until the parameter is fixed or the
  entry removed. `spactl wait` times out, and the gateway logs the rejection. Seeing the stalled
  adoption from outside, per instance, is #1579's.
- **Found.** #1481, item 9.
- **Closes with.** Accepted, no plan; reopens (dated 2026-11-27) if an adopter reports multi-team
  registry contention where fixing the parameter or running `spactl app remove` is insufficient, with
  per-entry readiness reporting required alongside any partial live swap. The recovery is either to fix
  the parameter so the task role can read it, or to run `spactl app remove` for the entry, then
  `spactl wait` either way. Partial live swaps were declined on 2026-11-27 (#1583, Q2 and Q6): taking
  the revision without the app whose secret cannot be read would advance `/readyz` to revision N, and
  let `spactl wait` for N pass, while the new app's host still answers `404`. That breaks the
  onboarding completion invariant (`GLOSSARY.md` → Onboarding).

### GAP-31. The fragment boundary is logical, not isolation

- **Missing.** A shell and its fragments are scripts of one origin, the shell's host. The gateway
  gives each fragment its own client, token set, release and API routes, but in the browser the
  scripts cannot be told apart: one fragment's code can call another's namespace, its APIs among
  them, and the shell's (`contracts/http-contract.md` → "Fragments").
- **Risk.** A fragment's code, or a dependency it loads, reaches every other unit on the page. The
  per-fragment client bounds what the gateway forwards for a route, not what a script on the page
  can request.
- **Found.** The fragments spec, #961, "Out of Scope".
- **Closes with.** Accepted. Cross-origin iframes, one origin per fragment, would isolate; nothing
  plans them.

### GAP-32. At most 20 managed-login clients per Cognito pool

- **Missing.** Cognito allows 20 managed-login branding styles per user pool, one per app client for
  that client's life, so a cell's pool can give managed login to at most 20 clients across every
  app, shells and fragments together. A shell with five fragments uses six.
- **Risk.** A cell on the `cognito` profile runs out of managed-login clients well before it runs
  out of hosts, and the twenty-first client cannot be onboarded with managed login.
- **Found.** The fragments spec, #961, "The registry entry and the app definition", which keeps the
  count out of the contract.
- **Closes with.** Accepted: a fact of the `cognito` profile, not a limit of the contract. Another
  pool per cell, or another provider profile, lifts it.

### GAP-33. A removed or rotated fragment's tokens are not revoked

- **Missing.** Logout revokes each token set through its own current client, and a refresh or a
  fragment callback that finds the session gone revokes the grant it obtained
  (`contracts/http-contract.md` → "Sign-in" and "Logout"). Among what stays unrevoked are two
  kinds, and one short residual:
  - **No current credential can revoke it.** A removed fragment's set and a rotated client's are
    dropped and logged (outcomes `no_scheme` and `client_changed`, `contracts/telemetry.md`).
  - **Spared as a precaution,** while a live session or another user's grant may stand: a refresh
    whose write ends `superseded` or `exhausted`, a fragment callback whose merge ends `exhausted`,
    and a fragment callback whose tokens were issued for another `sub` than the session's. A provider
    may keep one grant per user and client, so revoking these could end a live one.
  - **A callback from before the upgrade.** A fragment callback that finds the session gone, but
    whose continuation an earlier build minted, before #1763, carries no `sub` to compare and revokes
    nothing. Such a continuation lives at most `ChainLifetime`, five minutes, so this can happen only
    during the rolling deploy that ships #1763 (#1605, decided 2026-12-14).
- **Risk.** Each such token lives at the provider until it expires: 780 minutes for a refresh token
  on poc (`infra/envs/poc/apps/main.tf`, the longest session plus an hour). A token copied before
  the change stays usable that long.
- **Found.** The fragments spec, #961, "Out of Scope", and its logout rule.
- **Closes with.** Deferred, open: a revocation by the old client's credential at removal or
  rotation, which no ticket carries yet.

### GAP-34. Secret rotation assumes one secret per app

- **Missing.** [secret-rotation.md](runbooks/secret-rotation.md) and the tooling it runs rotate the
  secret of an app's client. A shell with fragments has one client per fragment, each with its own
  secret, and no step rotates a fragment's.
- **Risk.** A fragment's secret is rotated by hand, or not at all.
- **Found.** The fragments spec, #961, "Out of Scope".
- **Closes with.** Deferred, open: a per-fragment rotation in the runbook and its tooling, which no
  ticket carries yet.

### GAP-35. One account holds every cell

- **Missing.** An account per cell, and a service control policy the project cannot write.
- **Risk.** The claim is bounded ("What cells share", #1243 Q2): a compromised gateway process in
  one cell reads nothing of another's, and there is no claim about the operator, anyone who can
  change IAM, shared quotas, `iam:PassRole` or the `aws/ssm` key. The single-grant paths hold by one
  statement each, with plan policy (P-03) their guard. The compromise drill runs in one direction.
- **Found.** The P2-8 spec, #1523, and "What cells share", #1243.
- **Closes with.** Accepted, with no plan in this project: an account per cell is the adopter's
  estate.

## What a mature release still needs (GAP-3 to GAP-12)

Each is argued in `docs/roadmap.md` → "What a mature release still needs", under its MR number. The
Status column is where each one's home is kept: closed, with its merge, or open, with the issue that
owns it, as in the GAP-17 to GAP-27 table. Found by reading the plan against the question "could
another team adopt this".

| Entry | Roadmap | Gap | Status |
| --- | --- | --- | --- |
| GAP-3 | MR-1 | No gateway version, and no rule for which registry documents a build accepts | Open. ADR-0019 settles which `schemaVersion` a build accepts; the build version and the rolling `schemaVersion` guards are specced in #1607, from the closed map #1580. |
| GAP-4 | MR-2 | Start-up and shut-down under load are undefined | Closed under the register's rule: #359 merged in [b637464](https://github.com/adammedford/spa-platform/commit/b63746420dd7955d5126360dc0b3171a38d38281), #363 in [043bb52](https://github.com/adammedford/spa-platform/commit/043bb52ebe67aff13b915363b42c71ebc0c6a2c8) and #541 in [6422a2a](https://github.com/adammedford/spa-platform/commit/6422a2a2c46ca03f6f6152e3123c6df3810ea18b). |
| GAP-5 | MR-3 | No performance budget and no capacity model, so the load test has no pass mark | Open. #1260 decided the budgets, the capacity figures and the rule that sets each from a measurement; the numbers wait on P2-10's load test, under the map #1251. |
| GAP-6 | MR-4 | No upstream timeout, no per-app bound, no trigger for rate limiting | Open. The upstream timeout is `contracts/upstream-contract.md` → "Timeouts and failures", and the HTTP/1.1 connection bound per app's API merged in [7c7be7d](https://github.com/adammedford/spa-platform/commit/7c7be7de60df53cf64c58b43e422d9cf7f817fb1), with GAP-29 carrying its HTTP/2 half. Per-app concurrency, login-start budgets and the contention measurement are #1579; the rate-limiting trigger is #1674. |
| GAP-7 | MR-5 | No catalogue of what the gateway does when a dependency is down | Closed under the register's rule: #543 and #739 merged in [c084038](https://github.com/adammedford/spa-platform/commit/c0840384031edb26222169903974fc654e0d9989), `contracts/http-contract.md` → "When a dependency is unavailable". #1605 extends the catalogue, and #1262 sets a recovery objective for each failure. |
| GAP-8 | MR-6 | The log and metric schema is not yet a contract a supporter can rely on | Open. The log and metric schema, with error-to-log correlation, is specced in #1607, from the closed map #1580. |
| GAP-9 | MR-7 | Package advisories only warn, and no cadence moves the pins | Open on #1679, the change request that fails CI on a high or critical advisory, decided on #1673. The image half and its pin cadence are ADR-0036 (#779, #1164); pins are swept by #82. |
| GAP-10 | MR-8 | Platform configuration is not validated at start-up | Closed under the register's rule: #1400 merged in [6e15f39](https://github.com/adammedford/spa-platform/commit/6e15f39363342a9497cbaf40716360077ede1f7d). |
| GAP-11 | MR-9 | A rollback across a session-record change is undefined | Open on #1678's decision. The same-format rollback is a deployed row of G9's sitting. The across-format half was deferred on 2026-12-13. It reopens with the first commit that changes `DynamoDbSessionStore.Format` or the session item's shape, which carries the reader of the previous format and a deployed rollback across the change. An unknown format reads as absent with one line (`DynamoDbProtocolTests`). |
| GAP-12 | MR-10 | No support statement and no service objectives | Open. The support statement is the change request #1683; the service objectives are #1262. |

## Threats accepted rather than refused (GAP-13 to GAP-16)

The threats in `docs/plan/01-plan.md` → "Threats" whose mitigation is a written acceptance, not a
refusal a test proves.

### GAP-13. The authorization code appears in URLs and access logs (T13)

- **Missing.** The callback carries the code in its query string, so it reaches the load balancer's
  access logs. Cognito documents no `form_post` mode.
- **Risk.** A reader of those logs sees codes. They are single-use, client-bound and protected by
  PKCE, so a code alone redeems nothing.
- **Found.** `docs/plan/01-plan.md` → "Threats", T13, which has no test.
- **Closes with.** P2-6's `form_post` decision for PingFederate. Accepted for Phase 1.

### GAP-14. The shared gateway process is compromised (T14)

- **Missing.** Every app is served by the same gateway, so one compromise reaches every app's sessions
  and secrets.
- **Risk.** Very high impact, low likelihood (`docs/plan/06-phase-2-and-risks.md`, risk 1).
  Least-privilege IAM is the only Phase 1 bound.
- **Found.** `docs/plan/01-plan.md` → "Threats", T14, which has no test.
- **Closes with.** P2-8 (security cells), on its deployed proof, not on its merge: the ticket that
  runs the compromise drill in a sitting with both cells, #1799, posts the sitting record there,
  and this entry's closing line cites that record's URL with the drill's deployed id and the two
  hermetic ids of G8's P2-8 clause, by the numbers #1779 gives them. GAP-35 carries what the cells
  leave shared, one account. Accepted for Phase 1.

### GAP-15. Operators reach a shell in the gateway through ECS Exec (T15)

- **Missing.** ECS Exec is on, because the operator tunnel needs it, and the root filesystem is
  writable.
- **Risk.** An operator, or whoever holds an operator's credentials, can run commands in the task.
  GAP-1 is one consequence.
- **Found.** `docs/plan/01-plan.md` → "Threats", T15, which has no test.
- **Closes with.** P2-9 (no ECS Exec, read-only root filesystem). Accepted for Phase 1.

### GAP-16. S3 is a hard dependency, and nothing bounds a login storm (T16)

- **Missing.** The registry keeps serving its last good snapshot, which F-09 proves. The rest of
  T16 is accepted: assets have no cache in front of S3, and no limit bounds a login storm.
- **Risk.** An S3 outage stops every app's assets, and a login storm reaches the provider unbounded.
- **Found.** `docs/plan/01-plan.md` → "Threats", T16, and `docs/plan/06-phase-2-and-risks.md`,
  risk 10.
- **Closes with.** Phase 2's caching and limits, which T16 and risk 10 name and no Phase 2 row's
  "What changes" column adds. The enterprise-gaps table in `docs/plan/06-phase-2-and-risks.md`
  sends "every asset request reads S3" to P2-10, whose load test measures that cost and adds no
  cache (GAP-5 is why the measurement has no pass mark yet). The cache and the limit themselves sit
  only in the deferred-features table there, which leaves asset caching to hosting and rate limiting
  to the request gate, with no trigger. GAP-6 and GAP-7 are the written-plan half.

## What the plan's enterprise-gap table names (GAP-17 to GAP-27)

One row per area of `docs/plan/06-phase-2-and-risks.md` → "Enterprise gaps", in that table's order.
#568's review found that eleven of the table's fourteen areas had no entry here, and #569 read
the table against GAP-1 to GAP-16 to place each. These entries were added after G5's
review on #63, so the header's sentence about that review does not cover them. They index the
frozen Phase 1 inventory, some of whose named closure work has already landed: they are not eleven
newly open gaps. The two middle columns are 06's cells verbatim, as the plan export froze them, and
the last column, read from the trunk when this section was written, is where an entry's current
disposition is established, by the evidence it links, under the closure rule above. A carried area
gets no new id and points at the entry that carries it. A plan row's merge is that row landing
under the closure rule, not its stage's gate: for P2-1 to P2-5 the gate is G6's deployed run and its
`g6-continuity` tag (#348), which `docs/roadmap.md` → "S8 Continuous: it survives its own
deployment" names.

| Entry | Area | Phase 1 state (historical: 06's cell) | Closes with (historical: 06's "Closed by") | Current disposition / evidence |
| --- | --- | --- | --- | --- |
| GAP-17 | Availability | One task. A deployment or crash interrupts everyone. | P2-4 | Open. Part of P2-4 merged in [1fbd6c8](https://github.com/adammedford/spa-platform/commit/1fbd6c8a1fb98c4defceebfd79dae57c2aeadf62): F1's shutdown and deployment settings, the poc root's continuity inputs and the two-task doubles. Two tasks across zones remain, in #347, which waits on #583. |
| GAP-18 | Session durability | In memory. Lost on restart. | P2-1 | Closed under the register's rule: P2-1 merged in [fa96201](https://github.com/adammedford/spa-platform/commit/fa96201287903c78ed639e230605472cfb5ceec1). The G6 gate is #348's deployed run and its `g6-continuity` tag, not this merge. |
| GAP-19 | Key durability | In memory. Cookies and in-flight logins die with the task. | P2-2 | Closed under the register's rule: P2-2 merged in [98e2317](https://github.com/adammedford/spa-platform/commit/98e231723d99912c4ff22dc1bacfb9f219c99cab). The G6 gate is #348's deployed run and its `g6-continuity` tag, not this merge. |
| GAP-20 | Revocation | A removed session stops working at once, but only because there is one task | P2-3 | Closed under the register's rule: P2-3 merged in [7bdfa2e](https://github.com/adammedford/spa-platform/commit/7bdfa2e0420f656f14a3abe9eeda09fc21cb8461). The G6 gate is #348's deployed run and its `g6-continuity` tag, not this merge. |
| GAP-21 | Network | Public address on the task, unrestricted outbound 443 | P2-4, P2-9; GAP-1 carries the shared-subnet half | Open. Part of P2-4 merged in [1fbd6c8](https://github.com/adammedford/spa-platform/commit/1fbd6c8a1fb98c4defceebfd79dae57c2aeadf62), with teardown's egress cases; private subnets, no public address and controlled egress remain, in #347, which waits on #583. P2-9's egress allowlist has not landed. |
| none | Operator access | ECS Exec enabled, so an operator can reach a shell in the gateway | P2-9; carried by GAP-15 | Carried by GAP-15. P2-9 has not landed. |
| GAP-22 | Identity provider | Cognito only. Non-standard logout. Authorization code in the URL. | P2-6; GAP-13 carries the code in the URL, GAP-2 the provider's session on logout | Open. P2-6 has not landed. Its contract decisions merged in [9231482](https://github.com/adammedford/spa-platform/commit/9231482b2c67f9bc3885f89092c9b388b3850ad3) (items 1 to 6) and [115e79d](https://github.com/adammedford/spa-platform/commit/115e79d5024f746d9a0450565c1d8f883dc5ec2a) (item 7, ADR-0028); the profile itself remains, and #545, CI's run of the suites under it. |
| GAP-23 | Secrets | Parameter Store with manual rotation | P2-7 | Open. P2-7 has not landed. |
| GAP-24 | Publishing | One publisher, the deployer, writes every app's releases | P2-7 | Open. P2-7 has not landed. |
| GAP-25 | Telemetry and audit | One log stream. No trace or metric export, no ALB access logs. | P2-7 | Open. P2-7 has not landed. |
| GAP-26 | Registry governance | One writer controlled by IAM. No review step. | P2-7 | Open. P2-7 has not landed. |
| none | Isolation | One cell for every app | P2-8; GAP-14 carries the compromise, GAP-35 the account's residue | Carried by GAP-14 and GAP-35. GAP-14 waits on the record of the sitting that #1799 runs, the compromise drill with both cells. GAP-35 is accepted, with no plan in this project: an account per cell is the adopter's estate. |
| none | Performance | Unmeasured. Every asset request reads S3. | P2-10; carried by GAP-5 and GAP-16 | Carried by GAP-5 and GAP-16. P2-10 has not landed. |
| GAP-27 | Assurance | No penetration test, no formal threat model review | P2-10 | Open. P2-10 has not landed. |
