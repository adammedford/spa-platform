#!/usr/bin/env bash
# Which half of the repository a change touches. Owner: integrator.
#
#     git diff --no-renames --name-only <base>...<head> | .github/touches.sh build       # exit 0 when .NET changed
#     git diff --no-renames --name-only <base>...<head> | .github/touches.sh terraform   # exit 0 when infra/, contracts/, the floor or the poc2 rule changed
#     git diff --no-renames --name-only <base>...<head> | .github/touches.sh workflows   # exit 0 when .claude/workflows/ changed
#     git diff --no-renames --name-only <base>...<head> | .github/touches.sh scripts     # exit 0 when a path the bash 3.2 suites may read changed
#
# tools/check.sh, which .githooks/pre-push runs, skips the build and Terraform when a change touches
# neither half, and .github/workflows/ci.yml skips the same two jobs for the same reason. Those were
# two copies of two patterns, and a copy agrees with its source until one of them is edited; this is
# the one place both read them from. CI additionally runs both jobs when its workflow, this
# classifier, tools/smoke.sh or tools/image-check.sh changes, or when it cannot resolve the base;
# those overrides belong to the workflow's decision step. The workflow scripts' test companions are
# a third half, cheaper than the other two, which tools/check.sh --full and CI's Documents job run
# by the same answer (#276). The scripts half is CI's alone: its job "Scripts under bash 3.2" runs on
# a yes, which is any change but one made only of paths on the skip list below (#2105).
#
# Exit 0 is yes and 1 is no; anything above 1 is a search that did not complete, and answers nothing.
#
# Written for the bash 3.2 that ships with macOS, for grep -E rather than -P, which BSD grep does not
# have, and for the awk of macOS and of Ubuntu.

case "${1:-}" in
  # Contracts are embedded by Platform.Registry and read by behavior tests; nuget.config controls
  # restore. Neither is documentation-only input (ADR-0020's CI filtering, PR #50). .dockerignore
  # decides what the gateway's image is built from, and the half builds that image (#210).
  # .editorconfig and .globalconfig hold the analyzer options and severities the build enforces
  # (ADR-0035 decisions 5 to 8), so a change to either can turn the build red: a ramp batch's
  # promotion deletes pending lines from the root .globalconfig and nothing else (#606). The root
  # banned-symbol lists are the same: an entry is an error the build enforces (#608). The reference
  # client under client/ is to be tested by fixtures/Fixtures.Tests, which the half runs (#1338). The
  # directory is not on the tree until #1353 moves it there, so until then the entry matches nothing.
  # tools/analyzer_configs_build_tests.py builds against those configs, so only the build job, which
  # has the SDK and the package cache, can run it (#1369). tools/package_advisories_switch_tests.py
  # evaluates every project with the SDK, so it is the build job's for the same reason (#1752), and
  # tools/build_version_stamp_tests.py builds a project to read its stamp, so it is too (#1769), as is
  # tools/restore_floor_tests.py, which restores the solution (#2106).
  build) pattern='^(src|tests|fixtures|client|contracts|tools/spactl)/|\.(cs|csproj|props|targets|slnx|globalconfig)$|^(global\.json|nuget\.config|\.dockerignore|\.editorconfig)$|^BannedSymbols\.[^/]*\.txt$|^tools/(analyzer_configs_build|build_version_stamp|package_advisories_switch|restore_floor)_tests\.py$' ;;
  # Every Terraform root and module is under infra/. The floor's file and the helper that reads it
  # decide which Terraform checks them, so raising the floor runs them too (#69). The roots and their
  # suites read contract files with file(), so a change to one alone changes what terraform test
  # asserts (#1664): the cell module's suite reads runtime-contract.md -> Identity, s3-layout.md,
  # resource-tags.md and the platform-config and infra-outputs schemas and examples, and lists
  # contracts/changes/ with fileset(); the bootstrap suite reads registry.schema.json and the
  # infra-outputs example; the PoC platform and apps suites read the schemas, examples and
  # resource-tags.md; and the cell module's and the PoC platform root's variables and the apps root
  # read the schemas too. The half counts the whole folder rather than a list of those files, which
  # goes stale the next time a suite adds a read; .github/touches_tests.py derives the reads from
  # infra/ and holds each one here. tools/poc2-links.sh holds infra/envs/poc2 to links in the same
  # job, so a change to it is judged on the tree (#2107).
  terraform) pattern='^infra/|^contracts/|^\.terraform-version$|^tools/(terraform-floor|poc2-links)\.sh$' ;;
  # A workflow script, a test companion or a fixture the companions read: the companions share the
  # fixtures, so any change in the folder runs every one of them (#276).
  workflows) pattern='^\.claude/workflows/' ;;
  # The other way round from the halves above: a path is a yes unless it is on this list, so one
  # nobody thought of runs the job (#2105). A path is here because no suite of the job reads it, by a
  # reading of the suites. Before adding one, or a suite to the job, check the other: the suites read
  # tools/, .github/, .githooks/, contracts/, src/, infra/, the fixtures' apps, SPA and mock API,
  # .claude/settings.json, .claude/workflows/overnight.js and its fixtures/, README.md, OWNERSHIP.md,
  # docs/roadmap.md, docs/dependencies.md, docs/plan/, docs/agents/tracker-policy.md, Brewfile and the
  # root's build and git files.
  # awk and not grep, because the one exception, tracker-policy.md, needs a second pattern, and one
  # awk has one exit status. It reads the list to its end, and an empty list is a yes.
  scripts)
    awk '
      /^docs\/agents\/tracker-policy\.md$/ { needed = 1 }
      /^(tests|fixtures\/TestIdp|fixtures\/Fixtures\.Tests)\/.*\.cs$/ { next }
      /^(docs\/(adr|runbooks|agents)|\.claude\/skills)\/.*\.md$/ { next }
      /^\.claude\/workflows\/[^\/]*_tests\.mjs$/ { next }
      /^\.claude\/workflows\/(gate-evidence|implement-ticket|morning|pins-sweep|retro|review-queue|truth-audit)\.js$/ { next }
      /^(GLOSSARY|CODING_STANDARDS|AGENTS|CLAUDE)\.md$/ { next }
      { needed = 1 }
      END { exit !(needed || NR == 0) }
    '
    exit
    ;;
  *)
    # An unknown half is reported and answered yes, not no: both callers skip a check on a no, so a
    # typo here has to cost a build rather than save one.
    echo "touches.sh: '${1:-}' is not a half; say build, terraform, workflows or scripts." >&2
    exit 0
    ;;
esac

# Drain the complete input: grep -q would close the pipe at an early match and make printf fail
# with SIGPIPE under both callers' pipefail, turning a large matching diff into a skip (PR #50).
grep -E "$pattern" > /dev/null
