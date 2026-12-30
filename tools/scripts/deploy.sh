#!/usr/bin/env bash
#
# deploy.sh -- build the gateway image, push it, apply the platform root with its digest, wait for a
# steady service, and assert that the running gateway is the one pushed.
#
# Task 1.7 (#58); step 5 of docs/plan/05-infrastructure-and-cost.md, First deployment, and the
# Gateway lever of its Deployment and rollback table: "deploy.sh builds, pushes, applies the new
# digest and checks that the running task has it".
#
#   tools/scripts/deploy.sh
#   tools/scripts/deploy.sh --url https://<app host>:9443    # wait through this origin instead
#
# In order, and it stops at the first that fails:
#   1. It reads the live registry from the bucket the gateway reads, and refuses when there is none
#      or it holds no app: a gateway started against an empty registry never becomes ready, so the
#      deployment would fail its health checks and roll back (contracts/README.md). Publish an app
#      with spactl first: spactl release publish, then spactl app add. Nothing is built before this.
#      It keeps the registry's revision for step 5 and, without --url, its first app's host without
#      the port the registry carries, which step 5's wait reads through; a first app that names no
#      host fails here (#1351). It refuses, too, a live registry at a schemaVersion this checkout's
#      contracts/registry.schema.json does not accept (an enum or a const under
#      /properties/schemaVersion), naming the live value and the accepted ones: the gateway it would
#      build cannot read that document (ADR-0019 decision 1; #1767). Rolling back across a
#      schemaVersion boundary first rolls the registry document back to a schemaVersion both builds
#      accept.
#      Then, before anything is pushed, it gives the gateway image in service the reserved tag of
#      step 6 when it has none (#1994): the repository keeps the five most recently pushed tagged
#      images, each attempt pushes one, and five failed attempts would expire an image without that
#      tag. In service is a deployment whose rollout completed. It stops here when it cannot give
#      the tag, and goes on when the repository no longer holds that image, since this deployment is
#      then the way out.
#   2. It builds the gateway's image for ARM64 and pushes it under a tag of this run's own, since the
#      repositories' tags are immutable, then takes its digest from ECR. It builds nothing else: an
#      image a cell runs beside the gateway is that cell's to build, and this apply leaves it at what
#      the root's tfvars hold (#1349). The base images are the Dockerfile's to choose, not this
#      script's: both FROM lines of src/Gateway/Dockerfile name their base by @sha256: digest beside
#      its tag, mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra for the runtime stage
#      (#781), so a deployment builds on the pinned image whatever the workstation's cache holds, and
#      moving to a new .NET patch is a commit that changes the digest. The build still pulls
#      (--pull, Docker's "Always attempt to pull all referenced images":
#      https://docs.docker.com/reference/cli/docker/buildx/build/), which for a pinned reference
#      fetches only that digest, and keeps #288's guard for a FROM line that names a tag alone: such
#      a build resolves the tag afresh rather than build on an older cached image, which could ship
#      a .NET runtime that predates the security fixes the tag's current image carries (#273).
#      The build attests, so that every image the cell runs carries a record of what it contains and
#      how it was built, kept in ECR beside it (#779, answer 3,
#      https://github.com/adammedford/spa-platform/issues/779#issuecomment-6767167834).
#      --attest type=sbom attaches BuildKit's SBOM attestation, an SPDX document of the image's
#      packages, written by the generator image that image-pins.env names by digest (#2087;
#      https://docs.docker.com/build/metadata/attestations/sbom/). --provenance=mode=max attaches
#      its SLSA provenance attestation in the fuller of its two modes, which the vendor recommends
#      and which adds the Dockerfile and the build arguments' values
#      (https://docs.docker.com/build/metadata/attestations/slsa-provenance/). With either, the
#      run's tag names an image index holding the linux/arm64 image and an attestation manifest for
#      it (https://docs.docker.com/build/metadata/attestations/attestation-storage/), so the digest
#      ECR gives for the tag is the index's. Nothing signs a digest: #779's answer 4 defers signing
#      until a verifier other than the signer exists.
#      It passes three build arguments, which the Dockerfile writes into the image's
#      org.opencontainers.image source, revision and version labels, each `unset` when it cannot be
#      known (cell-common.sh's docker_build; #1767): SOURCE, the checkout's origin URL with any
#      userinfo@ removed, so a token in the URL never reaches a label; REVISION, HEAD's whole commit,
#      with -dirty appended when a tracked file differs from it, so a dirty tree deploys and says so;
#      VERSION, the release version the operator sets in SPA_BUILD_VERSION, and never a tag on HEAD:
#      a gate tag such as g6-continuity names a gate, not a release.
#   3. It plans and applies the platform root, $SPA_PLATFORM_ROOT, with the gateway's image by
#      digest and the health check on /readyz, and records the two in images.auto.tfvars there, so
#      every later apply of the root passes the same digest back and never moves the image. It
#      passes no other container's image (cell-common.sh's apply_images).
#   4. It writes the outputs document, $SPA_OUTPUTS_FILE, from the outputs of the roots on
#      $SPA_ROOTS, in order, through the field map $SPA_FIELD_MAP.
#   5. It waits for the service to be stable, then asserts the primary deployment completed on the
#      applied task definition, every running task's gateway container runs the image pushed (the
#      index's digest, or the index's linux/arm64 image's: which of them ECS reports is what #788
#      observes on a cell, and the attestation manifest's is never taken), each
#      running task's own target is healthy on /readyz, every other target is healthy or draining,
#      and the outputs document names the applied gateway. It tolerates draining because a stable
#      service still lists the previous task's target as draining for the target group's
#      deregistration delay, and on the first deployment that task, the sample image, fails the new
#      /readyz check meanwhile (#207). Any other state, unhealthy.draining among them, fails.
#      Then it waits, through the gateway origin, until each running task has answered /readyz at
#      the revision step 1 read or later (cell-common.sh's wait_for_revision; change request P2-5,
#      decision 6, #309): one answer through the load balancer speaks for one task only, and a task
#      the load balancer never picks fails the wait. The load balancer is internal, so the wait opens a
#      tunnel of its own, tools/scripts/tunnel.sh through the cell's bastion task (#1167), on a free
#      ephemeral port the system picks (8443 lies below that range), and reads through
#      https://<that app host>:<that port>; it closes it when the wait ends, pass, fail or
#      Ctrl-C (#1008). An operator's tunnel on 8443 is left alone, and none need be running. --url
#      names an origin to wait through instead, and then no tunnel is opened.
#   6. It gives the image that passed all of step 5 a second tag, served-<the digest's hex>. The
#      repository's lifecycle policy keeps the five most recently pushed images under that prefix by
#      a rule of their own, ahead of the one that counts every tag (infra/modules/cell/storage.tf),
#      so attempts that push an image and fail cannot expire them (#1994). An image that fails a
#      check gets no tag here. One whose rollout completed before a later check failed is in service
#      all the same, and the next run tags it as step 1 says. A cell has that rule from the first
#      apply of its platform root at a module that holds it, this script's step 3 included. When the
#      tag cannot be given it fails, though the gateway runs and passed: the next run gives it before
#      its push.
#
# Without --url it needs the bastion, which the platform root declares only with bastion = true in
# its terraform.tfvars, and it never turns that on or off. It refuses, exit 2, before anything is
# built or pushed, when the outputs document names no bastion, with a line that names bastion = true
# and --url: the document names the last apply's cell, and this deployment's own apply does not
# change the input. Should the apply leave no bastion all the same, because terraform.tfvars set it
# false after the document was last written, the wait fails, exit 1, with the same line, before it
# opens a tunnel (#1168).
#
# The cell's names come from the outputs document, written from the cell's roots' outputs after
# their last apply, and never from Terraform state (contracts/infra-outputs.schema.json).
#
# Run it as the operator's own session, with credentials for the account the cell is in and
# AWS_REGION set to the cell's Region, after `terraform init -backend-config=backend.hcl` in each
# root. It reads the entry values SPA_PLATFORM_ROOT, SPA_ROOTS, SPA_FIELD_MAP and SPA_OUTPUTS_FILE,
# which have no default (cell-common.sh's header), and refuses, exit 2, when one is unset, before
# anything is built. SPA_BUILD_VERSION, the release version step 2 passes, is optional: without it
# the image's version is unset. Git is optional too: without it, or outside a repository, the
# image's source and revision are unset. It needs the AWS CLI,
# Terraform, python3, Docker with buildx (decision D-2 in docs/dependencies.md), the .NET SDK for
# spactl, or SPACTL naming a spactl to run instead (cell-common.sh), and the Session Manager plugin
# for the wait's tunnel unless --url is given. Docker's own builder, the docker driver, builds the
# attestations of step 2 only with the containerd image store on, and fails the build without it:
# the classic store holds no image index (https://docs.docker.com/build/metadata/attestations/).
#
# It redacts two kinds of value, and Docker's and Terraform's output pass through the filter that
# does it (cell-common.sh's redact_stream):
#   - the account id, which the repositories, the bucket and every ARN carry, becomes <account>;
#   - each app's client id that the outputs document lists becomes <client-id:appId>. A plan shows
#     every container's environment, and a container's environment can carry a client id (#251). The
#     list is the outputs document's as this run starts: a client id an apply changed after that
#     document was last written is not on it. Rewrite it after any apply of the root that holds the
#     clients.
#
# Exit status: 0 when the applied gateway runs steady and healthy and has its reserved tag; 1 when a
# step failed; 2 when it did not start (a usage error, an entry value unset, a missing tool, no
# Region, no credentials, no outputs document).
#
# Written for the bash 3.2 that ships with macOS.
# Owner: workstream 1, AWS and IaC.

