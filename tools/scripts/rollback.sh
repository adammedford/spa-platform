#!/usr/bin/env bash
#
# rollback.sh -- put the previous gateway back: apply the gateway image of the previous task
# definition, wait for a steady service, and assert that the running gateway is that one.
#
# Task 1.7 (#58); the Gateway lever's rollback in docs/plan/05-infrastructure-and-cost.md,
# Deployment and rollback: "rollback.sh applies the digest of the previous task definition. The
# deployment circuit breaker also rolls back on failed health checks."
#
#   tools/scripts/rollback.sh                    # the previous gateway image that completed service
#   tools/scripts/rollback.sh --to-revision 7    # the gateway image of revision 7 of the family
#
# The previous task definition is the newest revision below the service's own whose gateway image
# differs from the one running and has completed service. An apply that changed something else made a
# new revision with the same image, and rolling back to it would change nothing. A deployment the
# circuit breaker rolled back left a revision whose image never completed service (#2030).
#
# The evidence is the image's reserved tag, served-<its digest's hex>, which deploy.sh gives an image
# that passed its checks, and, before its next push, the image in service (cell-common.sh's
# tag_served). Without --to-revision an image with no such tag is passed over, and when none in the
# search has one the script refuses before it plans anything. Completed service does not guarantee
# that every check passed: an image whose rollout completed before a later check of deploy.sh failed
# was in service, so the next deploy.sh tags it. Nor does a missing tag prove a failure: a cell last
# deployed before deploy.sh gave the tag (#1994) has none, and the repository keeps only the newest
# few that have it (infra/modules/cell/storage.tf). --to-revision asks for no tag.
#
# It moves the gateway's image and reads no other container's: an image a cell runs beside the
# gateway stays at what the platform root's tfvars hold, which its own script wrote (#1349).
#
# Each revision is read by family:revision, so a deregistered (INACTIVE) one, which every revision
# the platform root replaced is, is asked for as an active one is. That rests on ECS still
# describing it, which its API reference words two ways.
# DeregisterTaskDefinition: "At this time, INACTIVE task definitions remain discoverable in your
# account indefinitely", though not to "rely on INACTIVE task definitions persisting beyond the
# lifecycle of any associated tasks and services"
# (https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DeregisterTaskDefinition.html).
# DescribeTaskDefinition: "You can only describe INACTIVE task definitions while an active task or
# service references them"
# (https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTaskDefinition.html).
# A revision ECS does not describe is passed over in the search, and refused when --to-revision
# names it. Any other failure to read one stops the script: what that revision ran is not known.
#
# A rollback registers a new revision, so the image it left is then the newest one that differs: run
# again after a wait that failed, it would put that image back (#1985). So without --to-revision it
# refuses when the newest image that differs, tagged or not, is of a revision above one that already
# ran the running image, names both images, and changes nothing. An untagged one is not passed over
# there: the search would then go on to an older gateway than the one just restored. It looks for
# that revision down to the family's first, one read each, and cannot see one ECS no longer
# describes. --to-revision applies the image all the same.
#
# It refuses a revision whose gateway image is not a build in the cell's gateway repository: the
# sample image of the first apply answers / and not /readyz, so going back to it is a platform-root
# apply with health_check_path = "/" and gateway_writable_root = true (#1380: images.auto.tfvars
# records false, a read-only root the sample cannot start on), not a rollback. It refuses an image
# the repository no longer holds, since the task could not pull it.
#
# Then it does what deploy.sh does after its push: it plans and applies the platform root,
# $SPA_PLATFORM_ROOT, with the gateway's image and the health check on /readyz, records the two in
# images.auto.tfvars there, writes the outputs document from the roots on $SPA_ROOTS through the
# field map $SPA_FIELD_MAP, waits for a stable service, and asserts the running digest and the
# targets' health as deploy.sh's step 5 does, tolerating the previous task's draining target.
#
# The cell's names come from the outputs document, $SPA_OUTPUTS_FILE, written from the cell's roots'
# outputs after their last apply, and never from Terraform state (contracts/infra-outputs.schema.json).
#
# Run it as the operator's own session, with credentials for the account the cell is in and
# AWS_REGION set to the cell's Region. It reads the entry values SPA_PLATFORM_ROOT, SPA_ROOTS,
# SPA_FIELD_MAP and SPA_OUTPUTS_FILE, which have no default (cell-common.sh's header), and refuses,
# exit 2, when one is unset. It needs the AWS CLI, Terraform and python3.
#
# It redacts two kinds of value, and Terraform's output passes through the filter that does it
# (cell-common.sh's redact_stream):
#   - the account id, which the repositories, the bucket and every ARN carry, becomes <account>;
#   - each app's client id that the outputs document lists becomes <client-id:appId>. A plan shows
#     every container's environment, and a container's environment can carry a client id (#251). The
#     list is the outputs document's as this run starts: a client id an apply changed after that
#     document was last written is not on it. Rewrite it after any apply of the root that holds the
#     clients.
#
# Exit status: 0 when the previous gateway runs steady and healthy; 1 when there is none to go back
# to, when it refuses the one it found, or when a step failed; 2 when it did not start (no outputs
# document among the reasons).
#
# Written for the bash 3.2 that ships with macOS.
# Owner: workstream 1, AWS and IaC.

