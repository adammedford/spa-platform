# Telemetry

- **Freezes at:** G1a
- **Read by:** the gateway, and whoever reads its log stream, traces and metrics
- **Source:** ADR-0007 → Logging rules this forces; ADR-0047, the build version

One JSON log line per request; one audit event, an event line of one fixed shape (below), for each
login, refresh, logout, back-channel logout and registry swap, and for the sessions a swap purges;
and a logout's revocation line for each token set it finds (below). Traces carry W3C context to
upstreams and on the calls the gateway makes itself, such as those to the identity provider. A
client's `baggage` and `Correlation-Context` headers are not copied onto the gateway's own calls; on
an API call they reach the app's own upstream as they were sent. Every response the gateway writes
carries its request's trace id (`contracts/http-contract.md` → "Response headers"), and each metric
carries the tags its row under "Metrics" (below) names.

| Kind | Names |
| --- | --- |
| Log fields | `ts`, `level`, `msg`, `trace_id`, `span_id`, `cell`, `app_id`, `fragment_id`, `registry_rev`, `route`, `rule`, `session_ref`, `read_refused`, `status`, `duration_ms` |
| `route` values | `asset`, `api`, `bff`, `callback`, `health` |
| Audit event fields | `ts`, `level`, `msg`, `trace_id`, `span_id`, `cell`, `event`, `outcome`, `reason`, `app_id`, `registry_rev`, `session_ref`, `sub`, `instance`, `seq` |
| Logout revocation line | One per token set a logout finds in the record, the shell's and each fragment's, carrying `app_id`, `session_ref`, `fragment_id` (on a fragment's set only) and `outcome`, one of: `revoked`; `http_{status}`, the provider's refusal; `unreachable`; `deadline_exceeded`, `ProviderDeadline` ran out; `no_refresh_token`; `no_revocation_endpoint`; `no_scheme`, the set's fragment has no live scheme; `client_changed`, the set was recorded to a client the entry no longer names; `gate_timeout`, the set's session gate was not entered within `LogoutGateBudget`. Every outcome but `revoked` is a set left to expire at the provider. |
| Orphaned successor line | One per refresh whose write finds the session gone, written by the task that made the refresh, carrying `app_id`, `session_ref`, `fragment_id` (on a fragment's set only) and `outcome`, one of the logout revocation line's: `revoked`, `http_{status}`, `unreachable`, `deadline_exceeded`, `no_revocation_endpoint`, `no_scheme` or `client_changed`. Every outcome but `revoked` is a successor left to expire at the provider. |
| Orphaned fragment grant line | One per fragment callback, a chain hop or a fragment login, whose merge finds the session gone when the token response carried a refresh token issued to the session's `sub`, as the hop's continuation records it, written by the task handling the callback, carrying `app_id`, `session_ref`, `fragment_id` and `outcome`, one of the logout revocation line's: `revoked`, `http_{status}`, `unreachable`, `deadline_exceeded` or `no_revocation_endpoint`. Every outcome but `revoked` is a grant left to expire at the provider. |
| Instance start line | One when an instance starts, at `information`, carrying `instance`, the id `/readyz` reports, and `version`, the instance's build version ("The build version", below). Written whichever way the instance's id was found: from the container platform, generated, or after a failed lookup. |
| Registry start line | One when an instance starts, at `information`, carrying `version` and `schema_versions`, the registry `schemaVersion` values that instance applies, as a JSON array of integers in ascending order. |
| Metrics | `gateway.requests`, `auth.logins`, `auth.refreshes`, `security.rejections`, `registry.revision`, `registry.age_seconds`, `registry.rejected`, `proxy.upstream.duration`, `storage.read_refusals`; each one's meter, kind, unit, tags and when it is recorded are under Metrics, below |
| Never logged | `Authorization`, `Cookie`, `Set-Cookie`, query strings, tokens, authorization codes, state, client secrets, session keys |

`rule` carries the rule ids in `contracts/request-gate.md`, and `security.rejections` is counted by
the same id.

`session_ref` is the first 12 hex characters of a SHA-256 of the session key. It correlates a
session's requests without being usable as a credential. Log this, never the session key. Compute it
with `SessionRef.Of` in `src/Platform.Abstractions`, which fixes the two things the sentence above
leaves open: the key's UTF-8 bytes, and lowercase hex. Two writers must produce one reference.

`read_refused` says which kind of key the store refused to read for the request: `asset` for any key
but the app's shell, `shell` for its `index.html`, never a key or a path. A refused asset read
answers a handled 404 like a confirmed-missing key (`contracts/http-contract.md`), so this field is
what lets an operator see a permission fault. The asset route leaves it on
`IRequestTelemetryFeature.ReadRefused`, as the next section describes for `rule` and `session_ref`,
and every other request leaves it null. Unlike `rule` and `session_ref`, which every line carries
whether or not they are null, `UsePlatformTelemetry` writes `read_refused` only on the line of a
request whose read was refused, and leaves it off every other line (change request
`contracts/changes/issue-381-object-read-refusal.md`, items 5 and 6; #429).

`fragment_id` names the fragment a request was resolved against: `IFragmentFeature.Fragment.FragmentId`
of the `IFragmentFeature` that host resolution pins for a request under a known fragment's
`/fragments/{fragmentId}/` (`contracts/pipeline.md`, stage 4). `UsePlatformTelemetry` reads that
feature after the rest of the pipeline has returned and, as with `read_refused`, writes
`fragment_id` only on the line of a request that resolved a fragment and leaves it off every other
line. A shell's request, a request on a host with no fragments and a request whose `fragmentId`
names no fragment of the app carry none, so no value an unchecked path segment supplied reaches a
line or a tag. A metric whose row under "Metrics" names `fragment_id` carries it as a tag on the
same terms.

## How `rule` and `session_ref` reach the request line

`UsePlatformTelemetry` is the first stage, and it writes the request line after the rest of the
pipeline has returned, so it can read what a later stage left on the request; but neither of these
values is its own to compute: the stage that rejected the request knows the rule, and only
`Platform.Identity` holds the session key.

`IRequestTelemetryFeature` in `src/Platform.Abstractions` is where they are left. The telemetry
stage sets the feature on the request before calling the rest of the pipeline and reads it back
afterwards; every later stage writes it, null-conditionally, because a stage's own test project
runs without the telemetry stage. The rule id is written only by the stage that ends the request
with a rejection, so at most one stage writes it and nothing enforces write-once.

Two cases are deliberately not rejections and leave `rule` null: the 401 answered when no access
token can be had for a live session, for which `contracts/request-gate.md` has no id, and an upstream
API's own 4xx. Every 401 that *does* have an id in that table carries it — a cookie resolving to no
session for this app is `auth.session`, not a null.

Every rejection the application answers reaches the line and `security.rejections` under its rule
id, including the method allowlist's 405. `MethodAllowlist` runs in `UsePlatformForwardedHeaders`,
inside the telemetry stage that ADR-0018 made first, and writes `gate.method` to the feature. What
the server refuses before any stage runs — Kestrel's 431 for oversized headers,
`contracts/http-contract.md` → Errors — is not a rejection in this contract's sense and carries no
rule id; `contracts/request-gate.md` says the same.

The request line carries no value forwarded headers settle: no scheme, no client address, no host.
That is what lets the telemetry stage run before `UsePlatformForwardedHeaders` without logging a
value the trusted-network rule has not yet been applied to, and it is held by the "Log fields" row
above: a line is those fields and nothing else, with `read_refused` and `fragment_id` only on a line
that has a value for each. The span's own tags are the framework instrumentation's, set when hosting
starts the activity before any stage runs, so the order of these two stages does not change them.

## The instruments

Every platform `Meter` and `ActivitySource` is named `Platform.<Project>` — `Platform.Registry` for
`registry.*`, `Platform.Proxy` for `proxy.upstream.duration` — and a `Meter` is created through
`IMeterFactory` rather than with `new Meter(...)`. `Platform.Telemetry` subscribes metrics to
`Platform.*` and to the framework's own ASP.NET Core and `HttpClient` instrumentation, and traces to
the same plus the proxy's own `Yarp.ReverseProxy`, and to nothing else, so a platform instrument
named outside that shape is one nobody sees.

`security.rejections` is the first of three exceptions to "the instrument belongs to the project that
raises the event": `UsePlatformTelemetry` counts it, from the same feature field it logs as `rule`,
on its own `Platform.Telemetry` meter. One owner then guarantees that the count equals the request
lines carrying a rule. It is tagged `rule` and `app_id`, and `app_id` is null for a request rejected
before the app was resolved; it is tagged `fragment_id` as well only for a request that resolved a
fragment.

`storage.read_refusals` is the second exception, for the same reason: `UsePlatformTelemetry` counts
it, on the `Platform.Telemetry` meter, from `IRequestTelemetryFeature.ReadRefused`, the field behind
`read_refused`, though the asset route in `Platform.Hosting` is what raises the event. It counts the
requests marked with a refusal, of both classes, tagged `app_id` and `key_class` (`asset` or
`shell`), and it is added before the line's `IsEnabled(Information)` check, as `security.rejections`
is. What one owner guarantees is one emission decision per request, not that two exported streams
agree in production. The evidence is tiered to what Phase 1 exports: hermetically, the count and the
line's field agree over an in-memory metric exporter with Information logging on; deployed,
`read_refused` appears on the log stream, since Phase 1 exports no metrics.

## Metrics

Every instrument on a `Platform.*` meter is a row of this table, and no `Platform.*` meter carries
one that is not. A metric carries the tags its row names and no other; a tag the row gives "for a
request that resolved a fragment" is left off every other measurement, as `fragment_id` is left off
a line. The framework's ASP.NET Core and `HttpClient` metrics, which `Platform.Telemetry` also
subscribes ("The instruments"), are named and tagged by their libraries, and this table does not
describe them.

| Name | Meter | Kind | Unit | Tags | Recorded when |
| --- | --- | --- | --- | --- | --- |
| `gateway.requests` | `Platform.Telemetry` | `Counter<long>` | `{request}` | `app_id`, `route`, `status`; `fragment_id` for a request that resolved a fragment | Once per request `UsePlatformTelemetry` handles, whether or not its request line is written. `app_id` is null for a request answered before its app was resolved. |
| `security.rejections` | `Platform.Telemetry` | `Counter<long>` | `{request}` | `rule`, `app_id`; `fragment_id` for a request that resolved a fragment | Once per request `UsePlatformTelemetry` handles whose feature field logged as `rule` is set, whether or not its request line is written. `app_id` is null for a request rejected before its app was resolved. |
| `storage.read_refusals` | `Platform.Telemetry` | `Counter<long>` | `{request}` | `app_id`, `key_class` (`asset` or `shell`) | Once per request `UsePlatformTelemetry` handles whose feature field logged as `read_refused` is set, whether or not its request line is written. |
| `auth.logins` | `Platform.Telemetry` | `Counter<long>` | `{login}` | `app_id`, `outcome` | Once per `login` audit event. |
| `auth.refreshes` | `Platform.Telemetry` | `Counter<long>` | `{refresh}` | `app_id`, `outcome` | Once per `refresh` audit event. |
| `proxy.upstream.duration` | `Platform.Proxy` | `Histogram<double>` | `ms` | `app_id`, `api`, the API's name in the entry, `status`, the status the gateway answered; `fragment_id` for a request that resolved a fragment | Once per API request the gateway forwarded to its upstream, measured from forwarding to the final status, an upstream failure's `502` or `504` included. A request answered before it was forwarded, such as a `401` for want of a token, a `404` for an API the entry does not list or a `503`, records none. |
| `registry.revision` | `Platform.Registry` | `ObservableGauge<long>` | `{revision}` | none | Observed on collection: the live registry revision, `0` before a snapshot is live. |
| `registry.age_seconds` | `Platform.Registry` | `ObservableGauge<double>` | `s` | none | Observed on collection: the seconds since the instance last confirmed that the document in the store is the one it serves in full. Nothing is observed before the first full adoption. A refused document leaves it climbing, however often the store answers that the document has not changed since. |
| `registry.rejected` | `Platform.Registry` | `Counter<long>` | `{candidate}` | `reason`: `invalid` or `secrets_unreadable`, as the `registry_swap` audit event's `rejected` names them | Once per poll or start-up read that refuses a document. A document refused as `invalid` is not read again until it changes, so it counts once; one refused as `secrets_unreadable` is read again at every poll and counts each time, though its audit event is written once. A cold start that puts a document live without the apps whose secrets cannot be read refuses nothing and counts none, as its audit event is `applied`. A read that fails, of the store or of a secret, counts none. |

No metric carries `app_id` but those whose row names it: a registry metric describes the instance
that observed it, not an app. The resource it is exported with carries `cell` where one is
configured; this contract does not yet tie the resource to the `instance` that `/readyz` reports.

## Audit events

An audit event records that the gateway changed, or refused to change, security-relevant state: a
login, a refresh, a logout, a back-channel logout, a registry swap or the sessions a swap purges,
with its outcome. It is one line of the fields in the "Audit event fields" row, on the same log
stream as the request line. It is not a request line, which records traffic, and a rejection is
not one: a rejection stays on its request line under its rule id.

| `event` | `outcome` | `reason` | `sub` |
| --- | --- | --- | --- |
| `login` | `succeeded` | none | the subject |
| `login` | `failed` | `provider_error`, the provider returned an error to the callback; `state_invalid`, the login state or correlation cookie was missing or did not match; `exchange_failed`, the code exchange was refused or the provider was unreachable; `token_invalid`, the ID token failed validation; `store_failed`, the session could not be written | none: no subject is known |
| `refresh` | `refreshed`; `refused`, the provider refused the refresh token and the session has ended; `failed`, no token was had and the session is kept | none | none |
| `logout` | `session_removed`, the session store confirmed the record's removal; `removal_not_confirmed`, the store did not confirm it by its deadline | none | the subject |
| `backchannel_logout` | `sessions_removed`; `none_found`; `token_invalid` | none | the subject, except on `token_invalid` |
| `registry_swap` | `applied` | none | none |
| `registry_swap` | `rejected` | `invalid`, the document failed validation; `secrets_unreadable`, a client secret it names could not be read | none |
| `sessions_purged` | `purged`; `failed`, the session store did not remove them | `removed`, the swap removed the app; `client_replaced`, the swap named a new client for it, whether or not it named a new issuer too; `issuer_replaced`, the swap named a new issuer for it under the same client id | none |

Every audit event carries every field from `event` to `seq`, null where the table gives none, as
the request line carries `rule` and `session_ref`. `ts`, `level`, `msg`, `trace_id`, `span_id` and
`cell` are written as on every line: `trace_id` and `span_id` only when the line is written inside
a trace, which a registry event or a purge is not, and `cell` only where a cell is configured.
Beside the row, as on every line, the formatter writes its own `category`, whose value this
contract does not fix. `msg` is the constant `audit`, as the request line's is `request`, so a
reader that can match a field only against a value can select the lines. `level` is `information`
on every audit event: `outcome` says how it went. `app_id` and `session_ref` are null on a
`registry_swap`, `app_id` is set and `session_ref` null on a `sessions_purged`, and `session_ref` is
null wherever no session exists. `registry_rev` is the live revision when the line is written: for
`applied` and `sessions_purged` the revision now live, for `rejected` the one that stays, null when
none is live, as at a cold start. `sub` is the provider's subject identifier and the only thing an
audit event says about a user: never an email address, a name or another claim. The provider's own
error text is never written; `reason` is the whole of what a line says about a failure.

A logout writes one `logout` audit event for its attempt to remove the session, carrying the
session's `app_id`, `session_ref` and `sub`, whatever the number of token sets the record holds. A
request that never reaches a removal attempt writes none. What the provider answered to each token
set's revocation is that set's logout revocation line (above), with its `fragment_id` where the set
is a fragment's, and not the audit event's: a provider's refusal does not change the session
removal's outcome.

A `rejected` line is written when a document version, named by its ETag, is first refused, and
again when the reason it is refused for changes; a poll that refuses the same version for the same
reason writes none. A cold start that leaves out the apps whose secrets cannot be read and puts
the rest live is `applied`; the apps left out are reported on their own line, which is not an
audit event.

`instance` names the gateway instance that wrote the line, the id `/readyz` reports
(`contracts/pipeline.md` → Health endpoints). An audit event raised before the instance's id is
known is held and written once it is, and holding it delays no caller. `seq` starts at 1 when the
instance starts and rises by one with each audit event it writes.

An audit event is written whatever log level is configured: no configuration value turns it off.
Writing one never decides a request: a line that cannot be written or delivered fails no request
and delays none. Delivery from the gateway's log stream to the P2-7 security-tooling stand-in is at
least once, within that path's retry limits, so an event can arrive more than once. A consumer
identifies a duplicate by its `instance` and `seq`, and looks for gaps after allowing for late
arrivals: a missing `seq` becomes visible when a later event from that instance arrives, and a
restart is a new `instance`, not a gap. The sequence alone cannot reveal events lost at the end of
an instance's stream. This contract promises no more.

One type writes every audit event. `IAuditEvents` in `src/Platform.Abstractions` is what the
project that raises the event calls, and `Platform.Telemetry` implements it, owning the shape, the
sequence and the two counters below; no other project formats an audit event. The writer reads the
instance's id through `IGatewayInstance` in `src/Platform.Abstractions`, which `Platform.Hosting`
implements, since `Platform.Telemetry` references `Platform.Abstractions` and no other gateway
project (A-03). A refresh's other lines, about its lease and its retries, are diagnostic lines and
not audit events, and this contract says nothing of their shape.

`auth.logins` and `auth.refreshes` are the third exception to "the instrument belongs to the
project that raises the event": the writer counts each, tagged `app_id` and `outcome`, from the
call that writes the `login` or `refresh` line, on the `Platform.Telemetry` meter, so the count
equals the lines.

The request line's fields do not move: a field is added by a decided change request and none is
renamed or removed, so a supporter may depend on the "Log fields" and "Audit event fields" rows as
written.

## Why query strings are dropped

The callback carries the authorization code and state in the query string, and ADR-0007 accepts that
for Phase 1 because Cognito documents no `form_post` mode. Three things follow, and all three are
this contract's, not one project's preference:

- The framework's default request log includes the query string, so `Platform.Telemetry` replaces
  it.
- Authentication handlers can log callback error fields at Warning, and the token-management
  library can log a provider's token-endpoint error at Error. Both fields may contain credentials.
  Those vendor categories are suppressed at every level by the filter and the final formatter,
  even when configuration asks to enable them. Platform.Identity records bounded failure outcomes;
  the request line and counters remain available (N-16).
- Test N-16 runs the full suite with canary values for tokens, secrets, cookies, codes and state,
  then searches every log line. No canary may appear.

## The build version

The build version is the string the gateway's build stamped into it. It is fixed when the image is
built and never read from the environment the image runs in. It is `<version>+<commit>` when the
build was given a release version and a commit, where `<commit>` is the commit's first twelve
hexadecimal characters in lowercase; `<version>` when it was given a release version and no
commit; `0.0.0-dev+<commit>` when it was given a commit and no release version; and `unset` when
it was given neither. A commit is suffixed `.dirty` when the build's tracked files differed from
it. `spactl` carries the build version of the build it came from, and `spactl --version` prints
it.

The gateway reports its build version in four places and no other: the `version` member of
`/readyz`'s `200` body (`contracts/runtime-contract.md` → "The health paths"), the instance start
line, the registry start line, and `service.version` on the OpenTelemetry resource its traces and
metrics carry. The request line does not carry it: a line is the "Log fields" row and nothing
else, and the instance start line binds an instance's `instance` to its `version` once, when it
starts.

`schema_versions` on the registry start line names the `schemaVersion` values the instance
applies; it refuses a document at any other. During a rolling deployment, an operator reads it to
see which instances will refuse a document at a newer `schemaVersion` before that document is
written.

## What Phase 1 exports

Phase 1 exports the log stream and nothing else. OpenTelemetry tracing and metrics are wired in,
with the OTLP exporter switched on by `OTEL_EXPORTER_OTLP_ENDPOINT`. Phase 1 leaves it unset, so
there is no collector to run or pay for. Tests read spans and metrics through the in-memory
exporter.