set -euo pipefail
umask 077

PROGRAM="deploy"
# shellcheck source=tools/scripts/cell-common.sh
. "$(dirname -- "$0")/cell-common.sh"

usage() {
  # The header above, up to the Owner line, is this script's manual.
  sed -n '3,/^# Owner:/p' "$0" | sed 's/^# \{0,1\}//'
  cat <<EOF

Options
  --url ORIGIN   A gateway origin this workstation already reaches, for step 5's wait to read
                 /readyz through; the wait then opens no tunnel. Default: a tunnel of the wait's
                 own, on a free local port, at https://<the live registry's first app's
                 host>:<that port>.
  -h, --help     This text.
EOF
}

# What the refusal of an absent or empty registry says to do: an adopter's way to its first app is
# these two commands, as the proof cell's seed script runs them (#1349).
publish_first() {
  printf '%s' "Before a deploy, publish an app with spactl: spactl release publish, then spactl app add."
}

value_of() {
  [ "$2" -ge 2 ] || refuse "$1 needs a value. Try --help."
}

# Empty: the wait opens its own tunnel (cell-common.sh, wait_for_revision).
ORIGIN=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --url) value_of "$1" "$#"; ORIGIN="$2"; shift ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) refuse "unknown argument '$1'. Try --help." ;;
  esac
  shift