set -euo pipefail
umask 077

PROGRAM="rollback"
# shellcheck source=tools/scripts/cell-common.sh
. "$(dirname -- "$0")/cell-common.sh"

TO_REVISION=""
# How far back it looks for a different image. A revision is one apply, and twenty applies with one
# gateway image is more than Phase 1 has reason for.
LOOKBACK=20

usage() {
  # The header above, up to the Owner line, is this script's manual.
  sed -n '3,/^# Owner:/p' "$0" | sed 's/^# \{0,1\}//'
  cat <<EOF

Options
  --to-revision N   Roll back to revision N of the service's task definition family.
  -h, --help        This text.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --to-revision)
      [ "$#" -ge 2 ] || refuse "--to-revision needs a value. Try --help."
      TO_REVISION="$2"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) refuse "unknown argument '$1'. Try --help." ;;
  esac
  shift
done

if [ -n "$TO_REVISION" ]; then
  case "$TO_REVISION" in
    '' | *[!0-9]* | 0*) refuse "--to-revision must be a revision number: got '${TO_REVISION}'" ;;
  esac
fi

need_entry SPA_PLATFORM_ROOT SPA_ROOTS SPA_FIELD_MAP SPA_OUTPUTS_FILE

trap cell_cleanup EXIT
trap 'exit 130' INT TERM

need_terraform
cell_start

# From the outputs document, never from state (contracts/infra-outputs.schema.json).
ECR_GATEWAY="$(outputs_field ecrGateway)"
CLUSTER="$(outputs_field ecsCluster)"
SERVICE="$(outputs_field ecsService)"
# After the reads above, so that a missing or foreign outputs document is refused by them, naming
# the field. Before anything prints: Terraform's plan can name the apps' client ids (#251).
redact_clients

read_service
CURRENT="$(revision_of "$TASK_DEFINITION")"
FAMILY="${CURRENT%:*}"
REVISION="${CURRENT##*:}"
RUNNING_IMAGE="$(image_in "$TASK_DEFINITION" "$GATEWAY_CONTAINER")" || exit 1
note "the service runs ${CURRENT}, gateway ${RUNNING_IMAGE##*@}"

# --- which revision ---------------------------------------------------------------------------------

# A revision's gateway image, or nothing when ECS does not describe it: deleted, never registered, or
# deregistered with nothing left running it (the header's two ECS references), which it answers with
# ClientException. Any other error is no answer about the revision: passed over, a throttled read
# would hide that the running image ran there (#1985).
# https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTaskDefinition.html#API_DescribeTaskDefinition_Errors
gateway_of_revision() {
  aws_call ecs describe-task-definition --task-definition "${FAMILY}:$1" \
    --query "taskDefinition.containerDefinitions[?name=='${GATEWAY_CONTAINER}'] | [0].image"
  case "$OUTCOME" in
    success) printed ;;
    ClientException) ;;
    *) fail "the task definition ${FAMILY}:$1: ${OUTCOME}. Nothing was changed." ;;
  esac
}

# An image from the cell's gateway repository, by digest; anything else is not a gateway this lever
# can restore.
is_gateway_build() {
  case "$1" in
    "${ECR_GATEWAY}"@sha256:*) return 0 ;;
    *) return 1 ;;
  esac
}
SAMPLE_WAY_BACK="Going back to the sample image is a platform-root apply with health_check_path = \"/\" and gateway_writable_root = true, not a rollback."

TARGET=""
TARGET_IMAGE=""
if [ -n "$TO_REVISION" ]; then
  [ "$TO_REVISION" != "$REVISION" ] || fail "the service already runs revision ${TO_REVISION}."
  TARGET="$TO_REVISION"
  TARGET_IMAGE="$(gateway_of_revision "$TARGET")" || exit 1
  [ -n "$TARGET_IMAGE" ] || fail "ECS does not describe ${FAMILY}:${TARGET}: it was deleted, never registered, or deregistered with nothing left running it (the header's two ECS references)."
