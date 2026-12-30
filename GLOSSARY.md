# Glossary

The vocabulary of the Enterprise SPA Platform. Use these terms in issue titles, test names, commit
messages and code. Where a term has a tempting synonym, the entry says which word to avoid.

Definitions are drawn from `docs/plan/`, the frozen export, and from the decisions made since, which
`docs/adr/README.md` → "Where a decision lives" places. A term that changes meaning is changed here,
by a merge that cites the decision that moved it.

## The unit of deployment and the unit of tenancy

**Cell** — the whole stack: ALB, service, bucket, registry, secrets prefix, session store and key
ring. The deployment unit. Every module takes a cell name (`Platform:Cell`) from day one, and the
name is part of every resource name. Every task of a cell shares one key ring, and no two cells
share one. A cell serves exactly one risk class. A cell owns its identity provider's clients and
their credentials, its domain and certificate, its state and its image repositories; what two cells
in one platform project still share is listed in ADR-0049. Phase 1 runs one cell. See ADR-0012 and
ADR-0025.

**Key ring** — the set of keys under which a cell's gateway protects what it hands to browsers and
stores: session cookies, login state, antiforgery tokens and, from Phase 2, stored session tickets.
Every task of a cell shares one ring and no two cells share one; a value protected under one ring is
unreadable under another, and under the same keys by a gateway of another cell name. In Phase 1
each task has a ring of its own, the "key durability" gap P2-2 closes. See ADR-0025.
_Avoid_: "keys" alone, which also means client secrets and KMS keys.

**Risk class** — the category an app is placed in to decide which cell serves it. A cell serves
exactly one risk class and an app is onboarded only into the cell of its own. The classes are this
project's own scheme of two, in place of a corporate scheme it cannot know.
_Avoid_: "tier", which is the hermetic tier; "tenant"; "security level"; "classification" for the
class, which data classification alone decides.

**Data classification** — how sensitive the data is that an app's sessions and tokens can reach.
Stated for an app at onboarding; it decides the app's risk class.
_Avoid_: "classification" alone where the risk class could be meant; the sensitivity of the app's
static files, which is not what it measures.

**Criticality** — how much harm follows when an app cannot be used. Stated for an app at onboarding
and recorded; it is about the app's use, not its data, and it does not decide the app's risk class.
_Avoid_: "priority", "severity", and "critical" for an app whose data is sensitive but whose outage
is not.

**Cell key** — a cell's own KMS key, under which its key ring's parameters are encrypted. The cell
module declares it behind an input that is off by default, with AWS's default key policy, so the
task role's own grant is the one statement that lets a caller use it. A cell's client secrets stay
under `aws/ssm`. See ADR-0049.
_Avoid_: "the KMS key", "the CMK".

**Single-grant path** — a way from one cell to another's resource that only the calling role's own
grant closes, because nothing on the resource's side refuses the caller. Plan policy holds each one,
and each is recorded with its reason in ADR-0049.
_Avoid_: "single layer", "weak path".

**Operator** — the person, or the pipeline acting for one, who applies a cell's roots, pushes its
images and runs its scripts and runbooks. An operator stands above the cells: one who can operate
two cells can reach both, whatever separates the cells from each other.
_Avoid_: "deployer" and "launcher" for the same thing, and "team member", which is the AWS
experience's word for a login.

**Compromise drill** — a deployed run that acts as a compromised gateway process in one cell against
another: under the first cell's gateway role and from its network position, it tries what that
gateway can do at home against the other cell's resources. It passes when every attempt is refused
and the same attempt succeeds at home. It makes no claim about the operator or anything else two
cells share.
_Avoid_: "penetration test", which is P2-10's and has a wider subject; "isolation test" for the
plan-policy check, which runs without credentials.

**Instance** — one running copy of the gateway with its own live snapshot: in a cell, one ECS task
of the service; in the hermetic tier, one harness host. `/readyz` names the instance that answered,
and a wait for a revision covers every instance a cell runs (change request
p2-5-readiness-reports-registry-revision).
_Avoid_: "instance" for an EC2 instance or for a copy of a Terraform module; "process", which is not
the unit when two hosts share one test process.

**Platform project** — the AWS project the platform is built in: the one whose account
`tools/preflight.sh` checks against the git-ignored pin. A profile name does not identify it; the
account does. Not "the account", "the real project", "the right project" or "the project made for
this work".

**Sample project** — the project the new AWS experience created beside the platform project.
Nothing of the platform belongs in it. Not "the wrong account", "the other project" or "the
default project".

**Sample image** — the public stand-in image a cell's service runs until its first gateway deployment, so that the service, its target and the tunnel can be proven before a gateway image exists. It runs in the platform project and has nothing to do with the sample project. _Avoid_: placeholder image, hello-world, and "the sample" alone.

**Sitting** — a human's hands-on session in the platform project: the applies, imports and AWS
reads that no agent session runs, usually walked through by a wizard. _Avoid_: bare "session", which
the glossary keeps for agent sessions and the gateway's session records.

**Sitting record** — what a sitting posts for one row of its ticket: one comment on that ticket,
redacted, giving the row's outcome and naming the commit deployed, the task ids involved, the
browser where one applies, and each evidence file by its SHA-256; the files stay in the sitting's
local bundle and are never uploaded. A gate tag message cites a row by its record's URL, and a row
with no test id has no other proof to cite. _Avoid_: "the evidence" for the comment, which names
the files it points at, and bare "the record", which the wiz skill says for the sitting's
unredacted local log.