done

trap cell_cleanup EXIT
trap 'exit 130' INT TERM

case "$ORIGIN" in
  '' | https://?* | http://?*) ;;
  *) refuse "--url must be an http or https origin: got '${ORIGIN}'" ;;
esac
need_entry SPA_PLATFORM_ROOT SPA_ROOTS SPA_FIELD_MAP SPA_OUTPUTS_FILE

need_terraform
need_spactl
need_tool docker "brew install --cask docker-desktop (decision D-2, docs/dependencies.md)"
# Before anything is built: the wait's tunnel is the last step, and tunnel.sh needs the plugin.
# https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html
if [ -z "$ORIGIN" ]; then
  need_tool session-manager-plugin "brew install --cask session-manager-plugin"
fi
docker buildx version > /dev/null 2>&1 || refuse "docker buildx does not answer. Start Docker Desktop."
cell_start

# From the outputs document, never from state (contracts/infra-outputs.schema.json).
ECR_GATEWAY="$(outputs_field ecrGateway)"
CLUSTER="$(outputs_field ecsCluster)"
SERVICE="$(outputs_field ecsService)"
# Before anything is built: without --url the wait's tunnel needs the bastion, and a document that
# names none is a cell with no hop (#1167). Read from the document, which names the last apply's
# cell; this deployment's apply passes the images and leaves the bastion input as it is.
if [ -z "$ORIGIN" ] && [ -z "$(outputs_bastion)" ]; then
  refuse "$(no_bastion) Or pass --url with an origin this workstation already reaches, and the wait opens no tunnel."
fi
# After the reads above, so that a missing or foreign outputs document is refused by them, naming
# the field. Before anything prints: Terraform's plan can name the apps' client ids (#251).
redact_clients

# --- 1. the registry -------------------------------------------------------------------------------
#
# The bucket and key the gateway polls are the ones in its own task definition's environment, so
# this reads what the gateway will read, not a second copy of the names.

read_service
read_platform_config
[ -n "$REGISTRY_BUCKET" ] && [ -n "$REGISTRY_KEY" ] ||
  fail "the gateway container's environment names no Registry__Bucket or Registry__Key."
