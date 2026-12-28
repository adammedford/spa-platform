# Contracts

These files freeze at G1a, and their identity parts at G1b. After that, a change is a change request
(`docs/agents/tracker-policy.md` → "Change requests"), never an edit.

**What may land between gates.** Prose, and a new type that changes no existing stage, owner or entry
point's signature, land on a decided change request, because nothing already built against the
frozen contract has to change to keep compiling. Anything else waits for the next gate: a changed
stage, owner or signature, a narrowed schema, a new rule id, a renamed field. The merge that moves a
frozen file says why, and cites the decision, because the first question anyone asks of a frozen
file is why it moved. `changes/i-7-pipeline-stub-blocks-later-stages.md` is the prose case and
`changes/6.4-request-telemetry-feature.md` the added-type case.

Written from `docs/plan/02-contracts.md`, which is a frozen export and is never edited in place. A
decision made or revised after the 11 October 2026 export belongs in `docs/adr/`.

## What is here

| Contract | File | Freezes at | Consumed by |
| --- | --- | --- | --- |
| Registry document | [`registry.schema.json`](registry.schema.json), [`registry.example.json`](registry.example.json) | G1a, except the `oauth` section at G1b | Workstreams 2, 3, 4 and `spactl` |
| App definition | [`app-definition.schema.json`](app-definition.schema.json), [`app-definition.example.json`](app-definition.example.json) | With the registry document | Workstreams 1, 2 and 5 |
| Platform configuration | [`platform-config.schema.json`](platform-config.schema.json), [`platform-config.example.json`](platform-config.example.json) | G1a | Workstream 1 for the task environment, then everyone |
| Pipeline and entry points | [`pipeline.md`](pipeline.md), `src/Gateway/Program.cs` | G1a; stage order changed at G1b | Everyone |
| Browser contract | [`http-contract.md`](http-contract.md) | G1a | Workstreams 3, 4, 5, 6 |
| Request gate | [`request-gate.md`](request-gate.md) | G1a, with the browser contract | Workstream 4, and workstream 6's negative suite |
| Upstream contract | [`upstream-contract.md`](upstream-contract.md) | G1a | Workstream 4 and the mock API |
| Identity provider contract | [`identity-provider-contract.md`](identity-provider-contract.md) | On landing, after G6's tag | Whoever runs the identity provider an app's issuer names, and whoever registers an app's or a fragment's OAuth client at it |
| S3 layout | [`s3-layout.md`](s3-layout.md) | G1a | Workstreams 1 and 2 |
| Infrastructure outputs | [`infra-outputs.schema.json`](infra-outputs.schema.json), [`infra-outputs.example.json`](infra-outputs.example.json) | G1a | `spactl`, workstream 1, the scripts, workstream 6 |
| Resource tags | [`resource-tags.md`](resource-tags.md) | G1a | Workstream 1, `teardown.sh`, workstream 6 |
| Telemetry | [`telemetry.md`](telemetry.md) | G1a | Everyone |
| Runtime contract | [`runtime-contract.md`](runtime-contract.md) | On landing, after G6's tag | Whoever runs the gateway image: the team that writes its role, its network and what sits in front of it; and `spactl` |
| Support statement | [`support-statement.md`](support-statement.md) | On landing, after G6's tag | An adopter deciding whether the gateway fits its estate, and whoever answers an adopter's question about what it supports |
| Records and interfaces | `src/Platform.Abstractions` (task I-3) | G1a, except the identity interfaces at G1b | Workstreams 2, 3, 4, 6 |
| Test id register | [`test-ids.md`](test-ids.md) | Never; a row is added by a decided change request (#322) | Everyone, `.claude/workflows/gate-evidence.js`, workstream 6 |
| Gate register | [`gates.md`](gates.md) | Never; a gate's row is added by a decided change request (#364) | `.claude/workflows/gate-evidence.js`, and the session that tags a gate |
| Test doubles, and the stage host | `src/Platform.Testing` (task I-3; #145) | A double with the interface it stands in for; the stage host, the captured log and the raw sender when #145 lands | Everyone |

The integrator writes every file in this table. Workstreams 1 and 6 propose the infrastructure
outputs and telemetry contracts, and workstream 1 proposed the resource tags and the runtime
contract; they do not edit them.
Workstream 3 proposes the identity provider contract.

`resource-tags.md` is the one file here that did not come from `docs/plan/02-contracts.md`. The plan
names "the platform tag" three times without defining it, and three parties have to agree on the
string for teardown's emptiness check to mean anything. Change request
`changes/1.6a-platform-tag-convention.md` raised it; ADR-0013 decides it.

`docs/plan/02-contracts.md` gives the request gate its own section under the browser contract's
freeze. Here it is its own file, because workstream 4 owns the gate and `http-contract.md` is what
an SPA author reads. Nothing in it differs from the plan. The app definition likewise has its own
schema file; the plan describes it inside the registry document section, as an entry without
`clientId`, `clientSecretRef` and `release`.

## The unit of adoption and the project's own

Every file here is one of two kinds. The unit's are the contracts an adopter takes as they stand,
read at the same ref as the gateway image and `spactl` are built from. The project's own describe
how this repository is built, checked and tagged, and an adopter takes none of them. The list below
names each file once, and `tools/mode_split.py` reads it for the value of every path under
`contracts/`, so a file added here gets its line in the same change.

Each `*.example.json` carries the proof cell's values and is read for its shape. It shows a valid
document of its schema, and none of its values is a promise.

<!-- BEGIN contracts list -->
The unit's:

- `platform-config.schema.json`, with `platform-config.example.json`
- `registry.schema.json`, with `registry.example.json`
- `registry-corpus/`
- `app-definition.schema.json`, with `app-definition.example.json`
- `infra-outputs.schema.json`, with `infra-outputs.example.json`
- `http-contract.md`
- `upstream-contract.md`
- `identity-provider-contract.md`
- `s3-layout.md`
- `telemetry.md`
- `runtime-contract.md`
- `support-statement.md`

The project's own:

- `README.md`
- `pipeline.md`
- `request-gate.md`
- `resource-tags.md`
- `gates.md`
- `test-ids.md`
- `changes/`
<!-- END contracts list -->

**The unit's contracts are written for their readers, not for this project's work.** Every file
the list names as the unit's, apart from the examples, names its reader by role (the gateway,
`spactl`, an SPA author, an API owner, whoever writes the bucket policy, whoever reads the
gateway's telemetry) and names no workstream, no script, no task id and no `infra/`, `fixtures/` or
`docs/plan/` path, anywhere in its text. It may cite ADR ids, test ids, gate names, change
requests, `src/Platform.Abstractions` and the project's own contracts: an adopter reads the unit at
the same ref, with the whole clone present. A markdown contract's header keeps "Freezes at:", which
is parsed, names its readers under "Read by:", and cites under "Source:" its ADRs and no plan path;
the "Consumed by" column of "What is here" stays, as the project's index. Moving a rule's home out
of a unit contract changes no rule, so it is prose and lands between gates as "What may land
between gates" says; its change request lists each sentence moved and where it went.

## What G1b froze

Task I-6 prepares these identity parts for the `contracts-v1` freeze using the G0 report and
[ADR-0017](../docs/adr/0017-g0-findings-fold-into-the-identity-contracts.md). The annotated tag on
`main`, citing its green CI run, closes G1b; until that tag is reachable from `origin/main`,
workstream 3 stays blocked. After the tag, these parts need a change request to alter:

| Part G1b froze | Where |
| --- | --- |
| The `oauth` section of a registry entry | `registry.schema.json#/$defs/oauth`, `app-definition.schema.json#/properties/oauth` |
| `IIdpProfile` names, which `Issuers:{name}:Profile` selects | `platform-config.schema.json`, the `Profile` enum |
| The `/bff` endpoints and the session record behind `__Host-spa-session` | `http-contract.md` |
| Scheme names, the session record, `IAccessTokenSource`, `AccessTokenResult`, `ISessionStore`, `IIdpProfile`, `ClientCredentialStyle` | `src/Platform.Abstractions` (task I-3) |

The schema annotations record `"status": "frozen-at-g1b"` for these parts and
`"frozen-at-g1a"` for the rest; root `exceptions` arrays are removed. These annotations constrain
no instance. In code, I-6 removes every `[Freeze("G1b")]` marker: marked means draft until its
gate is tagged, unmarked means frozen. `FreezeAttribute` stays available for later gates. The
contract and abstraction tests read the artifacts and assert that no draft part remains.

What G1b changed, rather than only froze: `IIdpProfile` gained `ClientCredentialStyle`, because
Cognito's revocation endpoint takes only a Basic header while its other endpoints take either
(ADR-0017, evidence C-2.19 and C-2.21). **The pipeline's stage order moved**: telemetry is now the
outermost stage, ahead of forwarded headers, so every rejection the application answers reaches a
request line and `security.rejections` under its rule id (ADR-0018, change request 6.4, and
tasks 4.7a and 6.3b). The
`oauth` section, the `Profile` enum and the session record keep their shapes. The browser
contract clarifies nullable display claims, session expiry and unconditional local logout removal.

## Using the schemas

Draft 2020-12. Every schema has an `$id` under `https://spa-platform.internal/contracts/`, and they
`$ref` each other by that URI: `app-definition`, `platform-config` and `infra-outputs` all reach
into `registry.schema.json`'s `$defs`, so a rule such as the `appId` pattern exists once. A consumer
must therefore **load every schema into one registry before evaluating any of them**. That applies
to `tests/Contracts.Tests` and to `spactl` (task 2.6). The URIs do not resolve over the network and
are not meant to.

Three readings are the integrator's, because the plan states a shape and not a rule:

- **Unknown properties are rejected** (`additionalProperties: false`) in every object the platform
  owns. A frozen document with a typo must fail, not be silently ignored. `platform-config` is the
  exception at its root, because the task environment also carries `Logging`, `ASPNETCORE_*` and
  `OTEL_*`; every section the platform owns inside it is closed.
- **`schemaVersion` is `enum: [1, 2]`.** A document whose entries carry any fragment declares `2`; a
  document with none may declare `1` or `2`. A later shape gets a later number.
- **An entry requires `appId`, `host`, `release`, `oauth` and `session`.** `apis` and `csp` may be
  absent, which reads as an app with no upstream and an app that adds nothing to the baseline
  content security policy. `session` is required because the plan fixes no default lifetime, and
  `AppDefinition.SessionLifetime` is not nullable.

## Rules that JSON Schema cannot express

Each of these is in the one validation library of task 2.1, which the gateway and `spactl` share so
they cannot disagree. The schema files repeat each note in the `description` of the property it
belongs to, with one exception: the integer the platform cannot hold or apply was added after G1a
froze the schemas, so it is recorded here only, apart from the `timeoutSeconds` maximum, which the
schema has carried since G2. The fingerprint and the wildcard source are not rules a document is
held to, and no schema mentions them.

| Rule | Why not expressible | Checked by |
| --- | --- | --- |
| `revision` must be greater than the live one | Compares two documents | Task 2.1, against the live snapshot |
| `appId` unique in the registry | Cross-entry uniqueness of one property. `uniqueItems` compares whole entries only. | Task 2.1 |
| `host` unique in the registry | The same | Task 2.1 |
| `oauth.clientId` unique across apps and fragments | The same, across every shell's and every fragment's `oauth`. A fragment that repeats a shell's id is reported at `fragments[i]/oauth/clientId`, whichever entry comes first. | Task 2.1 |
| `apis[].name` unique within the app, and within each fragment | The same, one level down. A shell's names and each fragment's are separate namespaces. | Task 2.1 |
| `fragmentId` unique within its entry | The same, one level down. Reported as `duplicate-fragment-id`. | Task 2.1 (#992) |
| A fragment's `oauth.issuer` equals its shell's | Compares two values in one entry: one issuer per host. Reported as `fragment-issuer-mismatch`. | Task 2.1 (#992) |
| At most `Policy:FragmentsPerShell` fragments per entry | The limit comes from platform configuration. The registry schema has no `maxItems`. If the setting is absent, the provisional default is 5, pending G9’s sitting. The validator reports `fragments-per-shell-exceeded`. | Task 2.1 (#992) |
| `host` ends with an allowed suffix | Policy-bounded: the suffixes are in `Policy:AllowedHostSuffixes`, which the schema cannot see | Task 2.1 |
| `apis[].upstream` matches upstream policy | Policy-bounded, as above, for `Policy:AllowedUpstreams`, on a shell's and on every fragment's `apis`. The schema still rejects a path, query, fragment or credentials in it. | Task 2.1 |
| `oauth.issuer` names an issuer in platform configuration | Policy-bounded, as above, for `Issuers:{name}` | Task 2.1 |
| `clientSecretRef` resolves to a readable parameter | Needs I/O. A snapshot that cannot read one is rejected and the live snapshot stays; at a cold start the affected apps are left out and reported, and the rest go live. | Tasks 2.2 and 2.5 |
| More than one upstream origin on one token set | A warning, and a schema has no notion of one. Counted once over the shell's `apis` and once over each fragment's, so one upstream shared by a shell and a fragment does not warn. Task 2.1 keeps errors and warnings apart. | Task 2.1 |
| The `release` prefix exists in S3 | Needs I/O, and only `spactl` does it; the gateway does not | Task 2.6 |
| A port above 65535 | The pattern bounds the port's shape, not its value | Task 2.1 |
| `host` does not contain `xn--` | A pattern could say it, but the limit is the proxy library's, not the document format's: YARP 2.3.0 refuses its whole configuration for a route whose host contains those characters anywhere, which freezes every app's API routes, or leaves an instance that starts on the document with none. An entry with no `apis` is refused too. Reported as `punycode-host`. | Task 2.1 (#1980) |
| A schema-valid integer the platform cannot hold or apply | Draft 2020-12 reads `30`, `30.0` and `3e1` all as integers. `revision` has no schema maximum; G2 bounds `apis[].timeoutSeconds` to 2147483. The limits are the runtime's, not the document format's: a `revision` beyond Int64, and a `timeoutSeconds` the proxy cannot apply exactly. Reported as `integer-out-of-range`. | Task 2.1 |
| The per-entry fingerprint, and eviction when it changes | Not validation at all: a hash of the entry's canonical JSON | Task 2.1 |
| A content security policy source that embeds a wildcard, such as `https://*.example` | The plan rejects the source `*`, which the schema rejects, and says nothing about wildcards inside a host | Task 2.1, if the platform wants it. A change request would be the way to add it. |

Two more things the schemas deliberately do not decide:

- **An empty `apps` array is a valid document.** Deployment refuses to start a gateway against an
  empty registry (task 1.7); that is a deployment rule, not a document rule.
- **G2 bounds `timeoutSeconds` to 2,147,483 seconds.** ADR-0019 supersedes the earlier
  decision to keep the numeric limit only in the validator. The schema now carries the measured
  YARP 2.3.0 ceiling (ADR-0015). Refusing values no build could apply as written stays within
  `schemaVersion: 1`; later changes to valid document meaning require a new version. A proxy or
  runtime upgrade that changes this ceiling must update the contract schema, validator and the
  test proving the proxy applies the contracted value through the applicable freeze/gate process.

  **Task 2.1b.** The shared schema rejects values above the ceiling, including through the
  app-definition schema's reference, and the validator reports them under the existing
  `integer-out-of-range` issue id with the ceiling read from the schema's `maximum`. The proxy's
  ceiling test reads the same `maximum` and asserts that the proxy applies it as written
  (ADR-0015 decision 3). Change request `changes/2.1-registry-schemas-and-jsonschema-net.md`
  retains the original measurement.
