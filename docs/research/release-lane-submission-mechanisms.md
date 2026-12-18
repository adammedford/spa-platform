# How a team submits a release change and the writer promotes it, in this account with one human

- **Ticket:** [Mechanisms for a team to submit a release change and the writer to promote it, in
  this account with one human](https://github.com/adammedford/spa-platform/issues/1874)
  (`wayfinder:research`), on the map [Wayfinder: the release lane, a team's routine release live on
  every instance with no operator step and no human review](https://github.com/adammedford/spa-platform/issues/1872).
- **Date:** 2026-12-17.
- **Branch:** `research/release-lane-submission-mechanisms`, off origin/main at `ff37cff6`. Pushed,
  never merged, as the map's notes say.
- **Method:** docs-only. Nothing was applied, no AWS credential was used, no AWS call was made
  against the project and the cell was not read. The `aws-mcp` connector failed to connect in this
  session (`uvx` missing), so every AWS fact below comes from public AWS documentation and public
  price-list files, fetched without credentials on 2026-12-17. Docker is present but nothing needed
  it. The repository is public and has one human account. I read the repository at `ff37cff6` and
  the resolution comments of the tickets the brief names. I read the repository's GitHub settings
  with `gh api` and changed none of them. Section 7 separates what was executed from what was only
  read. No PingFederate result appears here or was produced.

## Answer in brief

1. **Recommended: a request object, written by the team's own role and applied by an in-account
   writer.** The team writes one write-once request naming `{appId, release}` under its own app's
   prefix. An S3 event on the default EventBridge bus starts the writer as a short-lived ECS task.
   The writer reconstructs the candidate from the live base, runs qualification as a second
   short-lived task on the gateway image under the cell's task role, and promotes with a
   conditional write. This is the only mechanism of the three that needs:
   - no GitHub credential and no change to the federation picture;
   - no second human;
   - no standing compute.

   The publisher supplies an identifier and nothing else
   ([qualification under the runtime identity](https://github.com/adammedford/spa-platform/issues/1849)
   Q32). The writer is the only principal with registry write (Q37–Q38). Idle cost is **$0**. A
   sitting costs **under $0.05** for 40 submissions. Section 3.
2. **A pull request auto-merged on a required check does not fit the lane in this repository.**
   - One GitHub account cannot tell team A from team B.
   - The check runs from the pull request's own merge commit, so the pull request can rewrite it.
   - Auto-merge is switched off (`allow_auto_merge: false`; switching it on is Adam's call).
   - The document a pull request supplies is not an identifier.
   - A merge needs a credentialed drive into AWS that does not exist today.
   - Git becomes a second source of truth beside the S3 revision that recovery writes
     ([independent publication](https://github.com/adammedford/spa-platform/issues/1850) Q1–Q4,
     #1849 Q24).

   It stays the natural route for **trust changes**, which go to review. That is
   [Registry changes by reviewed pull request](https://github.com/adammedford/spa-platform/issues/1230)'s
   decision. On that path, the "no second reviewer" limit bites; the lane itself is not affected.
   Section 2.
3. **`spactl` run from a pipeline stand-in is not a separate mechanism.** Run under a team's
   credentials, it can only publish release keys and write the request, so it becomes the
   recommended mechanism's client. Run under writer credentials, it makes the pipeline the writer,
   and that breaks Q37–Q38 and
   [Team](https://github.com/adammedford/spa-platform/issues/1227) answer 6. `spactl` should gain a
   submit path to the writer, which is a change to a promised interface (ADR-0039). Section 4.
4. **The managed policy no longer documents an OIDC provider deny.** The managed-policies page,
   last modified 2026-12-17, has no `Provider` pattern. Its `DenyRestrictedFeatures` statement, on
   both plans, lists `iam:*SAML*`. This agrees with the live reads on
   [Read the AWS project's advanced-features state…](https://github.com/adammedford/spa-platform/issues/1271):
   the OIDC reads were allowed and the SAML read was denied. The "denied by the plan policy" premise
   of [GitHub's OIDC federation under the managed IAM experience](https://github.com/adammedford/spa-platform/issues/1222)
   and [What every P2-7 stand-in costs](https://github.com/adammedford/spa-platform/issues/1221) is
   stale for this action. Three things are still open:
   - the create itself was not tested (#1271 A2);
   - whether the resource control policy matches a web-identity call;
   - the bootstrap root's `sub` format mismatch (#1222 answer 5) still stands.

   This changes the options for
   [The pipeline stand-in after the federation refusal](https://github.com/adammedford/spa-platform/issues/1228).
   The recommendation here does not depend on it. Section 1.
5. **Every mechanism needs the same new work, so none of it separates them.** No qualification entry
   point exists in the gateway image today. Nothing stages a candidate document (Q9). No team role is
   in the apps root yet (Team answers 7–8 are decided but not built). Nothing restricts registry
   writes to one writer: the bucket policy denies only release writes without `If-None-Match`, and
   release deletes. Section 5.
6. **The recommendation has a contract cost, which the map's driver must weigh.** A request under
   `apps/{appId}/requests/` is never served, like `claims/`. But it adds a row to
   `contracts/s3-layout.md`, a contract in the unit of adoption, and it widens the team policy beyond
   Team answer 8's `releases/*`. The map's note says "no contract change comes from this map". The
   alternative that avoids the layout row is an SQS queue in reference Terraform, which identifies
   the sender by `SenderId`. It still changes `spactl` and adds a resource. Both are in section 3.
7. **What an adopter reuses (ADR-0039).** The reusable part is the protocol: request, then qualify,
   then conditionally promote, then adoption reported. It runs in the gateway image's qualification
   entry point, in `spactl`'s submit verb, and in whatever contract row holds the request. The
   EventBridge rule, the task definitions and the roles are reference only. With the pull-request
   mechanism, almost everything is GitHub glue that an adopter with its own review system would
   replace.
8. **What one human means here.** In a sitting, Adam assumes each stand-in team's role in turn, as
   Team answer 9 already records. That is the stand-in team acting, not a review and not an
   operator step in the lane. The only place one account blocks anything is the routed-to-review
   path for trust changes: "Pull request authors cannot approve their own pull requests" (#1222
   answer 8).

## Comparison

| | Pull request, auto-merged | Request object, in-account writer | `spactl` from a pipeline stand-in |
| --- | --- | --- | --- |
| Allowed by the managed SCP (as read 2026-12-17) | GitHub side: yes. AWS drive: OIDC role no longer documented as denied but the create is untested; CodeBuild allowed; long-lived keys rejected by ADR-0016 | Yes: `s3:*`, `events:*`, `ecs:*`, `iam:*` outside `role/managed/*` are in the Free Tier allow list; nothing used is in a deny | Depends on where it runs: same as the pull request's AWS drive |
| Idle, cell destroyed | $0 (GitHub Actions free on a public repository) | $0 | $0 |
| Idle, if left on | $0 event-driven; an in-account poller every 5 minutes about $2.14 to $2.40 a month (over $2) | $0: nothing runs without a request | as the pipeline's drive |
| Per sitting (2 teams, 40 submissions) | cents; CodeBuild $0.005 a build minute if used | under $0.05 | cents |
| One human, no second reviewer | Lane: one account cannot be two teams; needs a GitHub App or the one machine account per stand-in team. Review path: blocked | Runs: the operator assumes each team role (Team answer 9) | Runs only as the request's client |
| Who holds registry write | Whatever the merge drives: a CI-reachable principal | The writer task's role only | The pipeline, if given writer credentials (refused by Q37–Q38) |
| Q6–Q7 (validator cannot write; writer reads no secret) | Possible, if the driven principal runs qualification as a task | Yes, by construction: two task roles | As the pull request |
| Q31–Q33 (publisher supplies only an identifier) | No: it supplies a document; the writer must reduce the diff to `{appId, release}` | Yes: the key path, bounded by IAM to the team's prefix | Yes, if it only writes the request |
| Q34 (only the team's entry and a safe category) | Results posted where? A public pull request is public | A result object under the team's own prefix | As the request |
| Q37–Q38 (one protocol; no direct writes) | Git main and the S3 revision diverge on recovery and rollback writes | Yes | Yes as client; no as writer |
| Proves about the gateway | Little: GitHub settings | Qualification on the image under the runtime role, conditional promotion, adoption by every instance | `spactl`'s submit path |
| Adopter reuses | Almost nothing | The protocol and its two entry points | `spactl`'s verb |

## 1. What the managed policies allow, read again on 2026-12-17

"Managed policies for your organization"
(<https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html>) was
fetched raw with `curl`. Its `Last-Modified` header is `Thu, 17 Dec 2026 17:53:36 GMT` and its
SHA-256 is `ba75ce3c…2979e6c`. Searched as raw HTML:

- **`Provider` and `OpenIDConnect` occur zero times.** [GitHub's OIDC federation under the managed
  IAM experience](https://github.com/adammedford/spa-platform/issues/1222) quoted
  `DenyIAMRestrictedActions` with `iam:*Provider*` from this page on 2026-11-16, and found it twice.
  Today the IAM list sits in a statement with `"Sid": "DenyRestrictedFeatures"` in both `FreeTierSCP`
  and `PaidTierSCP`. That list is `"iam:*Alias*", "iam:*Organizations*", "iam:*SAML*",
  "iam:SetSecurityTokenServicePreferences", "iam:*LoginProfile*"`, then the group and
  server-certificate actions. The statement has no `Condition`. So `iam:CreateOpenIDConnectProvider`
  is no longer named by any statement on the page.
- This agrees with the reads recorded on
  [Read the AWS project's advanced-features state…](https://github.com/adammedford/spa-platform/issues/1271)
  on 2026-11-24: `list-open-id-connect-providers` was allowed, `get-open-id-connect-provider`
  returned `NoSuchEntity`, and `list-saml-providers` was denied by a service control policy.
  - **Not verified:** whether the create is allowed in this project. That test was not approved
    (#1271 A2), and none was made here.
  - **Still open from #1222:** whether the RCP's `sts:*` statement matches
    `AssumeRoleWithWebIdentity`.
  - **Still true from #1222:** the bootstrap root's `sub` condition cannot match this repository's
    immutable-subject tokens.
- **`ProtectManagedRoles`** still denies role changes only on `arn:*:iam::*:role/managed/*`. Roles
  outside that path, `iam:PassRole` and `ecs:RunTask` are named by no deny.
- **`FreeTierSCP`'s `AllowFreeTierServices`** is a `Deny` with `NotAction`. Its list includes
  `"codebuild:*"`, `"codeconnections:*"`, `"codepipeline:*"`, `"ecs:*"`, `"events:*"`, `"iam:*"`,
  `"s3:*"`, `"scheduler:*"`, `"sqs:*"`, `"states:*"` and `"sts:*"`. The supported-services page
  (<https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html>) lists
  Amazon EventBridge, Amazon Elastic Container Service, Amazon Simple Queue Service, AWS CodeBuild,
  AWS CodePipeline and AWS Step Functions under the Free Tier. The project's plan was FREE when
  #1271 read it on 2026-11-24.
- **The spend limit's early control** (`BudgetsSpendLimitDenyNewWorkloads`) denies creation
  actions, among them:

  ```text
  "ecs:CreateService", "sqs:CreateQueue", "events:CreateEventBus",
  "pipes:CreatePipe", "scheduler:CreateSchedule", "states:CreateStateMachine",
  "codebuild:CreateProject", "codepipeline:CreatePipeline"
  ```

  It does not name `ecs:RunTask`, `events:PutRule` or `s3:PutObject`. So the recommended
  mechanism's per-submission actions are not in it. A spend limit needs the Paid Plan (#1221), and
  this project is on Free.

## 2. A pull request to a registry source, merged automatically on a required check

**What the repository allows today** (read with `gh api`):

- The repository is public and owned by a `User`, with one collaborator.
- `allow_auto_merge: false`.
- Branch protection on `main` requires the status checks `Build and test`, `Terraform`, `Documents`
  and `CodeQL`. It requires no reviews, `enforce_admins` is false, and there are no rulesets and no
  environments.

GitHub's auto-merge page
(<https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request>)
says three things:

- "Before you use auto-merge, it must be enabled for the repository."
- "People with write permissions to a repository can enable auto-merge for a pull request."
- "Auto-merge merges a pull request automatically after all required reviews and status checks
  pass."

A lane check would be a fifth required check. Changing the setting and the protection is Adam's
decision.

**Where it fails in this repository:**

- **One account is every team.** "You may maintain no more than one free machine account in addition
  to your free Personal Account"
  (<https://docs.github.com/en/site-policy/github-terms/github-terms-of-service>). Two stand-in teams
  therefore need two identities that are not Adam: two GitHub Apps, since GitHub Apps "can also act
  independently of a user" and use "an installation access token"
  (<https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/about-creating-github-apps>),
  or Adam plus the one machine account. Each App's private key is a stored credential.
- **The check is the pull request's own.** For `pull_request`, "`GITHUB_SHA` for this event is the
  last merge commit of the pull request merge branch"
  (<https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows>).
  GitHub's own answer to protecting workflow files is `CODEOWNERS` approval "from a designated
  reviewer" (the security-hardening guide), and with one account that reviewer is the author.
  A-05, path ownership, does not run in CI by design
  ([What a pull request from a fork meets](https://github.com/adammedford/spa-platform/issues/1550)'s
  finding). So "only its own entry's release" would be a new required check that a pull request can
  edit. The writer must decide again in the account, and Q37 already requires that.
- **A document, not an identifier.** The team supplies a diff to a registry source. The writer must
  reduce it to `{appId, release}` and refuse anything else, and after that it is the request-object
  mechanism with a heavier front end.
- **Two sources of truth.** The writer reconstructs from "the latest eligible base" (#1850 Q1–Q4) and
  promotes recovery revisions itself (#1849 Q24–Q26). Neither is in git, so git main and the S3
  revision diverge after the first recovery or team rollback.
- **The drive into AWS needs a credential that does not exist today:**
  - **GitHub Actions with OIDC.** It is no longer documented as denied (section 1), but the create is
    untested and the `sub` mismatch stands. A merge made with `GITHUB_TOKEN` starts nothing: "other
    `GITHUB_TOKEN`-triggered events do not create workflow runs at all".
  - **A CodeBuild webhook or CodeBuild-hosted runner.** `codebuild:*` is allowed, at "$0.005 per build
    minute on `build.general1.small`" (#1222's read). It needs a stored GitHub credential, and
    "self-hosted runners should almost never be used for public repositories on GitHub, because any
    user can open pull requests against the repository and compromise the environment" (the
    security-hardening guide).
  - **An in-account poller** reading the public repository anonymously. It needs no GitHub
    credential, but it costs money idle (below).
- **Q34 on a public repository.** A refusal posted to the pull request is public. Only "the
  publisher's affected entry and a safe failure category" may be shown, and on GitHub that is
  everyone.

**Cost (us-east-2).**

- Idle with the cell destroyed: $0, since GitHub-hosted runners are free on a public repository
  (#1221).
- An in-account poller every 5 minutes is 8,640 one-minute Fargate tasks a month. At the smallest
  ARM size (0.25 vCPU / 0.5 GB), using the rates in section 3, 144 task-hours cost about $1.42, plus
  about $0.72 of public IPv4: **about $2.14 a month, over $2.** At the gateway's own 1 GB size it is
  about $1.68 plus the address, $2.40. A poller is acceptable only inside a sitting.
- Per sitting it is cents either way.

**What it proves and who reuses it.** It proves GitHub settings, not the gateway. An adopter with
its own review system replaces all of it. Reference only. It remains the reviewed route for trust
changes, which [Registry changes by reviewed pull request](https://github.com/adammedford/spa-platform/issues/1230)
decides.

## 3. A request object under the team's prefix, picked up by an in-account writer

**The flow.**

1. The team's role puts `apps/{appId}/requests/{requestId}.json`, or the fragment form under
   `apps/{appId}/fragments/{fragmentId}/requests/`, with `If-None-Match: *`. The body is
   `{"release": "…"}` and nothing else.
2. S3 sends the `Object Created` event to EventBridge. "After EventBridge is enabled, all events
   below are sent to EventBridge" (<https://docs.aws.amazon.com/AmazonS3/latest/userguide/EventBridge.html>).
   A rule on the default bus matches the `requests/` keys.
3. The rule's target is the writer's ECS task. Through an input transformer, "the parameters will be
   mapped 1-to-1 and passed through to `ecs.RunTask`"
   (<https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-targets.html>), so the object key
   reaches the task as an environment override.
4. The writer reads the live registry. It reconstructs the candidate by changing only that entry's
   (or fragment's) `release`, stages it, and starts the qualification task.
5. On a qualified result bound to the candidate's digest (Q9–Q10), the writer writes
   `registry/registry.json` conditional on the live version, as `spactl` already does. It then writes
   the team-visible result.

A rollback is a new request naming the earlier release, so write-once never collides.

**The four principals Q6–Q7 separate:**

| Principal | Holds | Never holds |
| --- | --- | --- |
| Submitter: the team's role (Team answers 7–8; not yet in the apps root) | `s3:PutObject` on its apps' `releases/*` and `requests/*`; `s3:GetObject` on those and on its results | the registry, a secret, another team's prefix, any `ecs:` or `events:` action |
| Rule role, trusted by `events.amazonaws.com` | `ecs:RunTask` on the writer's task definition; `iam:PassRole` on the writer's task and execution roles | anything else; AWS's managed `AmazonEC2ContainerServiceEventsRole` is `ecs:RunTask` on `*` and should not be used (<https://docs.aws.amazon.com/AmazonECS/latest/developerguide/CWE_IAM_role.html>) |
| Writer, an ECS task role | read the registry and requests; the conditional registry write; write results; `ecs:RunTask` on the qualification task definition; `iam:PassRole` on the cell's task role | any secret read |
| Qualification task: the gateway image by digest, under the cell's task role | what the gateway already reads: registry, `apps/`, the client-secret parameters | any write (P-03) |

**The Q31 exposure, and the main residual.** The service authorization reference lists RunTask's
condition keys as:

```text
aws:RequestTag/${TagKey}, aws:ResourceTag/${TagKey}, aws:TagKeys, ecs:capacity-provider,
ecs:cluster, ecs:enable-ebs-volumes, ecs:enable-execute-command, ecs:task-cpu, ecs:task-memory
```

No key constrains container overrides (`https://servicereference.us-east-1.amazonaws.com/v1/ecs/ecs.json`,
downloaded and parsed). So whoever holds `ecs:RunTask` on the qualification task definition and
`iam:PassRole` on the cell's role can override its command and run code with every secret the cell
reads. Here that is the writer. This is "writer compromise remains privileged exposure" (Q38) made
concrete, and it must be named as one of Q51–Q52's six exposures.

A Step Functions state machine with a fixed RunTask definition would hold that permission instead
of the writer. `states:*` is allowed. Its price was not read. Teams hold neither permission, and the
rule's target parameters are fixed in Terraform, so a team influences only the key name, which IAM
bounds to its own prefix.

**The bucket.** `infra/modules/cell/storage.tf` at `ff37cff6` has two release rules:

- `DenyReleaseWriteWithoutIfNoneMatch` on `apps/*`, conditioned on `s3:if-none-match` being null;
- `DenyReleaseDeleteExceptTeardown`.

A request under `apps/` is therefore write-once and undeletable, as a release key is. It is
**unservable**: the gateway maps request paths only into `releases/` (`contracts/s3-layout.md`: "No
request path maps to a claim"). Putting a request inside a release prefix instead would make it
servable at its own path. That is
[Team](https://github.com/adammedford/spa-platform/issues/1227)'s correction 2, so the request
cannot go there.

**Cost and contracts.**

- **The contract cost.** A new never-served prefix is a row in `contracts/s3-layout.md`, which is in
  the unit (ADR-0039 decision 1). Team answer 8's policy shape widens from `releases/*` to
  `releases/*` and `requests/*`. The map's note "no contract change comes from this map" therefore
  needs the driver's attention.
- **The alternative with no layout row.** An SQS queue in reference Terraform. `ReceiveMessage`
  returns `SenderId`, "For an IAM role, returns the IAM role ID"
  (<https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_ReceiveMessage.html>),
  so the writer can map sender to team. It adds a resource and a trigger (EventBridge Pipes or a
  poller), and it still changes `spactl`.
- **Result storage is open.** Results and requests accumulate, since nothing but teardown may delete
  under `apps/`. Whether an S3 lifecycle expiration is subject to that deny was not read. Storage
  bounds are #1850 Q16–Q17's.

**Cost (us-east-2, price list `AmazonECS` and `AmazonS3`, us-east-2 offer files, downloaded
2026-12-17).**

| Item | Rate |
| --- | --- |
| Fargate ARM vCPU | $0.03238 per vCPU-hour |
| Fargate ARM memory | $0.00356 per GB-hour |
| S3 PUT, COPY, POST or LIST | $0.005 per 1,000 |
| S3 GET and other requests | $0.004 per 10,000 |
| Public IPv4 address | $0.005 an hour (#1221) |

Fargate bills per second "with a 1-minute minimum" (#1221's read).

- **One submission** is two tasks at the gateway's 0.25 vCPU / 1 GB for one minute each: 2 ×
  (0.25 × 0.03238 + 0.00356) / 60 = **$0.0004**. A single-task cell gives tasks a public address
  (`task_assign_public_ip = !var.multi_task`), which adds about $0.0002. About 50 S3 requests add
  about $0.0003.
- **A sitting with 2 teams and 40 submissions** is about **$0.04**.
- **S3 events on EventBridge.** The pricing page says "aws.s3 events … are billed at the source", and
  S3's pricing page names no price for them (<https://aws.amazon.com/eventbridge/pricing/>,
  <https://aws.amazon.com/s3/pricing/>). The price is **undetermined**. At the custom-event rate of
  $1.00 per million, even 10,000 bucket writes in a sitting would be $0.01.
- **Idle: $0.** The rule, roles and task definitions bill nothing standing (inferred: the pricing
  page charges events, not rules). They live in the cell, so the platform root's destroy removes
  them.

**Proves and reuses.** This is the only mechanism that exercises the gateway's own claims:

- qualification on the image under the runtime identity (Q1–Q3);
- binding, expiry and conditional promotion (Q9–Q15);
- adoption by every instance (Q18, Q29–Q30). The writer is in the cell's VPC, so it can read each
  instance's `/readyz`, which matters for [What a team runs and sees](https://github.com/adammedford/spa-platform/issues/1875)
  question 3.

An adopter reuses the protocol, the image's qualification entry point and `spactl`'s submit verb.
The EventBridge wiring is reference only.

## 4. `spactl` run from a pipeline stand-in

`spactl` writes with "the credentials of whoever runs it" (`contracts/s3-layout.md`). Every registry
write goes through `CheckAndWriteAsync`, conditional on the live ETag (`tools/spactl/Commands.cs`).
`release activate` rewrites the whole document. So the question is which credentials the pipeline
holds:

- **A team's credentials.** `spactl release publish` works. `release activate` is refused, because
  the team cannot read or write the registry (Team answer 6). A submit verb that writes the request
  object makes this section 3's client, and the pipeline becomes wherever the team runs `spactl`.
  That is the team's own CI in an adopter's estate, and in a sitting it is Adam assuming the role.
- **Writer credentials.** The pipeline is then the writer. Q37 requires "the same protocol for …
  spactl submissions through the writer" and to "deny direct writes outside the authorised writer".
  Q38 calls writer compromise privileged exposure. Putting that principal on a runner that a public
  repository's pull requests reach is the shape the security guide warns against.

The pipeline stand-in's own options (GitHub OIDC, now unblocked on paper; CodeBuild; procedural
approval) are [The pipeline stand-in after the federation refusal](https://github.com/adammedford/spa-platform/issues/1228)'s
to decide. The lane does not need one. The `spactl` change is a promised-interface change
(ADR-0039), and its shape is #1875 question 1's.

## 5. What every mechanism needs anyway

Read at `ff37cff6`:

- **No qualification entry point.** A search of `src/` and `tools/spactl/` for `qualif` finds nothing.
- **No staged-candidate location.** The task role reads only the `registry` and `apps` prefixes
  (`infra/modules/cell/iam.tf`, `task_readable_prefixes`). So a staged candidate must sit under one
  of them, which is a layout row whichever mechanism is chosen.
- **No team role in the apps root.**
- **No one-writer rule.** The bucket policy has no statement restricting `registry/registry.json` to
  a writer principal, so today any principal with IAM write can write it (ADR-0002: "Phase 1 has no
  review or audit on registry writes").

These are WS1 and WS2 work under #1849 Q50, whichever mechanism is chosen.

## 6. Recommendation for the driver

Take section 3 as the lane's mechanism. Put the request-prefix question to Adam: a
`contracts/s3-layout.md` row, or an SQS queue in reference Terraform. Both change `spactl`. Leave
pull requests to trust changes under #1230. Pass section 1's correction to #1228 and to the P2-7 map.
This finding decides nothing. #1230 owns the writer's identity and the source of the registry.

## 7. What was executed, and what was only read

**Executed (2026-12-17):**

- `git fetch origin --tags`, then `git show origin/main:<path>` for every repository file named
  below. The base was `ff37cff6`.
- `gh issue view` on #1874, #1872, #1222, #1271, #1221, #1227, #1849, #1850, #1228, #1229, #1230 and
  #1875, and `gh search issues` for CodeBuild. I read the research findings
  `research/github-oidc-under-managed-iam`, `research/p2-7-stand-in-costs` and `research/fork-pr-path`
  from their branches.
- `gh api` reads of the repository settings, the rulesets, `main`'s protection, the environments,
  the collaborators and the owner type. Nothing was changed.
- `curl` of the managed-policies page and the supported-services page. Both were parsed with
  `python3 -I` and searched; SHA-256 values are in section 1.
- `curl` of `https://servicereference.us-east-1.amazonaws.com/v1/ecs/ecs.json`, and of the AWS price
  list offer files `AmazonS3` and `AmazonECS` for `us-east-2`, all parsed with `python3 -I`.

**Only read, through a page-extraction tool (2026-12-17).** Quotations above came back as
quotations. The EventBridge ECS tutorial page returned no content and is not cited.

- S3 "Using EventBridge"
- EventBridge "Event bus targets"
- ECS "Amazon ECS EventBridge IAM Role"
- EventBridge pricing
- S3 pricing (silent on events)
- SQS `ReceiveMessage`
- GitHub's auto-merge page
- "Events that trigger workflows"
- "About creating GitHub Apps"
- the GitHub Terms of Service
- the GitHub Actions security-hardening guide

**Repository files read:**

- `docs/agents/issue-tracker.md` → "Wayfinding operations"
- `docs/agents/aws-rules.md`
- `tools/aws-project.env` (the Region alone)
- `contracts/s3-layout.md`
- `tools/spactl/Commands.cs`
- ADR-0002, ADR-0016 and ADR-0039
- `infra/modules/cell/storage.tf` (bucket policy), `iam.tf` (task role prefixes), `ecs.tf` (public
  address) and `network.tf`
- the `infra/` file list

**Not verified:**

- whether `iam:CreateOpenIDConnectProvider` succeeds in this project;
- the RCP and web-identity question;
- the price of S3 events on EventBridge;
- Step Functions' and SQS's prices;
- whether lifecycle expiration is subject to the bucket's delete deny;
- how long qualification and writer tasks actually run (one minute each is assumed).

No AWS call was made against the project, and the cell was not read.