aws_call s3api get-object --bucket "$REGISTRY_BUCKET" --key "$REGISTRY_KEY" "${WORK}/registry.json"
case "$OUTCOME" in
  success) ;;
  NoSuchKey) fail "there is no live registry at ${REGISTRY_KEY}: a gateway started against it never becomes ready. $(publish_first)" ;;
  *) fail "could not read the live registry at ${REGISTRY_KEY}: ${OUTCOME}" ;;
esac
# Before the document is read further: a gateway built from this checkout reads only the
# schemaVersion values its copy of contracts/registry.schema.json accepts (ADR-0019 decision 1), and
# one deployed beside a live registry it cannot read never becomes ready (#1767).
LIVE_VERSION="$(documents schema-version "${WORK}/registry.json")" ||
  fail "the live registry at ${REGISTRY_KEY} names no schemaVersion, so it is not a registry document this checkout's gateway reads."
ACCEPTED_VERSIONS="$(documents schema-versions)" ||
  fail "this checkout's contracts/registry.schema.json names no schemaVersion it accepts."
READABLE=""
ACCEPTED_SHOWN=""
while IFS= read -r accepted; do
  [ "$accepted" = "$LIVE_VERSION" ] && READABLE=yes
  ACCEPTED_SHOWN="${ACCEPTED_SHOWN:+${ACCEPTED_SHOWN}, }${accepted}"
done <<EOF
${ACCEPTED_VERSIONS}
EOF
[ -n "$READABLE" ] ||
  fail "the live registry at ${REGISTRY_KEY} is at schemaVersion ${LIVE_VERSION}, and this checkout's contracts/registry.schema.json accepts ${ACCEPTED_SHOWN}: the gateway it builds cannot read that document, so nothing is built. Rolling back across a schemaVersion boundary first rolls the registry document back to a schemaVersion both builds accept."
note "the live registry is at schemaVersion ${LIVE_VERSION}, which this checkout reads"
APPS="$(documents apps "${WORK}/registry.json")" || fail "the live registry at ${REGISTRY_KEY} is not a registry document."
# contracts/README.md: "An empty apps array is a valid document. Deployment refuses to start a
# gateway against an empty registry (task 1.7); that is a deployment rule, not a document rule."
[ "$APPS" -gt 0 ] ||
  fail "the live registry at ${REGISTRY_KEY} holds no app, and a gateway started against an empty registry never becomes ready. $(publish_first)"
note "the live registry holds ${APPS} apps"
REVISION="$(documents revision "${WORK}/registry.json")" || fail "the live registry at ${REGISTRY_KEY} has no revision."
note "the live registry is at revision ${REVISION}"
# The host the wait's own tunnel reads through: the registry's, never one of a cell's own (#1351).
WAIT_HOST=""
if [ -z "$ORIGIN" ]; then
  WAIT_HOST="$(documents host "${WORK}/registry.json")" ||
    fail "the live registry at ${REGISTRY_KEY}: its first app names no host for the wait to read through. Pass --url with an origin this workstation already reaches."
fi

# Before the push, and before the build that ends in it (#1994).
tag_images_in_service "$ECR_GATEWAY"

# --- 2. build and push -----------------------------------------------------------------------------
#
# cell-common.sh's build_and_push, under one tag of this run's own (push_tag). The Dockerfile says to
# build from the repository root.

TAG="$(push_tag)"
ecr_login "$ECR_GATEWAY"
GATEWAY_IMAGE="$(build_and_push src/Gateway/Dockerfile "$ECR_GATEWAY" "$TAG")" || exit 1
note "pushed the gateway as ${GATEWAY_IMAGE##*@}"

# --- 3, 4, 5 and 6 ---------------------------------------------------------------------------------

apply_images "$GATEWAY_IMAGE"
wait_and_assert "$GATEWAY_IMAGE"
wait_for_revision "$REVISION" "$ORIGIN" "$WAIT_HOST"
tag_served "$GATEWAY_IMAGE" ||
  fail "the gateway ${GATEWAY_IMAGE##*@} runs steady in ${CLUSTER} and passed every check, but it could not be tagged to keep it: ${OUTCOME}. The next deploy.sh tags it before its push."
note "pass: the gateway ${GATEWAY_IMAGE##*@} runs steady in ${CLUSTER}, and every running task reports revision ${REVISION} or later on ${READY_PATH}"