else
  # The newest revision with another image, whatever became of it, and what the search passed over.
  NEWEST=""
  NEWEST_IMAGE=""
  NEWEST_EVIDENCE=""
  PASSED_OVER=""
  OTHER_IMAGE=""
  candidate=$((REVISION - 1))
  floor=$((REVISION - LOOKBACK))
  while [ "$candidate" -ge 1 ]; do
    # Below the floor it looks only for the running image, under a revision with another: a miss there
    # would put the bad image back (#1985).
    if [ "$candidate" -le "$floor" ] && [ -z "$NEWEST" ]; then break; fi
    image="$(gateway_of_revision "$candidate")" || exit 1
    if [ -z "$image" ]; then
      :
    elif [ "$image" = "$RUNNING_IMAGE" ]; then
      [ -z "$NEWEST" ] ||
        fail "the previous image is ${FAMILY}:${NEWEST}'s, $(redact "$NEWEST_IMAGE"), registered after the running image, $(redact "$RUNNING_IMAGE"), which ${FAMILY}:${candidate} already ran. An earlier rollback may have left it, so nothing was changed.${NEWEST_EVIDENCE} To apply it all the same: tools/scripts/rollback.sh --to-revision ${NEWEST}. For an older gateway, name its revision the same way."
    else
      if [ -z "$TARGET" ] && [ "$candidate" -gt "$floor" ]; then
        if is_gateway_build "$image"; then
          read_served_tag "$image"
          case "$OUTCOME" in
            success)
              TARGET="$candidate"
              TARGET_IMAGE="$image"
              ;;
            ImageNotFoundException)
              PASSED_OVER="${PASSED_OVER:+${PASSED_OVER}, }${FAMILY}:${candidate}"
              [ -n "$NEWEST" ] || NEWEST_EVIDENCE=" It has no ${SERVED_TAG_PREFIX} tag, so nothing shows that it completed service."
              ;;
            *) fail "whether the image of ${FAMILY}:${candidate}, ${image##*@}, completed service: ${OUTCOME}. Nothing was changed." ;;
          esac
        else
          OTHER_IMAGE="$candidate"
        fi
      fi
      if [ -z "$NEWEST" ]; then
        NEWEST="$candidate"
        NEWEST_IMAGE="$image"
      fi
    fi
    candidate=$((candidate - 1))
  done
  [ -n "$NEWEST" ] || fail "no revision of ${FAMILY} in the ${LOOKBACK} below ${REVISION} runs another gateway image: there is nothing to roll back to."
  if [ -z "$TARGET" ]; then
    reason="no other gateway image in the ${LOOKBACK} revisions of ${FAMILY} below ${REVISION} is known to have completed service, so nothing was changed."
    [ -z "$PASSED_OVER" ] ||
      reason="${reason} Passed over, with no ${SERVED_TAG_PREFIX} tag in the gateway repository: ${PASSED_OVER}. To apply one all the same: tools/scripts/rollback.sh --to-revision N."
    [ -z "$OTHER_IMAGE" ] ||
      reason="${reason} ${FAMILY}:${OTHER_IMAGE} runs an image that is not a gateway build from $(redact "$ECR_GATEWAY"). ${SAMPLE_WAY_BACK}"
    fail "$reason"
  fi
  [ -z "$PASSED_OVER" ] || note "passed over ${PASSED_OVER}: no ${SERVED_TAG_PREFIX} tag, so nothing shows that the image completed service"
fi

is_gateway_build "$TARGET_IMAGE" ||
  fail "${FAMILY}:${TARGET} runs $(redact "$TARGET_IMAGE"), not a gateway build from $(redact "$ECR_GATEWAY"). ${SAMPLE_WAY_BACK}"
aws_call ecr describe-images --repository-name "${ECR_GATEWAY#*/}" --image-ids "imageDigest=${TARGET_IMAGE##*@}" \
  --query 'imageDetails[0].imageDigest'
[ "$OUTCOME" = "success" ] ||
  fail "the gateway repository no longer holds ${TARGET_IMAGE##*@} (${OUTCOME}), so a task could not pull it."

note "rolling back to ${FAMILY}:${TARGET}, gateway ${TARGET_IMAGE##*@}"

# --- apply, wait, assert ---------------------------------------------------------------------------

apply_images "$TARGET_IMAGE"
wait_and_assert "$TARGET_IMAGE"
note "pass: the gateway ${TARGET_IMAGE##*@} of ${FAMILY}:${TARGET} runs steady in ${CLUSTER} and answers ${READY_PATH}"
