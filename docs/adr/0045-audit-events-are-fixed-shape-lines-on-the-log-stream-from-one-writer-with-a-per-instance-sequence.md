# ADR-0045: Audit events are fixed-shape lines on the log stream, from one writer with a per-instance sequence, and their fields are a shape supporters may depend on

- **Status:** Accepted. The contract text, the glossary entry and the two types land with this ADR;
  the writer, the calls that raise each event and the security-tooling stand-in are the P2-7 spec's
  tickets (#1236).
- **Date:** 2026-11-20
- **Deciders:** Adam, on change request #1275: the decision of 2026-11-20
  (https://github.com/adammedford/spa-platform/issues/1275#issuecomment-7045714410), approving the
  draft (https://github.com/adammedford/spa-platform/issues/1275#issuecomment-6970078261) with its
  replacements, on the answers of 2026-11-16 that #1226 records
  (https://github.com/adammedford/spa-platform/issues/1226#issuecomment-6927937441).
- **Plan ref:** No decision row. Plan row P2-7 (`docs/plan/06-phase-2-and-risks.md`), "telemetry
  export and audit events to the security tooling"; `docs/roadmap.md` MR-6.

## Context

Plan row P2-7 sends audit events to the security tooling, and nothing defined one.
`contracts/telemetry.md` promised one event line for each login, refresh, logout and registry swap
and named no field of any of them, and roadmap gap MR-6 said the same of the whole schema: nothing
made a line's shape something a supporter may depend on. The lines the code wrote were message
templates with named properties, uneven between projects, and no line recorded a login, so nothing
downstream could select them or rely on their shape.

A log subscription filter matches a field against a value and cannot match a field's existence
(#1225), so a reader that selects the events needs a constant to match. A security tool that
selects on a field is hard to move once it does, so the shape, once written, is a promise.

## Decision

1. **An audit event is an event line on the gateway's log stream**, one JSON line of one fixed
   shape: the fields in `contracts/telemetry.md`'s "Audit event fields" row, every one from `event`
   to `seq` written on every line, null where the contract's table gives none, and `msg` the
   constant `audit`. It records a login, a refresh, a logout, a back-channel logout, a registry swap
   or the sessions a swap purges, with its outcome. A rejection stays on its request line under its
   rule id, and what the gateway does not do (a publish, a deployment, a secret rotation) is not an
   audit event.
2. **One writer.** `IAuditEvents` in `Platform.Abstractions` is what the project that raises an
   event calls, and `Platform.Telemetry` implements it, owning the shape, the sequence and the
   `auth.logins` and `auth.refreshes` counters, so the count equals the lines. The writer reads the
   instance's id through `IGatewayInstance` in `Platform.Abstractions`, which `Platform.Hosting`
   implements, since A-03 keeps `Platform.Telemetry` from referencing it.
3. **A per-instance sequence makes a loss visible.** `seq` starts at 1 when an instance starts and
   rises by one per audit event, and `instance` is the id `/readyz` reports. The line is written
   whatever log level is configured, and writing it never fails or delays a request.
4. **The delivery boundary.** Delivery is at least once on the path from the gateway's log stream to
   the P2-7 security-tooling stand-in, within that path's retry limits, so an event can repeat. A
   consumer identifies a duplicate by `(instance, seq)` and looks for a gap after allowing for late
   arrivals: a missing number becomes visible when a later event from that instance arrives. The
   sequence alone cannot reveal events lost at the end of an instance's stream, and the contract
   promises no more.
5. **The subject is the only thing about a user.** `sub`, the provider's subject identifier, is on a
   successful login, a logout, and a back-channel logout whose token was valid, and never an email
   address, a name or another claim. The provider's own error text is never written; `reason` is a
   bounded value the contract lists.
6. **A logout is one event about the session**, for its attempt to remove the session, with outcome
   `session_removed` or `removal_not_confirmed` and no reason. The provider's answer to each token
   set's revocation stays on that set's logout revocation line, so a provider's refusal does not
   change the session removal's outcome.
7. **Neither row's fields are renamed or removed.** A field is added by a decided change request;
   the "Log fields" and "Audit event fields" rows are a shape a supporter may depend on as written.

## Alternatives rejected

- **A separate audit store.** Offered in the session of 2026-11-16 and declined: a store adds a
  dependency whose failure could block a login, and the log stream already reaches the security
  tooling's path.
- **Each project formats its own event lines.** What the code did before. Two writers produce two
  shapes, and no one holds the sequence or keeps the counters equal to the lines.
- **The revocation outcome as the logout event's outcome.** The draft carried today's revocation
  outcomes on the `logout` event. A logout with a shell's and a fragment's token set has one outcome
  per set, so the decision keeps one event about the session and leaves each set's outcome on its
  revocation line.
- **The instance's id passed on every call, or `GatewayInstance` moved into `Platform.Abstractions`.**
  The first makes every caller find what the writer cannot reach; the second changes an owner and a
  namespace, which waits for a gate. An added interface lands between gates.
- **A stronger delivery promise.** Exactly-once delivery, or a sequence that proves completeness,
  would need a store or an acknowledgement on the request path, which decision 3 forbids.

## Consequences

- A security tool selects the events by `msg` equal to `audit`, and rejections by the request line's
  `rule`.
- `auth.logins` and `auth.refreshes` move on paper from the `Platform.Identity` meter to the
  writer's, tagged `app_id` and `outcome`: the third exception to "the instrument belongs to the
  project that raises the event". Neither was implemented when this landed.
- Two checks are owed ids in `contracts/test-ids.md`: each row of the contract's table once per
  state change with exactly its fields, at and above the Information level, across mixed revocation
  outcomes and both session-removal outcomes; and one instance's `seq` without a gap across a suite
  run. Delivery and duplicate handling are proved under the P2-7 stand-in's ticket.
- The writer, Identity's and Registry's calls, and `GatewayInstance` implementing `IGatewayInstance`
  are workstream tickets the P2-7 spec writes.

## Evidence

- #1226's answers 1 to 21, the definition and its alternatives:
  https://github.com/adammedford/spa-platform/issues/1226#issuecomment-6927937441
- #1275's grilling record, the instance id, the level's spelling and the formatter's own fields:
  https://github.com/adammedford/spa-platform/issues/1275#issuecomment-6970068878
- The decision and its replacements:
  https://github.com/adammedford/spa-platform/issues/1275#issuecomment-7045714410
- The log filter's matching rule: #1225.