**Sitting browser** — the headless browser a wizard drives for a sitting's browser steps in place
of the human's signed-in tab: the process and its browser together, holding one or more profiles.
What it yields is observation lines; it never yields a screenshot, a cookie, a session's name or a
password. _Avoid_: "driver" (a deployed row's driver, which drives the row's attempts on the cell,
and the browser automation's own process), "headless browser" unqualified, "the agent's tab", and
"browser binding", the wiz skill's phrase for the human's tab, which this instrument replaces.

**Profile** — one browser identity of a sitting browser: its own cookie jar and one page, named by
the agent that drives it. Several live at once when a step needs more than one session. _Avoid_:
"tab", "window" and "the D0 tab", which name what a human keeps open and not the unit that holds a
session.

**Observation line** — one line of a sitting browser's output: what the page showed, as a token,
with a UTC time, the profile and named fields. A line carries at most one free text, always last:
the marker's text, the session state an app's page shows on an `other` line, or the AWS CLI's
message when an AWS call fails. _Avoid_: "read-back", which the glossary keeps for AWS's own API
report, and "screenshot".

**Observation box** — an acceptance box whose evidence is what a later run's record shows: a count
its retro reports, such as #109's per-run refusal count, or a lane's comments, report or logs in
that run, such as #1386's Status note. A ticket whose open boxes are all observation boxes is an
observation ticket. Its ticket's routing, dependencies and how it is ticked:
`docs/agents/tracker-policy.md` → "This repository's additions", ticket-shape rule 2. _Avoid_:
"sitting box" for a criterion that needs later run evidence rather than a hands-on sitting.

**Unattended run** — one invocation of a script with its documented arguments only, from a shell
that meets the script's stated preconditions, that ends with exit 0 and the script's own pass line,
with nothing done by hand before or during it. _Avoid_: calling a run unattended because a
read-back by hand showed the result right.

**Platform tag** — `Platform = spa-platform`, matched exactly, the same value in every cell. Every taggable resource a cell's roots create carries it, and so does the imported certificate; teardown's proof looks for it. Bootstrap's resources carry `spa-platform-bootstrap` instead, so they never match it. _Avoid_: a key-only or prefix match, and "the tag" where `Cell` or `ManagedBy` could be meant.

**Teardown** — removing a cell from the platform project: its three roots, its imported certificate and what its deployments left behind. It ends with proof that nothing carrying the platform tag remains in the platform project, so where more than one cell stands the proof follows the last one's removal. The bootstrap root's resources survive it and are removed by hand. _Avoid_: "emptying the account", "the account is empty", and "proved gone" for one cell while another stands.

**App** — one SPA. An app exists only as a registry entry, a release prefix in S3 and an OAuth
client. It has no runtime resource of its own. Not "tenant": tenancy here is the cell, and an app is
a logical boundary inside one.

**appId** — an app's identifier: 3 to 40 lowercase letters, digits or hyphens, unique in the
registry. It names the app's scheme pair, its S3 prefix and its log field.

**Host** — the exact authority the browser sends, lowercase, with the port when one is used. A
request's authority must equal a registry `host` exactly or it gets 404 before routing runs. Not
"domain" and not "hostname" where the port matters.

**Logical boundary** — what an app gets: its host, OAuth client, scheme names, encryption purposes,
session records, S3 prefix, API list and content security policy. Deliberately weaker than
isolation: the process, memory, task role, key ring and registry are shared. **It bounds the
gateway's sessions, not the provider's.** One browser holds one session at the identity provider
across every app, so a second app's login can complete with no password prompt, and signing out of
one app ends the provider's session for all of them. The gateway's own logout stays per app: the
other app's session still answers and still refreshes (ADR-0017, evidence C-2.6, C-2.14, C-2.15).

**Shell** — the app at a host that composes fragments. It owns the document, the baseline content security policy, the session and the composition. An app with no fragments is just an app. Distinct from the app's `index.html`, which every app has, which the contracts also call "the shell", and which `shell_unavailable`, the request line's `shell` and the shell gate are named for; where both could be meant, write "the shell app" for this and "the app's `index.html`" for the document. _Avoid_: "host app", "container".

**Fragment** — one owner's unit, mounted into exactly one shell, with its own OAuth client, release, APIs and content security policy additions. It exists only inside its shell's registry entry and has no host or session of its own. It is not an app. _Avoid_: "micro-frontend", "remote", "module". The `#` part of a URL is a "URL fragment".

**fragmentId** — a fragment's identifier, 3 to 40 lowercase letters, digits or hyphens, unique within its shell. It names the fragment's scheme, S3 prefix, path namespace and log field.

**Team** — a named set of apps in one cell whose releases one principal may publish. A team's
publishing right is to write new release keys under its own apps and to read them; it never
reaches the registry, a secret, another team's apps or the cell. Activating a release is a
registry change and not a team's. Not a workstream, which builds the platform, and not a tenant:
a team has no runtime resource and the gateway does not know it exists.

## The modes of using the repository

**Development** — a contributor's work on a workstation with no AWS. Its loop is the tests, plus the hermetic cell run by hand, which is never evidence. _Avoid_: "local development": Local (L) is a test tier.

**Proof cell** — this project's own cell and the fixtures deployed into it. It exists to prove the gateway, and an adopter takes nothing from it. A directory named `poc` holds only the proof cell's own.

**Adoption** — the gateway deployed into another team's estate. An adopter takes the unit of adoption as it stands and may copy the references.

**Unit of adoption** — the artefacts an adopter takes as they stand, built from one ref: the gateway image, its contracts and `spactl`. See ADR-0039.

**Build version** — the deterministic string stamped at compile time into the unit of adoption (`Gateway` and `spactl`) that identifies the build: `<VERSION>+<12-hex-sha>` when both a release version and a commit are supplied (`<VERSION>` alone with no commit), `0.0.0-dev+<12-hex-sha>` when built from a commit with no release version, or `unset` when built with neither; either form carrying a commit is suffixed `.dirty` when tracked files differ. Reported on `/readyz`, on startup logs, on OpenTelemetry `service.version` and by `spactl --version` and `spactl wait`; never written on per-request log lines. See ADR-0047.
_Avoid_: bare "version", where `schemaVersion` or an S3 object version could be meant; bare "revision", which is the registry's monotonic integer or an ECS task-definition revision.

**Reference** — a part an adopter may copy and change, with no promise that it stays as it is: the cell module, the operator scripts, the runbooks and the browser client. A reference names no part of the proof cell. _Avoid_: "configuration reference" for a contract, which is a promise.

**Support statement** — what the gateway promises an adopter it supports, and what it states it does not: browsers, identity providers, apps per cell, upstream shapes, runtime and hosting. A line it does not list carries no promise. Service objectives are separate.

**Not supported** — named in the support statement as outside the gateway's promise: untested and unpromised, whether or not it happens to work. Different from a rejection, which the gateway answers on purpose under a rule id (see **Rejection**).

## The registry

**Registry** — one JSON document at `registry/registry.json`, holding every app's routing, OAuth and
policy configuration. Accepted or rejected whole. See ADR-0002.

**Snapshot** — a validated registry document that is live in the gateway, with its secrets resolved.
The gateway pins one snapshot per request. "The registry" is the document; "the snapshot" is what a
request sees.

**Revision** — the registry's monotonic version (`revision`). Must exceed the live one. A rollback is
the old content published under a new revision, never a decrement.

**Fingerprint** — a per-entry hash of an app's canonical JSON. When it changes, that app's cached
options are evicted.

**Swap** — replacing the live snapshot with a new one, whole. The order is fixed: swap, then evict
cached options.

**Last known good** — the live snapshot that keeps serving when a new document fails validation or
its secrets cannot be read. At a cold start there is none, so affected apps are left out and
reported and the rest go live.

**App definition** — a registry entry without `clientId`, `clientSecretRef` and `release`. Whatever
registers the client reads it; `spactl app add` completes it from the infrastructure outputs. So each
app is described once. It states the app's data classification.

**Platform configuration** — settings from the task environment (`Policy:*`, `Issuers:*`,
`Registry:*`) that bound what any registry entry may say. A registry writer cannot widen them; an
operator does, by widening the bounds. Where it lists the data classifications a cell accepts, an
entry that states none of them is refused.

**Release** — an S3 prefix, `apps/{appId}/releases/{release}/`, or a fragment's `apps/{appId}/fragments/{fragmentId}/releases/{release}/`, in which each key is written once. A
release can gain a key, but outside teardown it never changes or loses one. The registry names the
live release, so activation and rollback are registry changes. Within an app's or a fragment's namespace, an `assets/` URL identifies the same bytes in every release. See ADR-0009.
_Avoid_: "immutable prefix". The prefix can grow; only its keys are fixed.

**Release key** — the key of one object under a release. It is the unit the platform bucket keeps
write-once, and the unit P-04 tests.
_Avoid_: "release" on its own when one object is meant.

**Retained releases** — the bounded list of immediately preceding releases an app's entry or a
fragment names beside its live release so that immutable `assets/` keys a loaded document or a
lagging instance still requests continue to resolve after a release switch. Never contains the live
release, and never serves an app's `index.html`, a fragment's entry module or any file outside
`assets/`.
_Avoid_: "previous releases" (every published release stays in the bucket), "fallback releases",
"release history" (S3's version history of the registry object).

**Platform bucket** — a cell's one private bucket, holding the registry and every release. It is not the state bucket, which holds Terraform state and no platform data.
_Avoid_: "the bucket" where the state bucket could be meant; "assets bucket".

**Fragment activation** — making a fragment release the live one, by one registry change; it applies to requests that follow it, not to documents already loaded. _Avoid_: "swap".

**Onboarding** — the steps that make a new app, or a new fragment of a live shell, servable in a running cell: its client at the identity provider, its secret in the store, its `clients` entry in the infrastructure outputs, its first release and its registry entry. It ends when every instance reports the registry revision that adds it. It needs no restart and stays inside the platform configuration; an app that needs more first needs widening the bounds. Activating a new release of an existing fragment is fragment activation, not onboarding.
_Avoid_: "provisioning"; "registration", which is the client's step at the provider.

**Removal** — the inverse of onboarding. The registry entry, or the fragment, goes first, and the client, the secret and the `clients` entry go only once every instance reports the revision without it. It needs no restart and never narrows the bounds.
_Avoid_: "offboarding", "deprovisioning".

**Widening the bounds** — changing a cell's platform configuration so that a registry entry may name a new upstream or issuer, or a shell may hold more fragments. It is an operator's change, applied as a new task definition by a deployment, never a registry write. A new host suffix is a cell change, not a widening (ADR-0010).
_Avoid_: "reconfigure", which also covers `Registry:*`.

**Narrowing the bounds** — the inverse of widening the bounds, done only on purpose. It is never a step of removal.

**Entry module** — a fragment's one ES module at the root of its release, at a name constant across releases, which the shell loads by its URL. _Avoid_: "remote entry", "bundle".

## The request path

**Request gate** — the stage that accepts same-origin browser requests only on `/api` and `/bff`,
judged by `Sec-Fetch-Site` and `Origin`, and refuses a cookie name that imitates a platform cookie.
The one exception is `GET /bff/chain`, the sign-in chain step, which accepts any `Sec-Fetch-Site`
and is protected by its continuation. See ADR-0007 and ADR-0040.

**Shell gate** — the stage that requires a session before any asset is served: an unauthenticated
navigation is challenged, an unauthenticated fetch gets 401. See ADR-0008. Distinct from the request
gate; don't use "gate" alone for either.

**Scheme pair** — an app's two derived scheme names, `oidc:{appId}` and `cookie:{appId}`. The
framework keys protector purposes on the scheme name, so the pair is what makes apps
cryptographically separate.

**Scheme provider** — `RegistrySchemeProvider`, the replacement `IAuthenticationSchemeProvider` that
resolves the app from the request host and returns only that app's scheme pair. See ADR-0001.

**Options invalidator** — the component that evicts cached named options after a swap, for entries
whose fingerprint changed or disappeared.

**Sentinel scheme** — the fixed scheme registered so the token-management library's options hook can
be built outside a request. Every call still passes both `ChallengeScheme` and `SignInScheme`. See
ADR-0005.

**IdP profile** — `IIdpProfile`, the seam holding provider differences (notably Cognito's
non-standard logout). Chosen per issuer in platform configuration, never per app. See ADR-0011.

**Upstream** — an origin behind the gateway that an app's `/api/{name}/*` calls reach, or a
fragment's `/fragments/{fragmentId}/api/{name}/*` calls, named in the registry and bounded by
`Policy:AllowedUpstreams`. One upstream may be named by a shell and by its fragments. Not
"backend" and not "service".

**API name** — the `{name}` segment in `/api/{name}/*` or `/fragments/{fragmentId}/api/{name}/*`,
1 to 32 lowercase letters, digits or hyphens, unique within its app or within one of its fragments,
each a separate namespace, so one name may appear in several.

**Resource binding** — passing `resource` so the provider sets the access token's `aud` to the API's
identifier. One audience per token set: in Phase 1 that is one per app, and a fragment's token set
binds its own, which may be its shell's.

**Client credential style** — how the gateway, as the confidential client, authenticates to the
provider's backchannel endpoints: a form-body secret, a Basic header, or a client assertion. One per
IdP profile, governing every backchannel call. See ADR-0017 and change request P2-6.
_Avoid_: "auth method", "token endpoint auth".

**Client assertion** — the signed JWT the gateway presents in place of a client secret under
`private_key_jwt`, signed with the cell's key for that issuer.
_Avoid_: "client JWT", "key assertion".

**Pushed authorization** — the login's authorize parameters sent to the provider over the backchannel
before the browser is redirected, so the browser carries a reference and not the parameters.
_Avoid_: "PAR" alone in prose.

**Login-state cookies** — the correlation and nonce cookies a login sets,
`__Host-spa-corr.*` and `__Host-spa-nonce.*`, lasting minutes. A callback or a later login can delete them sooner. See ADR-0007.
_Avoid_: "OIDC cookies", "auth cookies".

**Stage** — one entry point in the middleware table of `contracts/pipeline.md`, in the position that
table gives it. The number is the position and nothing more: it is normative only in that table, and
it moved at G1b when ADR-0018 put telemetry first. How a stage is named outside that table:
`CODING_STANDARDS.md` → "A stage is named, not numbered".

**Rejection** — a response a stage ends the request with **under a rule id**: a 400, 403, 404 or
405, a 401 or a 503 that `contracts/request-gate.md` has an id for, or the shell gate's challenge
of a navigation whose cookie resolves to no session. Ended once by `Rejection`; where another writer
ends the response, the rule is noted. The rule id is what makes it one, not the status: a 404 for an
asset that is simply absent carries no id and is an answer, not a rejection. Every rejection reaches
the request line under its rule id and is counted under that id in `security.rejections`. What
Kestrel refuses before any stage runs, the 431 for oversized headers, is the server's answer and not
a rejection. The code's log messages say "refused"; the contracts and the metric say "rejection".
_Avoid_: refusal in contracts, tests and metric names; error.

**Audit event** — a record, on the gateway's log stream, that the gateway changed or refused to
change security-relevant state: a login, a refresh, a logout or a registry swap, with its outcome.
Not a request line, which records traffic, and not a rejection, which a request line carries.

**Answer** — a response the application ends a request with under no rule id: an absent asset's
404, the proxy's 401 `session_ended`, the 503 `idp_unavailable`, 502 and 504, and the 401 for a
request that presented no cookie. The 503 `session_store_unavailable` is not one: it ends under
`auth.store`. _Avoid_: "rejection" for any of these; "error" where a problem body is meant.

**Problem body** — the `application/problem+json` body the browser contract gives an error: a
status and a stable `code` from `contracts/http-contract.md` → Errors, and nothing that describes
the request. _Avoid_: error body.

**Rule id** — the identifier of the rule a rejection fired under, from the table in
`contracts/request-gate.md` → Rule ids, held once as `Platform.Abstractions.RuleIds` (ADR-0015). It
is the `rule` field of the request line and the tag of `security.rejections`; the `code` in a
problem body is deliberately less specific. _Avoid_: "diagnostic id", which is an analyzer rule's
identifier.

**Problem code** — the stable `code` of a problem body, from the Errors table of
`contracts/http-contract.md`, held once as `Platform.Abstractions.Problems`. It is less specific
than a rule id. Several rule ids end in one code (`host.unknown` and `path.reserved` both end in
`not_found`), and an answer that is not a rejection carries a code with no rule id.
_Avoid_: "error code".

**OAuth error value** — the `error` parameter of an identity provider's token-endpoint response
(RFC 6749). It is provider-controlled text, and it reaches a log line only as a fixed category
(N-16). It is never a problem code, even where the two are spelled the same (`invalid_request`).

**Request line** — the one JSON log line `UsePlatformTelemetry` writes per request, after the rest of
the pipeline has returned, with exactly the fields the "Log fields" row of `contracts/telemetry.md`
names. It carries no value forwarded headers settle, which is what lets the first stage write it.

## Sessions

**Session record** — the serialized ticket and saved tokens held server-side behind `ITicketStore`,
bound to app and client. The browser cookie carries a session id and nothing else. See ADR-0004.

**Token set** — the tokens one client holds for one session: access token, refresh token, expiry and, for the shell's, the ID token. A shell's session holds one per client, its own and each fragment's.

**Session key** — the identifier in the cookie's session-id claim. Every sign-in creates a new one,
because the session cookie is not read on the callback path.

**Phishing-resistant sign-in** — a sign-in whose identity provider asserts that the user
authenticated with a method a look-alike site cannot relay, such as a passkey. The gateway reads the
assertion through that issuer's evidence rule. An app entry can require it, and then no session is
established without it. What counts is the issuer's definition, synced passkeys included. The term
promises nothing about a hardware-bound authenticator, multi-factor or user verification. It is
checked once, at sign-in.
_Avoid_: "passkey sign-in" (the issuer may admit other methods), "authentication strength" (Entra's
product name, and it implies levels), "step-up" (mid-session, out of scope).

**Evidence rule** — for one issuer, the ID token claim and the values of it that prove a
phishing-resistant sign-in. A token whose claim holds none of those values proves nothing, whatever
the sign-in asked for.
_Avoid_: "acr rule", "strength mapping", "passkey claim".

**session_ref** — the first 12 hex characters of a SHA-256 of the session key, used in logs. It
correlates a session's requests without being usable as a credential. Log this, never the session
key.

**Session gate** — the in-process, per-token-set serialisation of refreshes: one holder reads,
decides, refreshes and writes, and the callers queued behind it take its outcome. Every change or
end the gateway itself makes to a live session runs under it, one holder at a time and never
cancelled; the cookie handler's own read and removals, and the options invalidator's purge of an
app's sessions on a registry swap, do not. In process only; two tasks share no gate. Not a stage
like the request gate and the shell gate, and not a gate of the ladder. See ADR-0017, ADR-0024 and
ADR-0043.
_Avoid_: "lock", and "lease" for this.

**AppSessions** — the one module through which the gateway opens, reads, changes and ends a
session, above `ISessionStore`: each answers to the app-and-client ownership check, and each change
or end runs under the session gate. The cookie handler's per-request read and its own removals
reach it through the ticket store outside the session gate; the options invalidator's purge of an
app's sessions on a registry swap does not reach it. See ADR-0043.
_Avoid_: session manager, session service, session owner.

**Refresh lease** — the cross-task claim on one token set's refresh, held by one task for a bounded
time and given back when its refresh is written. The **holder** is the task that took it; a
**loser** is a task that could not, and re-reads the record instead. See ADR-0024.
_Avoid_: "lease" alone where the session gate could be meant, and "distributed lock".

**StoreDeadline** — the time one session-store operation may take, 5 s, its re-read and its one
retry included. An outcome still unknown when it runs out is not relied on, although the write may
have happened: a login issues no cookie, and a removal is not confirmed. The refresh lease's budget
is reckoned in it. See #332 D4 and change request P2-3, "The budget, once".
_Avoid_: "timeout" for it, which names the SDK's or the HTTP client's own.

**Back-channel logout** — the provider telling the gateway, server to server and with no browser
present, that a user's sign-in at an app has ended, so the gateway ends that user's sessions for the
app. Distinct from **logout**, the browser's `POST /bff/logout`, and from the provider's own
RP-initiated logout. See ADR-0028.
_Avoid_: "remote sign-out", which is the framework's front-channel `/signout-oidc`, switched off.

**Session index** — the lookup of one app's sessions by the provider's subject, kept by whatever
keeps the session records. See ADR-0028.
_Avoid_: "user index", "sessions by user".

## Work, gates and evidence

**Workstream** — one of the six parallel streams of work (1 AWS and IaC, 2 Hosting and registry,
3 OAuth and sessions, 4 API and security, 5 Fixtures, 6 Verification and operations), each with its
own paths in `OWNERSHIP.md`. Not "team", and not "lane".

**Integrator** — the owner of the shared skeleton: contracts, abstractions, test doubles, the
composition root, `docs/adr/`, `docs/plan/`, CI and package versions. A role that agent sessions
play, not a person.

**Agent session** — one agent conversation working in the repository, and the unit in which review
independence is counted. A sub-agent belongs to the session that dispatched it. One workstream, or
the integrator, may be many agent sessions. _Avoid_: bare "session" wherever the gateway's sessions
(session record, session key) could be meant.

**Claude Code process** — one launch of Claude Code, from a terminal or an editor, with every agent
session it hosts: the foreground conversation, its subagents and the agents a workflow starts. It
reads the checkout's settings when it starts, so a change to them reaches only a process launched
afterwards. _Avoid_: "fresh session" or "new session" for this; a new agent session can run in an
old process.

**Change request** — a ticket asking the human to decide a change on an integrator path: a
contract, a package, a project, an ADR or a steering document. It is how a session asks for a
change its own ticket does not authorise. Anyone may file one. The human decides it in a
decision comment, the integrator makes the edit, and a task that needs it waits on it until it
closes. Requests filed before ADR-0032 are files under `contracts/changes/`, closed to new files
and edited only under an authority, cited by their id, and are change requests all the same. Its
lifecycle and decision form: `docs/agents/tracker-policy.md` → "Change requests". _Avoid_: "CR" in
prose, "proposal", "change-request file" for a new one.

**Ticket** — one unit of work with its acceptance criteria, held as an issue on this repository and
cited as `#NNN`. The tickets of one feature are sub-issues of its spec.

**Spec** — the statement of a feature's problem, solution and acceptance that its tickets are cut
from, held the same way and closed when the feature lands. Not "the plan": `docs/plan/` is the
frozen export, and a spec is one feature's working statement.

**Plan row** — one row of the plan's task tables, `docs/plan/03-workstreams-and-tasks.md` or the
Phase 2 package table (I-4, 2.1, P2-1), and the unit the roadmap counts. Not a ticket: one row may be
built by several. A ladder stage cut after the export has no plan row, so its `**Plan rows.**` line
names the tickets that build it instead, and the roadmap counts each of them where it would count a
row (#990). _Avoid_: bare "task" where a ticket could be meant.

**Carrier** — the one ticket whose `Plan row` line names a row that several tickets build. How its
merge and the part tickets' merges name the row is #332 D7's rule. _Avoid_: "the row's ticket",
when the row has parts.

**Part ticket** — a ticket that builds part of a plan row it does not carry, and declares that in its
`Plan row` line as `none (part of <row>...)`. _Avoid_: "sibling", "sub-ticket" (a sub-issue is
GitHub's relation to a spec, not to a row).

**Claim** — the mark that a task is taken: an issue's assignee, or, for a plan row no issue carries, its `task/<id>-<slug>` branch. How each is set and released: `docs/agents/tracker-policy.md` and `docs/agents/landing-work.md`.
_Avoid_: "lock" or "reservation"; "branch" for an issue's claim.

**Answer comment** — the comment headed `## Answer` that closes out a ticket's work: where each part went, what was declined, and any `Outstanding:` line for what a part-landed ticket still owes. When it is written and what it holds: `docs/agents/tracker-policy.md`.
_Avoid_: bare "Answer" for this, which is the gateway's response (see **Answer**); "resolution comment".

**Closing reference** — a reference in a pull request's description that GitHub reads as closing a ticket of this repository when the pull request merges into the default branch: a closing keyword before `#n`, or another form GitHub was observed to close on. Which form a description uses: `docs/agents/landing-work.md` → "Land it"; which forms the landing refuses, and why: the closing-reference reader's docstring (`tools/closing_references.py`) and `.claude/workflows/fixtures/closing-references.json`.
_Avoid_: "Closes line" (one form of it); "linked issue" (GitHub's manual link, which no description carries); a `Ticket: #n` line is not one.

**Standing answer** — a launch-time instruction that a night's lanes and grills take each
recommendation as decided instead of stopping for the human. Given per run, and recorded in that
run's `Overnight <date>` issue. Not "approval".

**Workflow script** — a script the Workflow tool runs, under `.claude/workflows/` (the overnight run
is one), which launches scripted sessions and tells each what to do. It is tracked integrator code,
and not a CI workflow under `.github/workflows/`. See ADR-0026. _Avoid_: bare "workflow" where CI's
could be meant.

**Reuse key** — the value a workflow script compares between launches to decide whether a phase's
saved result still stands: equal keys reuse the result, a changed key runs the phase again. A phase
here is the Workflow tool's unit of work, not a plan Phase such as Phase 1. What a key must cover:
`CODING_STANDARDS.md` → "A reuse key covers every input the reused phase reads". _Avoid_: "cache
key" and "resume key" for this.

**Project skill** — a skill under `.claude/skills/` that a foreground session runs in this
repository (`wiz`, which walks a sitting, is one). It is tracked integrator code. Not a user-level
skill under `~/.agents/skills` (such as `grilling` or `implement`), which is the human's own,
shared across projects and outside this repository. See ADR-0027.
_Avoid_: bare "skill" where the user-level kind could be meant; "wizard" for `wiz`.

**Lane** — one owner's tickets in one overnight run, each worked in a worktree and on a branch of
its own (#136); the lane implements them one at a time, while its last ticket's review and
integrate run behind it. The integrator has a lane and no workstream. _Avoid_: "lane" for a
workstream.

**Integration conflict** — a ticket whose first merge into its overnight run's branch,
`overnight/<date>`, stops on at least one file git could not merge on its own: for example, both
sides changed the same or neighbouring lines, or one side changed a file the other deleted. It is
*resolved* when the ticket still integrates that night, after its own branch takes in the run's
branch, and *unresolved* when it is reported and not merged. Not two tickets that merely changed
one file and merged cleanly. _Avoid_: "merge failure" for a red check after a clean merge.

**Foreground session** — an agent session the human starts and watches, at the workstation, for
work only the human can steer or approve as it happens. _Avoid_: "interactive session", and
"foreground" for where a file lives.

**Scripted session** — an agent session a workflow script launches: a lane's implementer, a
reviewer, a griller, the report writer. See ADR-0021.
_Avoid_: "background agent", "subagent", for this.

**Courier** — a scripted session that runs exactly one tools command and returns the record that command printed, unchanged.

**Tools reader** — a command under `tools/` that reads GitHub or git itself and prints a record for a workflow script.

**Verified read** — a workflow script's read of text it cannot read itself, held to an index the script read separately.

**Pre-accepted answer** — an answer written under a standing answer: the recommendation, taken on
the night. Provisional until confirmed: a lane's code may rest on it until the human lands. Not
"accepted". See ADR-0021.

**Confirmed answer** — an answer the human wrote, or a pre-accepted answer the human confirmed on
the run's `Overnight <date>` issue. What a session may apply one to: `docs/agents/landing-work.md` →
"A commit that changes a steering document", and `docs/agents/tracker-policy.md` for a ticket's
body. See ADR-0021.

**Decision comment** — the human's comment on a change request that decides it: accept, accept with
changes or decline, and whether the decision gets an ADR. It is the confirmed answer that the edit
landing the change request cites. A draft an agent posts is not one until the human accepts it as
drafted. _Avoid_: "approval", "Status" for this, "decision" alone where an ADR's decision could be
meant, and "decision" for a draft.

**Decision given in a session** — Adam's answer to an open question that no grill numbered, given in
a foreground session and posted by that session on the issue the question belongs to. On a change
request it is the decision comment; on any other issue it is the comment headed
`## Decided in a session: <what>`. Its form, and what it authorises and does not:
`docs/agents/tracker-policy.md` → "A decision Adam gives in a session". _Avoid_: "decision comment"
for one on a ticket, "verbal decision", and "in-session decision" where the gateway's session could
be read.

**Draft decision** — a scripted session's recommendation on a change request, posted as a comment
headed `## Draft decision`. It decides nothing. Its form and how the human adopts it:
`docs/agents/tracker-policy.md` → "Change requests" → "Deciding". _Avoid_: "proposed decision" as
the comment's name, "decision" for a draft.

**Decision layer** — a place in the repository's reading order for statements about a decision.
Which statements belong where, including the plan's role as background: `docs/adr/README.md` →
"Where a decision lives".

**Status-line pointer** — one sentence on an accepted ADR's Status line that names where a fact the
ADR states is now held, when a later change made that fact stale without changing any decision. It
amends nothing and restates no rule; the body stays as accepted. How an ADR is amended instead:
`docs/adr/README.md` → "Where a decision lives". _Avoid_: "body note", "postscript", "amendment"
for one.

**Write file** — one file holding one tracker write ahead of its posting: a frontmatter block
naming the target issue and the action, then the body that is posted verbatim. A sub-agent of an
audit or a cleanup drafts them and the session that posts reads only their index and the ones
marked for the human. Its keys and how it is posted: `docs/agents/tracker-policy.md` -> "Drafting
tracker writes". Not a line of the pending-writes file, which queues a write GitHub refused.
_Avoid_: bare "draft" for this, "batch file".

**Steering document** — a document a session steers by, so a change to it lands only on a cited
authority. Which documents are in the set, and what counts as authority:
`docs/agents/landing-work.md` → "A commit that changes a steering document".

**Home** — the one document that states a given rule. Which document is home to which kind of rule: `AGENTS.md` → "Where to look".
_Avoid_: "source of truth" or "canonical doc" for this.

**Pointer** — a line that names a rule's home and topic without restating the rule. A line that restates it is a paraphrase, even when the wording matches.
_Avoid_: "summary" or "see also" for a line that restates a rule.

**Main checkout** — the clone's own working tree: git's main worktree, whose git directory is the
common directory. Concurrent sessions share it. What a session may do there:
`docs/agents/landing-work.md` → "Take a task".

**Main-checkout guard** — the Claude Code hook that refuses, in the main checkout, the git
commands that move its branch or change its files or index, and names the worktree route. It
binds agent sessions, never a person's terminal, and is a tripwire for a session that mistook the
checkout for its own, not a sandbox. _Avoid_: check, which is held by the pre-push hook, CI or
`tools/land.sh`; and "the hook", which also names the pre-push hook.

**Review** — a two-axis `/code-review` (Standards and Spec) of one pull request head. Not a GitHub
approval, which one account cannot give its own pull request. Who may review:
`docs/agents/review.md` → "Landing or holding". _Avoid_: approval, sign-off.

**Review record** — the line a review leaves on its pull request, naming the exact head it read and
its verdict: `Reviewed <40-hex head> against <40-hex base>: merge`, or `: hold`, on a line of its
own in a comment or a review submitted as a comment. What it covers, which record decides and who
writes one: `docs/agents/review.md` → "The review record". _Avoid_: review-evidence line, review
disposition, approval.

**Open review** — the state of a pull request whose review is not finished: no review record clears
its current head, or a clearing record's findings are not yet resolved. What resolves a finding, and
what waits on an open review: `docs/agents/landing-work.md` → "Gates".

**Hand-over** — the morning's closing statement, on the `Overnight <date>` issue and the console:
what the human runs next (the landing command, the issues to close, the worktrees to remove) and
every refusal with its reason.

**Landed** — the state of a plan row or a ticket whose work a merge into `main` names as complete: a
plan row by the merge subject's form in `docs/agents/landing-work.md`, a ticket by the pull request
that closes it. It is **part-landed** when a merge into `main` advances it without completing it
(`docs/agents/landing-work.md` says how a merge marks that), or when a split of the row merged.
Landed is not done (see **Done**). _Avoid_: "merged" for landed, "landed" for done, and
"half-landed" for part-landed.

**Done** — the state of a plan row or a ticket that has landed, whose own done-when holds, shown by
its tests in CI or, where it needs AWS, by a read-back on its ticket; that touched only its owner's
paths; and that no open change request waits on. Landed is not done, and merged is not done.
_Avoid_: "landed", "merged" or "closed" for done: a ticket declined or withdrawn is closed and not
done.

**Gate** — a named checkpoint with an exit test: G1a skeleton frozen, G0 mechanism confirmed, G1b
identity contracts frozen, G2 local vertical slice, G3 deployed slice, G4 negative suite green, G5
Phase 1 accepted. Phase 2 adds G6 to G8, and the fragments ladder stage adds G9, each defined in the gate register once its exit test is
decided; a gate with no exit test cannot be closed.

**Ladder stage** — one rung of `docs/roadmap.md`, S1 onward, ending at a gate. _Avoid_: bare "stage", which is a pipeline entry point.

**Exit test** — what must pass before a gate closes: for the first gates a build, a run's items or
a tag, and from G2 on the test ids the gate names, each with the tiers it must pass in, and, where
the gate says so, the acceptance criteria those ids prove. Written in the frozen gates table for G1a
to G5, and in the gate register for a gate defined after the export. _Avoid_: "acceptance" for the
exit test, since a gate's criteria are a part of it.

**Gate tag** — the annotated tag that closes a gate, its message naming the CI run that proved the
exit test. Other tags are not gates. When one is made, and what it waits on:
`docs/agents/landing-work.md` → "Gates".
_Avoid_: release tag, and "the tag" where another tag could be meant.

**Gate register** — the live list of gates defined after the frozen export, `contracts/gates.md`:
each with what it proves, its exit test, what it unblocks and the decision that recorded it. It
names ids that the export or the test id register defines, and defines none. How a gate is added or
changed: `contracts/gates.md` → "How a gate is added". _Avoid_: gates table, which is the export's.

**Check** — a mechanical guard the pre-push hook, CI or `tools/land.sh` runs when applicable:
ownership, steering, the roadmap, the build, Terraform's format and validate, the review record at
the merge. A check holds a push or a merge to the rules; a gate is the ladder's checkpoint. Never
"gate" for a check, including the one a workflow runs before it integrates a branch.

**Local check** — `tools/check.sh`: the checks a branch must pass on this machine, in one file that
the pre-push hook, a person before a push and every overnight lane run as written. Its full mode,
`--full`, adds the test suite, the smoke test and `terraform test`, which the hook leaves to CI, and
the test companion of each script with one in `tools/` or `.github/` that the change touches; it
ends on a one-line verdict. _Avoid_: gate, and "the hook" for the checks themselves.

**Version pin** — the recorded version or digest of one dependency: a package, an image, an action, a provider or a tool. `docs/dependencies.md` is the register of them. _Avoid_: bare "pin", which is what host resolution does to a request.

**Dependency tier** — what a stale dependency can harm, which sets its deadlines. **Shipped** is in the gateway image or `spactl`; **check** decides whether a change passes or is deployed; **support** is everything else but the spikes. The deadlines: ADR-0050. _Avoid_: gate tier; bare "tier", which may be a test tier or an analysis tier.

**Acceptance** — a dated permission to carry one known advisory or image finding that has no usable fix, naming its tracking issue and expiring within 30 days. _Avoid_: suppression, waiver; "acceptance" for a gate's exit test.

**Version hold** — a recorded decision to stay on an older line of a dependency, with a date by which it is reviewed. It never excuses a security deadline. _Avoid_: bare "hold", which is a review record's verdict; freeze.

**Terraform floor** — the oldest Terraform the repository supports, named in `.terraform-version`.
CI installs exactly it, every root's `required_version` asks for at least it, and the local check
runs it when the machine has it, naming the version it ran either way. How it is raised:
`docs/dependencies.md` → "The Terraform floor". _Avoid_: the pinned version, the minimum, for this.

**Test companion** — the tests that sit beside a check or a script, in a file named for it, and
prove what it does by running the real thing on throwaway inputs built to trip each rule; never a
copy of its parts. _Avoid_: harness, suite, for these.

**Harness** — one of two things, and never a script's tests. Either the gateway test harness, task
6.1's in-process host of the composed gateway that the hermetic suites drive, or a G0 feasibility
harness under `spikes/g0/`, which probes one mechanism and records its evidence ids. Say which when
the sentence does not. _Avoid_: harness, for a test companion or for the startup benchmark.

**Sign-in driver** — the gateway test harness's two sign-ins beside its followed sign-in, which runs
a test browser's login to the app's shell. A stopped sign-in is a login left short of one of four
named stops: the app's callback, the shell's first chain step, a fragment's authorization request at
the provider, or a fragment's callback; that hop is not yet sent. An expired sign-in is a followed
sign-in whose access tokens the test provider issues already expired, the deployed tier's expired
sign-in in the hermetic tier. _Avoid_: "login helper", "stepper", for these.

**Test host** — a workstream's own cut-down gateway in its test project: the real stages it owns, in
the contract's order, between stand-ins for the rest and a terminal, started on a stage host.
_Avoid_: harness, component host, fixture.

**Stage host** — the `Platform.Testing` module a test host is built on: Kestrel on a loopback port,
the telemetry stand-in when asked, the captured log and both senders, composing the pipeline the
test host hands it. _Avoid_: test server, base host, loopback host, harness.

**Telemetry stand-in** — the middleware a test host installs in place of `UsePlatformTelemetry`, giving
each request a `SettableRequestTelemetryFeature` to write its rule id on. Off unless a test asks, so
the stages' null-conditional writes stay proven. _Avoid_: "telemetry" alone, which also names the
real stage.

**Captured log** — every line a test host or the gateway test harness logged, held as records and, when
a console formatter is configured, as the rendered lines stdout would carry. _Avoid_: log double,
recording logger, logger provider.

**Canary** — a value that may never appear in a log line, held with its kind: one a suite plants and
sends, or a credential the gateway test harness minted, saw issued or saw set. _Avoid_: secret list,
token list, for the set of them.

**Never-logged search** — N-16's search of the lines a gateway test harness logged for every canary:
in the rendered form stdout would carry, and in the records' text as well only when a caller asks for
that stricter reading. Its run-wide form, the sweep, searches every harness a suite's run started,
once, after the last test. _Avoid_: leak scan, canary check.

**Terminal** — the last middleware of a test host, standing for every stage after the ones under
test and answering in a way a rejection cannot imitate. _Avoid_: endpoint, handler, sink.

**Pin** — the act `UsePlatformHostResolution` performs for a request, setting `IAppFeature` with the app
and the snapshot; in a test host its stand-in does the same by the host's own rule, and stays in
the host. _Avoid_: host stub, resolver.

**Hermetic (H)** — the test tier that runs in process on every change, against the test identity
provider, an in-memory object store, the real mock API and an echo upstream. The hermetic cell is
the in-process stand-in for a cell that this tier runs. _Avoid_: analysis
tier, which is a set of source files the analyzers hold to one profile; "local stack" and "local
cell" for the hermetic cell.

**Deployed (D)** — the test tier that runs through the tunnel at G3 and after, against the ALB, the
task, S3, Parameter Store and Cognito, with a real browser plus a raw HTTP client. _Avoid_:
analysis tier, which is a set of source files the analyzers hold to one profile.

**Local (L)** — the test tier that runs a fresh container of the built gateway image under the
task's limits, against stand-ins for the AWS services and the provider, on a workstation or a CI
runner. It proves the method and the local budget, and never the platform's pull, placement or
health checks. _Avoid_: local check, hermetic, for an L run; analysis tier, which is a set of
source files the analyzers hold to one profile.

**Not proved** — a deployed row's verdict when its attempts showed neither a pass nor a failure:
its bounds ran out, its control could not be placed, its driver stopped, or a part of it cannot yet
be driven. A not-proved row is a red test. _Avoid_: "inconclusive", "skipped" (a row skipped off
the cell never ran), and "flaky".

**Startup clock** — one named interval of a gateway cold start, from a stated zero to the first
observation of a stated event, such as the first `/readyz` 200. Some clocks are budgeted and some
are only reported. _Avoid_: timer, latency, for this.

**Startup floor** — the time an empty application on the gateway's own image chain, under the
task's limits, takes to start listening and to answer healthy, measured in the same run as the
gateway. It is the least a gateway start could cost: a reference, never a budget. It exists only for
the clocks the empty application has. _Avoid_: baseline, target, budget. "The minimum" is avoided as
a name, as for Terraform floor.

**Startup budget** — the most a gateway cold start may take to reach one startup clock, checked
against the slowest start in a run. It is set per environment: a local budget never stands in for
a deployed one. _Avoid_: floor, target, SLO.

**Startup benchmark** — the repeatable timing of cold starts of the gateway against the startup
floor, under the ECS task's CPU and memory, reported per startup clock. Its tests are its test
companion. _Avoid_: "harness", "bench harness"; "benchmark" alone where a Fargate run and a local
run need telling apart.

**Test ids** — `F-` functional, `N-` negative security, `P-` infrastructure and architecture
properties, `A-` architecture reference rules, `B-` startup benchmark, which the benchmark's verdict
proves on its tier and no test project does (ADR-0033). What a test id in a task asks of its
owner: `AGENTS.md` → "Rules for every task". The ids in the frozen export are listed there; an id
named after it continues its prefix's sequence and is listed in the test id register.

**Plan policy** — the assertions on what a Terraform root's plan may contain: P-01 (the platform plan allowlist), P-02 (the apps plan allowlist), P-03 (the task role policy) and P-07 (the identity root's allowlist). Mock-provider `terraform test` runs that read the configuration (ADR-0016), so they prove the configuration and never the account; P-04 to P-06 are the deployed checks. _Avoid_: plan check, for a credentialed plan nothing runs.

**Test id register** — the live list of test ids named after the frozen export, each with its
tier and the decision that named it, the tiers of the export's rows that carry none, and the checks
still owed an id. Kept by the integrator, who adds a row by landing a decided change request, never
by the workstream that needs it. How ids are added, numbered and retired: `contracts/test-ids.md`.
Holds no evidence ids and no rule ids. _Avoid_: post-export ids, test catalogue.

**Retired test id** — a test id whose check was dropped, distinguished from an active test id, so
that records citing it stay true. Its register row and its number: `contracts/test-ids.md` →
"Numbering". The exit tests that may not name it: `contracts/gates.md` → "How a gate is added".
_Avoid_: deleted, removed id, freed number, reused id.

**Evidence ids** — `S-` the stand-in spike run, `R-` the real-handler run, `T-` the token-and-proxy
harness (G0 items 4 and 5), `C-` the Cognito run (G0 items 2 and 3). `S-`, `R-` and `T-` are listed in `docs/plan/07-evidence.md`; the `C-` ids are the Cognito report's own, in `spikes/g0/cognito/report-cognito.md`. Separate from test ids.

**Read-back** — what AWS's own API reports about an applied root's resources, recorded on a ticket as a row's evidence. It is the account-side counterpart of a plan assertion against the mock provider, which proves configuration and not the account (ADR-0016). _Avoid_: "check", which is a pre-push or CI guard, and "verification" unqualified.

**Applied** — of a Terraform root in a project: a plan of the root against that project's state reports no changes. An apply's exit code shows that an apply ran, and a state object that something was written; neither alone means applied. _Avoid_: "applied" where only an apply ran.

**Gap register** — the live list of known gaps between what Phase 1 delivers and what an enterprise
adoption would need, `docs/gaps.md`: one numbered entry (`GAP-n`) per gap, saying what is missing,
where it was found and what closes it. Who keeps it, and when an entry is added or closed:
`docs/gaps.md`'s opening paragraph. The plan's own table of enterprise gaps,
`docs/plan/06-phase-2-and-risks.md` → "Enterprise gaps", is the frozen export's statement of such
gaps at export time and does not change; the register is where they are kept current. _Avoid_: bare "register" where the test id register or the gate register could be meant;
"enterprise gaps table" for the register, which is the plan's.

**Stand-in run** — the first feasibility run, using a stand-in for `OpenIdConnectHandler` because the
sandbox could not reach NuGet. 34 of 34 checks passed.

**Real-handler run** — the run against `OpenIdConnectHandler` compiled from unmodified `release/10.0`
source, then repeated on the shipped package with the overrides on. 32 of 32 expectations held.

**Reserve design** — the gateway-owned locking over the library's refresh call, proven in the harness
and adopted for task 3.8 after the Cognito inside-window successor failure (C-2.17).
The late-replay control C-2.18 is a separate observation. See ADR-0005 and ADR-0017.

## Static analysis

**Diagnostic id** — the identifier of one analyzer rule, such as CA2007, IDE0160 or MA0009: what a
finding is reported under, and what a severity line or a suppression names. _Avoid_: "rule id",
which is the request gate's rejection id.

**Analysis tier** — a set of source files the analyzers hold to one severity profile. There are
two, the strict tier and the relaxed tier, and a file's folder decides which it is in. _Avoid_:
"test tier", which means Hermetic, Deployed or Local; "shipping tier", since a shipped tool sits in
the relaxed one.

**Strict tier** — the gateway and the platform libraries it is built from: every file the solution
builds outside the relaxed tier, held to every rule at error. See ADR-0035.

**Relaxed tier** — tests, fixtures, the support library tests build on and the operator and bench
tools: the strict tier's rules less a short list of relaxations, each a permanent reason that holds
for such code by its nature. It relaxes no security rule. _Avoid_: exception, suppression (one site,
with a justification), pending (a rule not yet at error).

**Pending rule** — an enabled diagnostic held below error until every project is clean for it,
naming the ticket that will promote it. Temporary, unlike a declined rule or a relaxation.

**Declined rule** — a diagnostic turned off for the whole solution, each with its reason in an ADR.
_Avoid_: pending, relaxation, for this.

**Banned API** — a symbol the build refuses in a named set of strict-tier projects, with the reason
shown where it is called. It forbids a call, not a value: it cannot prove that no token is logged,
which N-16 proves.
