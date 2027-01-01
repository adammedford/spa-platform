#!/usr/bin/env bash
# The poc2 rule: the second proof cell holds no Terraform of its own. Owner: integrator.
# Sourced, not run:
#
#     . tools/poc2-links.sh
#
# tools/check.sh and CI's Terraform job both hold the rule through this file, so the two cannot judge
# it differently (#2107).
#
# infra/envs/poc2 holds the first cell's roots and bootstrap as symbolic links to their .tf files,
# under a second set of inputs of its own, so the two cells are one code (#1245 R1 Q1, #1250 Q9,
# #1784). A regular .tf file there is Terraform of the second cell's own. Its inputs, a regular
# .tfvars or entry file, are not held to the rule, and with no infra/envs/poc2 there is nothing to
# check. It reads the tree and needs no Terraform.
#
# Written for the bash 3.2 macOS ships. Every command's failure is handled here, so the answer does
# not rest on the caller's set -e or pipefail.

# poc2_links: judges infra/envs/poc2 under the working directory. Returns 0 when it holds no regular
# .tf file or is not there. Otherwise returns 1 with the reason in poc2_why, which names each such
# file. `find` without -L reports a symbolic link as type l, not f, and does not descend through a
# linked directory. A listing that fails, on a directory it cannot read for one, is a reason too: what
# it did not list would otherwise pass (#2053).
poc2_links() {
  local listed file own=""
  poc2_why=""
  [ -d infra/envs/poc2 ] || return 0
  # Listed and then sorted, not piped: a pipe's status is find's only under pipefail.
  listed="$(find infra/envs/poc2 -name '*.tf' -type f -not -path '*/.terraform/*')" \
    && listed="$(printf '%s\n' "$listed" | sort)" || {
    poc2_why="could not list the .tf files under infra/envs/poc2, so whether they are links was not judged."
    return 1
  }
  for file in $listed; do
    own="${own:+$own, }$file"
  done
  [ -z "$own" ] || {
    poc2_why="infra/envs/poc2 holds Terraform of its own, where only symbolic links to the first cell's .tf files belong: $own."
    return 1
  }
}
