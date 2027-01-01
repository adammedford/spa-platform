# ADR-0050: Watch every dependency daily with no agent, and move it to a deadline set by what a stale one can harm

- **Status:** Accepted. Amends ADR-0036 decision 5.
- **Date:** 2026-12-31
- **Deciders:** Adam, on #2079 Q1 to Q32, recorded in https://github.com/adammedford/spa-platform/issues/2079#issuecomment-8230399669
- **Plan ref:** No decision row. Roadmap gap MR-7 (`docs/roadmap.md`) and GAP-9 (`docs/gaps.md`), the cadence half; spec #2079.

## Context

Two decisions relied on the pins sweep to notice what CI does not: ADR-0036 decision 5, for a base image's digest, and #1673 answer 7, for a package advisory between pull requests. The sweep is launched by hand. On 2026-12-30 no record of a run was found, 26 of 29 central package pins trailed their newest stable release, and a base image carrying a fix that #1640 waited for had gone unnoticed. No rule said how old a version may get.

## Decision

1. **Detection is a daily scheduled job with no agent.** It reads every version pin and updates one standing issue. It holds no AWS credentials (ADR-0016) and files no tickets. This replaces ADR-0036 decision 5's monthly read.
2. **Each dependency has a dependency tier: shipped, check or support.** A security release is taken within 14, 14 and 30 days, any other release within 90, 90 and 180, counted from the oldest newer release not taken.
3. **Every exception is dated.** An acceptance needs the absence of a usable fix. An extension and an acceptance last at most 30 days. A version hold is reviewed at most every 180 days and never excuses a security deadline.
4. **The job fails** on an unaccepted high or critical advisory, a missed deadline, an acceptance within 10 days of expiry, a version hold past its review date, a source it could not read, or a dependency it does not recognise.
5. **A move of an evidence-tied package** passes the full local check and the composed suites. A minor or major release also re-runs the tied proof at a sitting before it lands, unless it carries a security fix, when the proof follows at the next sitting.
6. **The pins sweep does trial builds only.**

## Alternatives rejected

- *The manual sweep with a reminder*: it still depends on someone acting on the reminder, which is the step that failed.
- *Dependabot or Renovate update pull requests*: they move a version without its register row, know nothing of evidence ties or version holds, and still need a review record and `tools/land.sh`.
- *One deadline for everything*: too slow for the gateway, or needlessly strict for test tools.
- *Filing a ticket for each overdue item*: a ticket needs an owner, paths and evidence ties, which take judgement.

## Consequences

- .NET has shipped about one security release a month, so the shipped tier moves about monthly.
- The standing issue is public and may show an overdue security update. The versions and the advisories are public already.
- The job cannot report its own absence, so preflight warns when the standing issue goes three days without a refresh.
- A deployed image is read at a sitting, not by the job, so a finding on a standing cell waits for the next one.
