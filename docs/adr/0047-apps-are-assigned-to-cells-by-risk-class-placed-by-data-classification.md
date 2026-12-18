# ADR-0047: Apps are assigned to cells by risk class, placed by data classification, and the gateway refuses an app its cell does not accept

- **Status:** Accepted. Amends ADR-0019 decision 1.
- **Date:** 2026-11-24
- **Deciders:** Adam, on "Risk class" (#1242) Q1 to Q12, "Cell assignment" (#1244) Q1 to Q13, and
  "Write the P2-8 spec" (#1250) Q2, Q5 and Q10.
- **Plan ref:** P2-8 (`docs/plan/06-phase-2-and-risks.md`); D12 and ADR-0012, whose sentence "Phase 2
  assigns apps to cells by data classification" stands; the spec #1523.

## Context

ADR-0012 makes the cell the deployment unit and says Phase 2 assigns apps to cells by data
classification. The plan names data classification and criticality and gives no scheme for either.
A registry entry and an app definition are closed objects, frozen at G1a, and nothing in them names
a cell or a class. Until this decision the only thing that kept an app out of a cell was its host's
suffix, which a cell's platform configuration bounds.

## Decision

1. **Two ordered risk classes, one cell each.** A cell serves exactly one risk class, and in this
   project each class has one cell; a class whose cell is not standing onboards nothing. A cell's
   name is free of its class. The scheme is this project's stand-in for a corporate one, so its
   class names (`standard` and `elevated`, in ascending order) and level names are placeholders.
   The spec (#1523) records both. Class names never appear where a program reads them.
2. **Data classification decides; criticality is recorded.** An app's data classification, how
   sensitive the data its sessions and tokens can reach, decides its class. Its criticality is
   stated and recorded at onboarding, outside the contract, and places no app. It enters the
   contract when something reads it: an optional property added later is a widening, and a frozen
   one cannot be removed.
3. **The gateway holds an app to the cell of its class.** A registry entry states the app's data
   classification as a name, in an optional object the app definition carries too, so it is written
   once. Platform configuration lists the data classifications the cell accepts. The validation
   library the gateway and `spactl` share refuses an entry that states none of them, or states
   nothing, and the document with it, as it refuses any invalid entry: the live revision keeps
   serving, and at a cold start the gateway does not become ready.
4. **Within the current `schemaVersion`.** The statement is optional in the schema and required only
   by a cell that lists what it accepts; a gateway with no list behaves as before. In this project
   the platform root requires the list, so no proof cell runs undeclared.
5. **A changed statement is a fresh onboarding.** An edit to a data classification its cell does not
   accept is refused in place, by `spactl` before any write and by the gateway if written past it.
   The route is `spactl app remove` in the old cell and a fresh onboarding in the other, with a host
   in that cell's domain; no session, client or secret is carried. An edit to criticality alone
   changes only the onboarding table in the spec (#1523).
6. **Nobody verifies a statement.** It is as trustworthy as the registry is and gets the registry's
   controls. Only the registry's writer puts it in force; a team's publishing right never reaches it.

## Alternatives rejected

| Option | Why not |
| --- | --- |
| The higher of data classification and criticality decides | Criticality is about an app's use, not its data; the compromise drill proves nothing for it; and ADR-0012 names data classification alone. |
| An apps-root input and a plan refusal, the form the Team decision took | Its subject is the operator's tooling, which an adopter replaces first. |
| Criticality in the entry | A frozen property the gateway carries and compares with nothing. |
| An enum of levels in the schema | It would freeze a stand-in's names. |
| A required statement under a new `schemaVersion` | A change to every document in every bucket, for a stand-in scheme. |
| A class name in platform configuration, or a tag | A table from level to class written twice, which nothing that refuses reads. |
| A tool that compares two cells' registries | Each cell's gateway already holds a host to its own suffixes, and each cell has its own domain. |

## Consequences

- **This bound fails open where its siblings fail closed.** A cell with no list bounds nothing,
  where a missing list of host suffixes or upstreams allows nothing. In this project the platform
  root's required input is what keeps a cell from running undeclared, not the gateway.
- **ADR-0019 decision 1 is amended.** A build without this rule refuses a whole document that carries
  a statement, so the build is deployed to every task before any document states one. "A rolling
  deployment may run two builds against one document only when both accept its `schemaVersion`" is
  not sufficient alone: both must also accept every property the document carries.
- Stating an app's data classification changes its entry's fingerprint, so its cached options are
  evicted once.
- An adopter replaces the class and level names in its own platform configuration and onboarding
  records; the contract names none.
