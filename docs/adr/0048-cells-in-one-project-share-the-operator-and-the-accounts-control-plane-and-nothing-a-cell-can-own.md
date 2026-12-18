# ADR-0048: Cells in one project share the operator and the account's control plane, and nothing a cell can own

- **Status:** Accepted. Amends ADR-0029 decisions 1 and 6 and its Consequences.
- **Date:** 2026-11-24
- **Deciders:** Adam, on "What cells share" (#1243) Q1 to Q13, "The second layer" (#1267) Q1 to
  Q17, "The plan-policy half" (#1247) Q1 to Q12, "The compromise drill" (#1246) Q1, Q12 and Q16,
  "Teardown with two cells standing" (#1248) Q1 to Q7, "The gateway's own half" (#1277) Q10, and
  "Write the P2-8 spec" (#1250) Q4 and Q12.
- **Plan ref:** P2-8 (`docs/plan/06-phase-2-and-risks.md`); threat T14 and GAP-14; D12 and ADR-0012;
  the spec #1523.

## Context

P2-8 separates cells inside one platform project. In one account an allow in either the caller's
policy or the resource's policy grants access, the project cannot write its own service control
policy, and one operator applies every cell. ADR-0012 answers T14, a compromised gateway, with
cells, and says nothing of what two cells in one account still have in common.

## Decision

1. **A cell owns everything that can be named from it:** its identity provider instance and
   clients, each client's secret or assertion key, its domain and wildcard certificate, its
   certificate authority, its state bucket and bootstrap roles, its image repositories, its key ring
   and, where it has one, its cell key.
2. **Cells share, by construction:** the account's IAM; the operator; the task-role trust condition,
   which cannot name a cluster; `iam:PassRole`; the list and describe calls that take no resource;
   service quotas and rate limits; account-wide settings; and the `aws/ssm` key, under which client
   secrets stay.
3. **The claim is bounded.** A compromised gateway process in cell A reads nothing of cell B's. It
   is no claim about the operator, anyone who can change IAM, or anything in item 2.
4. **Where an adopter shares what item 1 separates**, one corporate identity provider or one
   corporate authority, the system may be shared and a credential may not: a client's secret or key,
   and a certificate's private key, belong to one cell.
5. **One statement stands between cells on each path, and plan policy holds it.** The task role
   holds no `iam:` action, so a compromised gateway cannot widen its own grant, and a statement on
   the target's side would defend against a principal the claim excludes. So no bucket policy gains
   an explicit deny, the session table has no resource policy, the repositories no refusal and
   Parameter Store no stand-in, and no role has a permissions boundary. P-03 plans the cell module
   under two cell names: every grant built from the cell's name names that cell and matches no
   other, and every other grant of the task and execution roles is read from a resource the module
   declares.
6. **The cell key protects the ring only.** Access to the key is a single-grant path. The cell
   module declares it behind an input that is off by default, on for both cells in the drill's
   sitting and set only when a cell is created. It carries AWS's default key policy, so the task
   role's own ring grant is the one statement that lets a caller use it. Its deletion window is
   seven days.
7. **The compromise drill attempts only what the gateway's role or network position holds in its
   own cell;** a path on which the gateway holds nothing is recorded, not attempted, and plan policy
   holds it. It runs one way, from the lower class's cell into the higher's.
8. **Where the drill and the gateway meet.** A cell's gateway reads a value only if it holds the
   ring's keys and runs under the cell's name, and reads a session only if its own store holds it.
   The compromise drill shows cell A's task role cannot read cell B's ring parameters, use its cell
   key, or read its session table. The cell case of `Gateway.SecurityTests`, two harness gateways
   under different cell names, shows the other side: handed cell A's session cookie, login state or antiforgery token, cell B's gateway answers as it answers no session at
   all, sends no code to any provider, and logs none of the values. Given cell A's keys by mistake,
   it still refuses, because the name differs. Given the keys and the name, login state crosses and
   only the provider and the store refuse: that configuration is prevented by the module, not by the
   gateway.
9. **The proof is about the platform project, however many cells it holds** (amends ADR-0029
   decision 6). Every tag reader keeps the one predicate of ADR-0029 decision 2 and names no cell.
   While more than one cell stands, the proof is run after the last cell's teardown, and once more
   with `--cell` for each other cell that stood, because the by-name reader holds one cell's role
   names. Removing one cell for good while another stays standing is not proved. Proving it would add
   `Cell` to every tag reader together (ADR-0012), and would still need the project-wide run beside
   it, since a platform-tagged resource with a missing or mistyped `Cell` answers no cell's proof.
10. **A pending-deletion key is not standing** (amends ADR-0029 decision 1's fourth reader). A KMS
    key whose `DescribeKey` says `PendingDeletion`, or that KMS no longer knows, is dropped: KMS keeps
    a deleted key for its waiting period, unusable and uncharged. A key in any other state stands,
    `Enabled` after a cancelled deletion included.
11. **No cell's name is another's followed by a hyphen.** The gateway's roles do not depend on this;
    the CI plan role's two name patterns do. It is recorded here and not checked.

## Alternatives rejected

| Option | Why not |
| --- | --- |
| An account per cell | Ruled out for this project; it is the adopter's gap. |
| A deploy role per cell held by the same operator | It separates nothing the operator cannot reach. |
| One shared identity provider or authority in the project | New roots built only to be attacked, against the rule that destroy removes what a cell made. |
| An explicit deny in each bucket policy, and a table resource policy | They defend against a principal that can change IAM, which the claim excludes; plan policy holds the caller's grant. |
| A permissions boundary on the cell's roles | It does not stop a resource-policy grant, and whoever could widen the role could remove it. |
| A cell key over the client secrets too, declared in the apps root | A second key carrier and an apps-root change for a path plan policy already holds; the ring is the value whose theft forges a cell's cookies. |
| A drill pass under a deliberately too-wide role | It would prove AWS's policy evaluation, not the gateway. |
| `Cell` on every tag reader, with a proof per cell | A per-cell proof still needs the project-wide run, and removing one cell while another stands is out of scope. |

## Consequences

- **The single-grant paths**, each held by one statement and plan policy: the bucket, the session
  table, the cell key, the client secrets, the repositories, the log group, the identity provider's
  admin API, the names that list and describe calls return, the trust condition, and other cells'
  teardown and CI roles. Quotas and rate limits are shared and not drilled.
- Plan policy shows the configuration holds each role to its cell under any name; the drill shows
  two deployed cells do. Plan policy cannot see effect, drift, applied values, the network or the
  key in use.
- **Moving a standing cell onto a cell key is a full turn of the key ring.** This project does not
  prove it.
- If the tagging API lists a key that is pending deletion, a cell key answers the tag query for up to
  eight days after a correct teardown, and the reader drops it on KMS's own word, as it drops an
  INACTIVE ECS record. Whether it lists one is recorded by the first sitting that had a key.
- With two cells standing, the first of the two teardowns ends red at its proof, because the other
  cell's resources still answer it; the sitting reads that run as destroyed, not yet proved.
- Teardown does not delete the drill family's inactive task definitions; they carry no charge.
