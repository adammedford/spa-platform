# ADR-0046: The workflow folder tracks each script's test companion and the commands beside the scripts

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** integrator
- **Plan ref:** No decision row. #1668, raised by #272 (proposals 2 and 4, decided in a
  session on #272). **Amends** ADR-0026 decision 1 and ADR-0027 decision 1.

## Context

ADR-0026 decision 1 tracked the workflow scripts "and nothing else in the folder". ADR-0027
decision 1 added the overnight script's companion, the fixtures and the project skills, and kept
anything else in the folder ignored. Each workflow script built after it tracked its own companion
with a `.gitignore` line and no ADR, and two commands that run a script's own code from the command
line were tracked the same way (#491, #643). ADR-0030 decision 4 fails a workflow script that has
no companion, so a tracked companion is required. `.gitignore`'s comment lists the set; the two
decisions said otherwise.

## Decision

1. **The workflows folder tracks each workflow script, its test companion `<name>_tests.mjs`, the
   fixtures, and each command beside the scripts that runs a script's own code from the command
   line.** Each companion and command has a negation line of its own in `.gitignore`, so anything
   else there, such as a `.bak`, stays ignored, and the comment above those lines names each one
   with the ticket that added it.

## Alternatives rejected

- **A Status-line pointer on ADR-0026 and ADR-0027.** The README keeps a pointer for a stale fact
  with no decision changed; which files the folder tracks is what both decisions say, so changing
  it is an amendment.
- **One `!.claude/workflows/*_tests.mjs` pattern.** It would track a stray file that happens to end
  in `_tests.mjs`; a line per companion is one line in the ticket that adds the script.
- **Leave the ADRs as they read.** A session that reads them before adding a script is told its
  companion stays ignored, while ADR-0030 fails the script without one.

## Consequences

- A ticket that adds a workflow script adds its companion's negation line under this decision,
  not as a decision of its own.
- ADR-0026's and ADR-0027's Status lines record the amendment.
