# cell-common.sh -- what deploy.sh, rollback.sh, teardown.sh, logs.sh and tunnel.sh share, and the
# proof cell's own scripts with them. Sourced, never run.
#
# Task 1.7 (#58). The plumbing is tunnel.sh's and verify-release-immutability.sh's: every AWS call
# names the Region and --output text, a failure is reported by its error code and never by its
# message (which can carry an ARN), and nothing printed names the account id. Two calls name the
# Region and not --output text, because neither answers with a document for --output to shape:
# ecr_login's `ecr get-login-password`, whose output is the registry password alone, piped to
# docker login (https://docs.aws.amazon.com/cli/latest/reference/ecr/get-login-password.html), and
# tunnel.sh's `ssm start-session`, which hands the terminal to the Session Manager plugin. certs.sh
# sources none of this and keeps its own calls. The cell's documents are built and read by
# cell_documents.py beside this file, because bash 3.2 has no JSON reader.
#
# The caller sets PROGRAM before sourcing this, and calls cell_start once its arguments are read.
# tunnel.sh is the exception: it asks AWS only for its service's tasks, never who the caller is, so
# it sets REGION, WORK, OUT and ERR itself.
#
# The cell's entry values (#1348). The scripts hold no cell's paths or names: the operator sets
# these in the environment, with no default but the one SPA_DEFINITIONS_DIR's entry below gives, and
# a script that needs one and finds it unset exits 2 naming it, before it asks AWS anything. Each
# script names the ones it reads in a call to need_entry. A relative path is read from the
# checkout's root, the directory two above this file, so a script reads the same cell wherever it is
# started from. The proof cell's are in its entry file, cell.env, sourced beside the operator's
# session.
#   SPA_CELL           the cell's name: its teardown role, task definition families, key ring prefix
#                      and Cell tag. --cell, where a script takes it, defaults to this.
#   SPA_PLATFORM_ROOT  the platform root's directory, which applies the images and holds the bucket.
#   SPA_ROOTS          every root's directory, colon-separated, in the order they are applied:
#                      write_outputs reads them in this order and teardown.sh destroys them in the
#                      reverse. A root is named by its directory's last segment.
#   SPA_OUTPUTS_FILE   the outputs document's path (contracts/infra-outputs.schema.json).
#   SPA_FIELD_MAP      the field map: which root's output answers each field of that document.
#   SPA_APP_HOST       an app's host name, with no port: the one tunnel.sh's --keepalive and
#                      verify-tunnel.sh ask when no --host is given (#1351).
#   SPA_TEARDOWN_JUDGE the cell's teardown judge, which verify-teardown.sh asks about an ARN of a
#                      type it does not know; unset or empty, there is none (#1351).
#   SPA_DEFINITIONS_DIR the app definitions directory the proof cell's seed step,
#                      tools/scripts/poc/seed.sh, publishes and adds every definition of, each from
#                      its release directory; unset or empty, it is the default seed.sh sets
#                      (#1786). It is the seed's only: the apps root reads its own
#                      definition_dirs, and the cell's entry file and variables keep the two alike.
# None of the last three is read through need_entry: each script that reads one says what it does
# when it is unset, and the last is the one entry value with a default. The proof cell's entry file
# sets one more, SPA_CERT_DOMAIN, for its own certificate script; no script here reads it (#1351).
#
# Written for the bash 3.2 that ships with macOS.
# Owner: workstream 1, AWS and IaC.

# The AWS CLI pages a terminal's output through less unless told not to.
# https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-pagination.html#cli-usage-pagination-clientside
export AWS_PAGER=""

# CDPATH empty for this cd, for the reason verify-release-immutability.sh gives (PR #130's review).
SCRIPTS_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(CDPATH='' cd -- "${SCRIPTS_DIR}/../.." && pwd -P)"
DOCUMENTS="${SCRIPTS_DIR}/cell_documents.py"

# Set by need_entry from the entry values, and empty until then.
PLATFORM_ROOT=""
OUTPUTS_FILE=""
FIELD_MAP=""
# The roots' directories, in SPA_ROOTS's order, and their names, one a line in the same order.
ROOT_DIRS=()
ROOT_NAMES=""
# The images the platform root last applied, as Terraform variables. Terraform loads *.auto.tfvars
# after terraform.tfvars, so every later plain `terraform apply` in the root passes these back and
# never moves the image (plan row 1.7: "Every other apply passes the digest already in state").
# *.tfvars is ignored by git (change request 1.5): the values carry the account id.
# https://developer.hashicorp.com/terraform/language/values/variables#variable-definition-precedence
IMAGES_TFVARS=""

# The gateway answers /readyz 200 once a registry snapshot is live, and the load balancer's health
# check follows the image (docs/plan/05-infrastructure-and-cost.md, First deployment, step 3).
READY_PATH="/readyz"

# The container names in infra/modules/cell/ecs.tf. The bastion's is the tunnel's hop (#1167): the
# one container of the bastion service's task.
GATEWAY_CONTAINER="gateway"
BASTION_CONTAINER="bastion"

note() { printf '%s: %s\n' "$PROGRAM" "$*"; }

# Did not start: a usage error, a missing tool, no Region, no credentials, a root not initialised.
refuse() {
  printf '%s: %s\n' "$PROGRAM" "$*" >&2
  exit 2
}

# Started, and stopped short of what it is for.
fail() {
  printf '%s: %s\n' "$PROGRAM" "$*" >&2
  exit 1
}

WORK=""
# The readiness wait's tunnel closes here too, so an exit or an interrupt during the wait closes it
# (close_wait_tunnel), and before the scratch directory its output lands in goes.
cell_cleanup() {
  status=$?
  close_wait_tunnel
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then
    rm -rf "$WORK"
  fi
  return "$status"
}

need_tool() {
  command -v "$1" > /dev/null 2>&1 || refuse "$1 is not on PATH. $2"
}

# An entry value's path, read from the checkout's root when it is relative.
entry_path() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$REPO_ROOT" "$1" ;;
  esac
}

# The entry values the caller reads (the header's list), each refused by name when unset or empty,
# and the paths among them resolved. Called once a script's arguments are read, before cell_start.
need_entry() {
  local name value dir rest
  for name in "$@"; do
    value="${!name:-}"
    [ -n "$value" ] ||
      refuse "${name} is not set. It is one of the cell's entry values, which have no default: set it for the cell, as the proof cell's entry file cell.env does, and export it (set -a; . <entry file>; set +a)."
    case "$name" in
      SPA_PLATFORM_ROOT)
        PLATFORM_ROOT="$(entry_path "$value")"
        IMAGES_TFVARS="${PLATFORM_ROOT}/images.auto.tfvars"
        ;;
      SPA_OUTPUTS_FILE) OUTPUTS_FILE="$(entry_path "$value")" ;;
      SPA_FIELD_MAP) FIELD_MAP="$(entry_path "$value")" ;;
      SPA_ROOTS)
        ROOT_DIRS=()
        ROOT_NAMES=""
        rest="${value}:"
        while [ -n "$rest" ]; do
          dir="${rest%%:*}"
          rest="${rest#*:}"
          # Its trailing slashes off, so that the name is the directory's own last segment.
          while [ "${dir%/}" != "$dir" ]; do dir="${dir%/}"; done
          [ -n "$dir" ] || refuse "SPA_ROOTS has an empty entry: got '${value}'. It is the roots' directories, colon-separated."
          case "
${ROOT_NAMES}" in
            *"
${dir##*/}
"*) refuse "SPA_ROOTS names two roots ${dir##*/}: a root is named by its directory's last segment, so each must differ." ;;
          esac
          ROOT_DIRS[${#ROOT_DIRS[@]}]="$(entry_path "$dir")"
          ROOT_NAMES="${ROOT_NAMES}${dir##*/}
"
        done
        ;;
      SPA_CELL) ;;
      *) refuse "need_entry: ${name} is not an entry value." ;;
    esac
  done
}

# The Region, the scratch directory and the caller. Sets REGION, WORK, OUT, ERR, ACCOUNT,
# CALLER_ROLE.
cell_start() {
  need_tool aws "brew install awscli"
  need_tool python3 "xcode-select --install"
  REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-}}"
  [ -n "$REGION" ] || refuse "no Region in AWS_REGION or AWS_DEFAULT_REGION: set AWS_REGION to the cell's Region."
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/${PROGRAM}.XXXXXX")"
  OUT="${WORK}/out"
  ERR="${WORK}/err"

  aws_call sts get-caller-identity --query '[Account, Arn]'
  [ "$OUTCOME" = "success" ] || refuse "no AWS credentials answered get-caller-identity (${OUTCOME}). Sign in as the operator, with credentials for the account the cell is in."
  ACCOUNT=""
  local caller_arn=""
  read -r ACCOUNT caller_arn < "$OUT" || true
  case "$ACCOUNT" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) ;;
    *) refuse "get-caller-identity named no 12-digit account id." ;;
  esac
  CALLER_ROLE=""
  case "$caller_arn" in
    arn:*:sts::*:assumed-role/*/*)
      CALLER_ROLE="${caller_arn#*:assumed-role/}"
      CALLER_ROLE="${CALLER_ROLE%%/*}"
      ;;
  esac
  # The teardown role deletes releases and may write nothing (ADR-0014). None of these scripts runs
  # as it; teardown.sh assumes it itself for the one thing it is for.
  case "$CALLER_ROLE" in
    spa-platform-*-teardown) refuse "the caller is a session of the teardown role ${CALLER_ROLE}. Run as the operator, with credentials for the account the cell is in (ADR-0014)." ;;
  esac
}

# The account id never reaches the output: change request 1.5 keeps account identifiers out of the
# tracked tree, and this output is pasted into tickets in a public repository (#122's rule).
#
# Nor does a client id, once a script has called redact_clients: each app's client id in the outputs
# document becomes <client-id:appId>. A container's environment, or its log line, can carry a client
# id, and the sitting of #58 put them on the terminal and into its log by tailing the log group
# directly (#208).
# A clientId may be any printable ASCII (contracts/registry.schema.json), so each value is replaced
# as text, never made into a pattern. Each line is flushed as it is written, so a followed log
# reaches a terminal or a tee as it arrives.
REDACTIONS=""

# After cell_start. Refuses, as outputs_field does, when the outputs document is missing or for
# another Region.
redact_clients() {
  [ -f "$OUTPUTS_FILE" ] || refuse "$(no_outputs)"
  REDACTIONS="${WORK}/redactions"
  documents clients "$OUTPUTS_FILE" "$REGION" > "$REDACTIONS" || refuse "$(outputs_lack clients)"
}

# What a reader of the outputs document says when it is missing, or gives no $1 for the Region: how
# the document comes to be, which is the same for every cell, rather than a cell's own script that
# writes it (#1349).
no_outputs() {
  printf '%s' "there is no $(root_name "$OUTPUTS_FILE"). It is written from the cell's roots' outputs after an apply (cell-common.sh's write_outputs): write it once the cell's roots are applied."
}

outputs_lack() {
  printf '%s' "$(root_name "$OUTPUTS_FILE") gives no $1 for ${REGION}. It is written from the cell's roots' outputs after an apply: rewrite it from the roots after their last apply."
}

redact() { printf '%s' "$1" | redact_stream; }

# ENVIRON rather than -v, which would read a backslash in a value as an escape.
# https://pubs.opengroup.org/onlinepubs/9799919799/utilities/awk.html (-v assignment, ENVIRON)
redact_stream() {
  REDACT_ACCOUNT="$ACCOUNT" REDACT_CLIENTS="$REDACTIONS" awk '
    function swap(line, term, label,    out, at) {
      out = ""
      while ((at = index(line, term)) > 0) {
        out = out substr(line, 1, at - 1) label
        line = substr(line, at + length(term))
      }
      return out line
    }
    BEGIN {
      count = 0
      file = ENVIRON["REDACT_CLIENTS"]
      if (file != "") {
        while ((getline entry < file) > 0) {
          tab = index(entry, "\t")
          count++
          labels[count] = "<client-id:" substr(entry, 1, tab - 1) ">"
          terms[count] = substr(entry, tab + 1)
        }
      }
      account = ENVIRON["REDACT_ACCOUNT"]
    }
    {
      line = $0
      for (i = 1; i <= count; i++) line = swap(line, terms[i], labels[i])
      if (account != "") line = swap(line, account, "<account>")
      print line
      fflush()
    }'
}

# redact_stream, for the right-hand side of a pipe only, where it runs in a subshell: called anywhere
# else, its trap would replace the script's own. The awk inherits the ignored signal
# (https://www.gnu.org/software/bash/manual/html_node/Signals.html). tunnel.sh's session_errors resets
# the trap first, which a process substitution needs on bash 5.3 and a pipe does not: the Ctrl-C cases
# passed without it on bash 3.2.57, 5.2.37 and 5.3.9 (#1993).
redact_through_interrupt() {
  trap '' INT
  redact_stream
}

# --- one AWS call ----------------------------------------------------------------------------------
#
# Standard output lands in $OUT, standard error in $ERR, and OUTCOME says how AWS answered:
# "success", or the error code the CLI prints in "An error occurred (<Code>) when calling the
# <Operation> operation" (`aws help return-codes`), or "no answer from AWS".
#
# SESSION says whose credentials a call carries: the operator's, from the environment the script was
# started in, or the teardown role's, which teardown.sh exports to that one call's subshell, as
# verify-release-immutability.sh does. Exported rather than written as `env NAME=value aws`, which
# would put them in a process's arguments; and the CLI reads credentials from the environment before
# any profile. https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-envvars.html
SESSION="operator"
TEARDOWN_KEY_ID=""
TEARDOWN_SECRET=""
TEARDOWN_TOKEN=""

run_aws() {
  if [ "$SESSION" = "teardown" ]; then
    (
      unset AWS_PROFILE AWS_DEFAULT_PROFILE
      AWS_ACCESS_KEY_ID="$TEARDOWN_KEY_ID"
      AWS_SECRET_ACCESS_KEY="$TEARDOWN_SECRET"
      AWS_SESSION_TOKEN="$TEARDOWN_TOKEN"
      export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
      exec aws --region "$REGION" --output text "$@"
    )
  else
    aws --region "$REGION" --output text "$@"
  fi
}

# The error code in the CLI's standard error, $ERR, or nothing.
error_code() {
  awk 'match($0, /An error occurred \([^)]*\)/) { print substr($0, RSTART + 19, RLENGTH - 20); exit }' "$ERR"
}

aws_call() {
  if run_aws "$@" > "$OUT" 2> "$ERR"; then
    OUTCOME="success"
    return 0
  fi
  OUTCOME="$(error_code)"
  [ -n "$OUTCOME" ] || OUTCOME="no answer from AWS"
  return 0
}

# One call that must succeed: on failure it says which, and stops.
aws_read() {
  local what="$1"
  shift
  aws_call "$@"
  [ "$OUTCOME" = "success" ] || fail "${what}: ${OUTCOME}"
}

# The first line of the last call's output.
printed() { awk 'NR == 1' "$OUT"; }

# --- spactl ----------------------------------------------------------------------------------------
#
# spactl is `dotnet run --project tools/spactl`, unless SPACTL names an executable to run instead (a
# published spactl, say). An operator publishes and adds apps through it (the proof cell's seed.sh
# does), and wait_for_revision waits with it.

need_spactl() {
  if [ -z "${SPACTL:-}" ]; then
    need_tool dotnet "brew install --cask dotnet-sdk@10"
  fi
}

spactl() {
  if [ -n "${SPACTL:-}" ]; then
    "$SPACTL" "$@"
  else
    dotnet run --project "${REPO_ROOT}/tools/spactl" -- "$@"
  fi
}

# spactl's own output, through the redaction, and its status kept.
spactl_shown() {
  local status=0
  spactl "$@" 2>&1 | redact_stream || status=$?
  return "$status"
}

# --- Terraform -------------------------------------------------------------------------------------

need_terraform() { need_tool terraform "brew install hashicorp/tap/terraform"; }

root_name() { printf '%s' "${1#"${REPO_ROOT}"/}"; }

# One output of a root, raw, from its state, or nothing when the root has none: never initialised,
# never applied, or destroyed. contracts/infra-outputs.schema.json says the scripts read
# outputs.json and none of them reads Terraform state, and the one exception among these four is
# teardown.sh's (change request 1.5a, decision 2; Q49 on #129, confirmed). platform-tfvars.sh calls
# it too, as a writer upstream of that document rather than a reader of it, like write_outputs below:
# it writes the platform root's inputs before that root's first apply, when outputs.json, which is
# written from all three roots, cannot exist yet (#470).
tf_output() {
  terraform -chdir="$1" output -no-color -raw "$2" 2> "$ERR" || true
}

# Terraform's own output, through the redaction: a plan names the bucket, the repositories and the
# images, and each carries the account id.
#
# Ctrl-C reaches the whole foreground group, the filter with Terraform. Terraform then finishes the
# call in hand, saves its state and releases the lock, and prints as it does
# (https://github.com/hashicorp/terraform/blob/main/internal/command/views/operation.go,
# `interrupted`); with the filter gone, that write would kill it, as it kills any Go program
# (https://pkg.go.dev/os/signal#hdr-SIGPIPE). So this filter ignores the signal and ends when
# Terraform closes the pipe (#1993), and the script's own INT trap then exits 130.
terraform_shown() {
  local status=0
  terraform "$@" 2>&1 | redact_through_interrupt || status=$?
  return "$status"
}

# --- the cell's documents --------------------------------------------------------------------------

documents() { python3 -I "$DOCUMENTS" "$@"; }

# A field of the outputs document that a script cannot run without, in the contract's names
# (contracts/infra-outputs.schema.json). The cell writes the document once its roots are applied
# (the proof cell's seed.sh does), and deploy.sh and rollback.sh rewrite it after their apply, so a
# script that reads it reads the last apply's.
outputs_field() {
  [ -f "$OUTPUTS_FILE" ] || refuse "$(no_outputs)"
  documents field "$OUTPUTS_FILE" "$1" "$REGION" || refuse "$(outputs_lack "$1")"
}

# The outputs document's ecsBastionService, the bastion service the tunnel lists for its hop, or
# nothing when the document names none (#1167): the platform root publishes it only while its
# bastion input is true, and cell_documents.py copies it only when published. After outputs_field
# has read the document, so that a missing document, or one for another Region, is refused there,
# saying how it is written, and an empty answer here means only that the field is absent.
outputs_bastion() {
  documents field "$OUTPUTS_FILE" ecsBastionService "$REGION" 2> /dev/null || true
}

# What the scripts say when the document names no bastion: how to turn it on, and which scripts
# rewrite the document after the apply. After need_entry, which sets both paths.
no_bastion() {
  printf '%s' "$(root_name "$OUTPUTS_FILE") names no ecsBastionService, so the cell has no bastion for a tunnel's hop (#1167). Set bastion = true and bastion_image in $(root_name "$PLATFORM_ROOT")/terraform.tfvars, apply that root, and rewrite the document from the roots' outputs after that apply; deploy.sh and rollback.sh rewrite it after their own applies."
}

# The outputs document, from each root's outputs, read in SPA_ROOTS's order, and the field map,
# which says which root and output answers each field. After every apply. The caller has called
# need_entry for SPA_ROOTS, SPA_FIELD_MAP and SPA_OUTPUTS_FILE.
write_outputs() {
  local dir name pairs="" index=0
  set --
  for dir in "${ROOT_DIRS[@]}"; do
    name="${dir##*/}"
    index=$((index + 1))
    terraform -chdir="$dir" output -no-color -json > "${WORK}/root-${index}.json" 2> "$ERR" ||
      refuse "could not read the ${name} root's outputs. Run terraform init -backend-config=backend.hcl in $(root_name "$dir")."
    set -- "$@" "$name" "${WORK}/root-${index}.json"
    pairs="${pairs:+${pairs}, }${name}"
  done
  documents outputs "$REGION" "$FIELD_MAP" "$OUTPUTS_FILE" "$@" || fail "could not write $(root_name "$OUTPUTS_FILE")."
  note "wrote $(root_name "$OUTPUTS_FILE") from the roots' outputs, in order: ${pairs}"
}

# The service's current task definition: sets TASK_DEFINITION (its ARN) and TARGET_GROUP.
read_service() {
  aws_read "the service ${SERVICE} in ${CLUSTER}" ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
    --query 'services[0].[taskDefinition, loadBalancers[0].targetGroupArn]'
  TASK_DEFINITION=""
  TARGET_GROUP=""
  IFS="$(printf '\t')" read -r TASK_DEFINITION TARGET_GROUP < "$OUT" || true
  case "$TASK_DEFINITION" in
    arn:*:task-definition/*:*) ;;
    *) fail "the service ${SERVICE} in ${CLUSTER} has no task definition. Is the platform root applied?" ;;
  esac
}

# The task definition's family:revision, which names it without the account.
revision_of() { printf '%s' "${1##*/}"; }

# One container's image in a task definition, or "None".
image_in() {
  aws_read "the task definition $(revision_of "$1")" ecs describe-task-definition --task-definition "$1" \
    --query "taskDefinition.containerDefinitions[?name=='$2'] | [0].image"
  printed
}

# The platform configuration the gateway runs with, in contracts/platform-config.schema.json's JSON
# form, read back from its container's environment in the service's task definition: that is what
# bounds the registry at run time, so it is what spactl bounds it with here. Writes
# $WORK/platform-config.json; sets REGISTRY_BUCKET and REGISTRY_KEY.
read_platform_config() {
  aws_read "the environment of task definition $(revision_of "$TASK_DEFINITION")" \
    ecs describe-task-definition --task-definition "$TASK_DEFINITION" \
    --query "taskDefinition.containerDefinitions[?name=='${GATEWAY_CONTAINER}'] | [0].environment[].[name, value]"
  cat "$OUT" > "${WORK}/environment.tsv"
  documents config "${WORK}/environment.tsv" "${REPO_ROOT}/contracts/platform-config.schema.json" \
    > "${WORK}/platform-config.json" || fail "the gateway container's environment is not a platform configuration."
  REGISTRY_BUCKET="$(awk -F '\t' '$1 == "Registry__Bucket" { print $2 }' "${WORK}/environment.tsv")"
  REGISTRY_KEY="$(awk -F '\t' '$1 == "Registry__Key" { print $2 }' "${WORK}/environment.tsv")"
}

# --- build and push --------------------------------------------------------------------------------
#
# deploy.sh's build of the gateway, and any other image a cell builds beside it, the same way: one
# copy, so that no two builds differ in their platform, their attestations or their pull (#1349).

# A tag of this run's own: the repositories' tags are immutable (infra/modules/cell/storage.tf), so a
# second push of a tag is refused, and a tag can never name two images.
push_tag() { printf '%s-%s' "$(date -u +%Y%m%dT%H%M%SZ)" "$$"; }

# Docker logged in to the registry that holds the repository $1. The password goes from the AWS CLI
# to Docker on a pipe and never into an argument, a file or the output.
# https://docs.aws.amazon.com/AmazonECR/latest/userguide/registry_auth.html
ecr_login() {
  aws --region "$REGION" ecr get-login-password 2> "$ERR" |
    docker login --username AWS --password-stdin "${1%%/*}" 2>&1 | redact_stream ||
    fail "could not log Docker in to the cell's registry."
}

# $1 the Dockerfile, from the repository root, $2 the repository URI, $3 the run's tag. Builds for
# ARM64, the task's platform (ecs.tf's runtime_platform), with the SBOM and provenance attestations
# (deploy.sh's header, step 2; #779), pushes, and prints the image by digest,
# repository@sha256:<hex>, the digest ECR names for the tag. With the attestations that is the image
# index's, and that is the one applied; wait_and_assert reads the index back to know its linux/arm64
# image. https://docs.docker.com/build/metadata/attestations/#creating-attestations
build_and_push() {
  local dockerfile="$1" repository="$2" tag="$3" name="${2#*/}"
  note "building ${dockerfile} for linux/arm64 as $(redact "${repository}:${tag}")" >&2
  docker_build "$dockerfile" "${repository}:${tag}" >&2 ||
    fail "building ${dockerfile} failed."
  aws_read "the digest of ${name}:${tag}" ecr describe-images --repository-name "$name" \
    --image-ids "imageTag=${tag}" --query 'imageDetails[0].imageDigest'
  local digest
  digest="$(printed)"
  case "$digest" in
    sha256:[0-9a-f]*) ;;
    *) fail "ECR named no digest for ${name}:${tag}." ;;
  esac
  printf '%s@%s' "$repository" "$digest"
}

# The three build arguments both Dockerfiles turn into the image's org.opencontainers.image labels,
# each `unset` when it cannot be known (#1767; #1585 Q2 and Q6). The image then names the commit and
# release it came from, which the gateway reports once it reads them.
#
# The checkout's origin URL without any userinfo@, so a token in the URL never reaches a label: from
# a URL's authority (RFC 3986, section 3.2), and from git's scp-like user@host:path form; unset
# outside git or with no origin, git absent among them: a command not found fails as git outside a
# repository does. The configured URL, before any insteadOf rewrite.
build_source() {
  local url scheme rest authority head
  if ! url="$(git -C "$REPO_ROOT" config --get remote.origin.url 2> /dev/null)" || [ -z "$url" ]; then
    printf 'unset'
    return 0
  fi
  case "$url" in
    *://*)
      scheme="${url%%://*}"
      rest="${url#*://}"
      authority="${rest%%/*}"
      url="${scheme}://${authority##*@}${rest#"$authority"}"
      ;;
    *)
      # git's scp-like syntax is the one whose first colon comes before any slash: "This syntax is
      # only recognized if there are no slashes before the first colon"
      # (https://git-scm.com/docs/git-clone#_git_urls). Any other string is a local path.
      head="${url%%:*}"
      case "$head" in
        "$url" | */*) ;;
        *) url="${head##*@}:${url#*:}" ;;
      esac
      ;;
  esac
  printf '%s' "$url"
}

# HEAD's whole commit, with -dirty when a tracked file differs from it, staged or not (an untracked
# file does not count); unset outside git, or without it. A dirty tree never fails the build: the
# label says so.
build_revision() {
  local commit
  if ! commit="$(git -C "$REPO_ROOT" rev-parse --verify --quiet 'HEAD^{commit}' 2> /dev/null)"; then
    printf 'unset'
    return 0
  fi
  # --quiet implies --exit-code, so the exit status is 0 only for no difference
  # (https://git-scm.com/docs/git-diff#Documentation/git-diff.txt---exit-code). Any answer but "no
  # difference" is taken as one: the label never claims a clean tree it did not see.
  git -C "$REPO_ROOT" diff --quiet HEAD -- > /dev/null 2>&1 || commit="${commit}-dirty"
  printf '%s' "$commit"
}

# The image image-pins.env names $1, <repository>:<tag>@sha256:<64 hex>. Returns 1, saying why and
# printing no image, unless the file holds $1 exactly once and in that form, so no caller goes on to
# a floating tag or an empty reference (#2087).
image_pin() {
  local file="${SCRIPTS_DIR}/image-pins.env" line="" value="" count=0
  local form='^[a-z0-9.-]+(/[a-z0-9._-]+)+:[A-Za-z0-9_][A-Za-z0-9._-]*@sha256:[0-9a-f]{64}$'
  if [ ! -r "$file" ]; then
    printf '%s: there is no readable %s, which pins %s.\n' "$PROGRAM" "$(root_name "$file")" "$1" >&2
    return 1
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      "$1="*)
        value="${line#*=}"
        count=$((count + 1))
        ;;
    esac
  done < "$file"
  if [ "$count" -ne 1 ] || ! [[ "$value" =~ $form ]]; then
    printf '%s: %s does not name %s once as <repository>:<tag>@sha256:<64 lowercase hex>.\n' \
      "$PROGRAM" "$(root_name "$file")" "$1" >&2
    return 1
  fi
  printf '%s' "$value"
}

# Docker's own output, through the redaction: it names the repository, which carries the account.
# VERSION is the operator's SPA_BUILD_VERSION and never a tag on HEAD: a gate tag such as
# g6-continuity names a gate, not a release (#1767). The SBOM's generator is named by digest, where
# --sbom=true runs BuildKit's floating default (#2087):
# https://docs.docker.com/build/metadata/attestations/sbom/
docker_build() {
  local status=0 source revision generator
  generator="$(image_pin SBOM_GENERATOR_IMAGE)" || return 1
  source="$(build_source)"
  revision="$(build_revision)"
  docker buildx build --pull --platform linux/arm64 \
    --attest "type=sbom,generator=${generator}" --provenance=mode=max \
    --build-arg "SOURCE=${source}" --build-arg "REVISION=${revision}" \
    --build-arg "VERSION=${SPA_BUILD_VERSION:-unset}" \
    --file "${REPO_ROOT}/$1" --tag "$2" --push "$REPO_ROOT" 2>&1 | redact_stream || status=$?
  return "$status"
}

# --- the images kept -------------------------------------------------------------------------------
#
# The cell's repositories expire images by count (infra/modules/cell/storage.tf). An image that has
# been in service gets a second tag under this prefix, that file's served_tag_prefix, whose rule keeps
# it whatever is pushed after it (#1994). deploy_tests.py holds the two names equal.
SERVED_TAG_PREFIX="served-"

# The image $1's manifest, repository@sha256:<hex>, in $OUT as ECR holds it: "None" when the
# repository holds no such image, which is a failure in the answer and not an error.
# https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_BatchGetImage.html
read_manifest() {
  local repository="${1%@*}"
  aws_call ecr batch-get-image --repository-name "${repository#*/}" --image-ids "imageDigest=${1##*@}" \
    --accepted-media-types application/vnd.oci.image.index.v1+json \
    application/vnd.docker.distribution.manifest.list.v2+json application/vnd.oci.image.manifest.v1+json \
    application/vnd.docker.distribution.manifest.v2+json \
    --query 'images[0].imageManifest'
}

# The reserved tag of the image $1, repository@sha256:<hex>: the prefix and the digest's hex, since a
# tag names one image for ever there.
served_tag() { printf '%s' "${SERVED_TAG_PREFIX}${1##*@sha256:}"; }

# Asks the repository for the image $1's reserved tag. OUTCOME is "success" when the image has it,
# ImageNotFoundException when it does not, and anything else is no answer.
#
# deploy.sh gives the tag to an image that passed every check, and to one whose rollout completed
# before a later check failed. So it says that the image completed service, never that it passed.
read_served_tag() {
  local repository="${1%@*}"
  aws_call ecr describe-images --repository-name "${repository#*/}" --image-ids "imageTag=$(served_tag "$1")" \
    --query 'imageDetails[0].imageDigest'
}

# Gives the image $1, repository@sha256:<hex>, its reserved tag, unless it has it. Returns 1 when it
# could not, with OUTCOME saying why: ImageNotFoundException when the repository no longer holds the
# image.
#
# Putting an image's own manifest back under another tag adds the tag, with no pull and no push:
# https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-retag.html. --image-digest makes ECR
# refuse a manifest that is not that image's, rather than store it as another image:
# https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_PutImage.html#API_PutImage_Errors
tag_served() {
  local image="$1" repository="${1%@*}" digest="${1##*@}" tag manifest
  tag="$(served_tag "$image")"
  read_served_tag "$image"
  case "$OUTCOME" in
    success) return 0 ;;
    ImageNotFoundException) ;;
    *) return 1 ;;
  esac
  read_manifest "$image"
  [ "$OUTCOME" = "success" ] || return 1
  if [ "$(printed)" = "None" ]; then
    OUTCOME="ImageNotFoundException"
    return 1
  fi
  # The manifest byte for byte, since the digest is of its bytes: less the one newline the CLI ends
  # its text with, and with any of its own, which $(...) alone would drop.
  manifest="$(cat "$OUT" && printf x)"
  manifest="${manifest%x}"
  manifest="${manifest%$'\n'}"
  aws_call ecr put-image --repository-name "${repository#*/}" --image-tag "$tag" --image-digest "$digest" \
    --image-manifest "$manifest" --query 'image.imageId.imageDigest'
  [ "$OUTCOME" = "success" ] || return 1
  note "tagged ${digest} as an image that has been in service"
}

# Before a push: the gateway image in service gets its reserved tag when it has none, so that a cell
# deployed before #1994, one rolled back to such an image, and one whose last deploy.sh stopped between
# the apply and its own tag, are all covered. $1 the gateway's repository.
#
# In service means a deployment whose rollout completed, never the service's task definition alone:
# while a failing deployment is under way that is the new image, which has passed nothing, and the
# tasks that serve are the completed deployment's it replaces.
# https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Deployment.html (rolloutState, status)
tag_images_in_service() {
  local repository="$1" definitions definition image
  aws_read "the deployments of ${SERVICE}" ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
    --query 'services[0].deployments[?rolloutState==`COMPLETED`].taskDefinition'
  definitions="$(tr '\t' '\n' < "$OUT")"
  [ -n "$definitions" ] || note "no deployment of ${SERVICE} has completed, so no image is in service to keep"
  for definition in $definitions; do
    image="$(image_in "$definition" "$GATEWAY_CONTAINER")" || exit 1
    # The sample image is in no repository of the cell's, so nothing here expires it.
    case "$image" in
      "${repository}"@sha256:*) ;;
      *) continue ;;
    esac
    tag_served "$image" && continue
    # Not a reason to stop: no later task can pull that image, and a new deployment is the way out.
    [ "$OUTCOME" = "ImageNotFoundException" ] ||
      fail "could not tag the image in service, ${image##*@}, to keep it: ${OUTCOME}. Nothing was built: enough pushes without that tag expire the image."
    note "the gateway repository no longer holds ${image##*@}, the image in service: a replacement task cannot start until this deployment replaces it"
  done
}

# --- apply, wait, assert ---------------------------------------------------------------------------

# Plan and apply the platform root with the gateway's image and health path, then record them for
# every later apply. $1 the gateway image. It passes no other container's image: an image a cell runs
# beside the gateway stays at what the root's own tfvars hold (#1349). The gateway runs on its
# read-only root, gateway_writable_root = false: true is the sample image's alone, which a cell's
# first apply sets in terraform.tfvars (#1380), and the module refuses it beside /readyz.
apply_images() {
  local gateway="$1" plan="${WORK}/platform.tfplan"
  note "planning $(root_name "$PLATFORM_ROOT") with the gateway at $(redact "$gateway")"
  # The plan file holds the values the apply will write, so it stays in the scratch directory and
  # never in the tree (change request 1.1).
  terraform_shown -chdir="$PLATFORM_ROOT" plan -input=false -no-color -out="$plan" \
    -var "gateway_image=${gateway}" -var "health_check_path=${READY_PATH}" \
    -var "gateway_writable_root=false" ||
    fail "the platform root's plan failed; nothing was applied."
  terraform_shown -chdir="$PLATFORM_ROOT" apply -input=false -no-color "$plan" ||
    fail "the platform root's apply failed. Read its output above; $(root_name "$IMAGES_TFVARS") is unchanged."
  # Only after the apply: these are now the values in state, and the next apply passes them back.
  {
    printf '# Written by tools/scripts/%s.sh after its apply. Every later apply of this root passes\n' "$PROGRAM"
    printf '# these back, so it never moves the image (plan row 1.7). teardown.sh removes this file.\n'
    printf 'gateway_image     = "%s"\n' "$gateway"
    printf 'health_check_path = "%s"\n' "$READY_PATH"
    printf 'gateway_writable_root = false\n'
  } > "$IMAGES_TFVARS"
  note "recorded the applied images in $(root_name "$IMAGES_TFVARS")"
  # The infrastructure outputs are written after every apply (contracts/infra-outputs.schema.json),
  # whatever the wait and the assertions find next.
  write_outputs
}

# How wait_and_assert reads the primary deployment's rollout after the waiter: at most this many
# reads, this many seconds apart (#467).
ROLLOUT_READS=40
ROLLOUT_POLL_SECONDS=15

# The digests a running container of the image $1, repository@sha256:<hex>, can report, one a line,
# read from the manifest ECR holds for it. deploy.sh's build attaches BuildKit's SBOM and provenance
# attestations (#779, answer 3), so its tag names an image index, which holds the linux/arm64 image
# and an attestation manifest for it; a build from before #783, which rollback.sh can go back to, is
# one image manifest. Whether ECS reports an index's digest for the container or its image's is what
# #788 observes on a cell, so for an index both are taken, and nothing else: never the attestation
# manifest, which is no image a container runs (cell_documents.py digests).
# https://docs.docker.com/build/metadata/attestations/attestation-storage/
# linux/arm64 is the task's platform (infra/modules/cell/ecs.tf's runtime_platform).
image_digests() {
  local image="$1"
  read_manifest "$image"
  [ "$OUTCOME" = "success" ] || fail "the manifest of $(redact "$image"): ${OUTCOME}"
  documents digests "$OUT" "${image##*@}" linux/arm64 ||
    fail "the gateway image $(redact "$image") is not one image for linux/arm64."
}

# Wait for a steady service, then assert that what runs is what was applied: $1 the gateway image
# by digest, repository@sha256:<hex>.
wait_and_assert() {
  local gateway="$1" digest="${1##*@}"
  note "waiting for ${SERVICE} in ${CLUSTER} to be stable"
  # services-stable polls every 15 seconds, 40 times, and exits 255 when it gives up.
  # https://awscli.amazonaws.com/v2/documentation/api/latest/reference/ecs/wait/services-stable.html
  aws_call ecs wait services-stable --cluster "$CLUSTER" --services "$SERVICE"
  # A waiter that gives up prints "Waiter ServicesStable failed: Max attempts exceeded" and no error
  # code, so the reason is named here rather than read from the CLI.
  [ "$OUTCOME" = "success" ] ||
    fail "${SERVICE} did not become stable within the waiter's ten minutes. The circuit breaker may be rolling it back: read the service's events."

  # Stable is not deployed: the circuit breaker rolls a failed deployment back to the previous task
  # definition, and the service is then stable on that one. The primary deployment has to be the
  # applied task definition, completed.
  # https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html
  #
  # The waiter succeeds on one deployment with its running count at the desired count, and does not
  # read the primary's rolloutState, which can still be IN_PROGRESS when it returns: one read then
  # failed a deployment that completed a minute later (#467).
  # https://awscli.amazonaws.com/v2/documentation/api/latest/reference/ecs/wait/services-stable.html
  # So it is read again, every
  # ROLLOUT_POLL_SECONDS, until it is COMPLETED or FAILED, at most ROLLOUT_READS times: 40 reads 15
  # seconds apart, the waiter's own cadence, span 585 seconds, within its ten minutes. Every other
  # value fails at once. Everything after this loop reads the service as the last read found it.
  # https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Deployment.html (rolloutState)
  local definition="" rollout="" count="" group="" reads=0
  while :; do
    aws_read "the service ${SERVICE}" ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
      --query 'services[0].[taskDefinition, deployments[?status==`PRIMARY`] | [0].rolloutState, length(deployments), loadBalancers[0].targetGroupArn]'
    IFS="$(printf '\t')" read -r definition rollout count group < "$OUT" || true
    reads=$((reads + 1))
    if [ "$rollout" != "IN_PROGRESS" ] || [ "$reads" -ge "$ROLLOUT_READS" ]; then break; fi
    sleep "$ROLLOUT_POLL_SECONDS"
  done
  if [ "$rollout" = "IN_PROGRESS" ]; then
    fail "the primary deployment's rollout is IN_PROGRESS, not COMPLETED, after ${reads} reads ${ROLLOUT_POLL_SECONDS} seconds apart. Read the service's events: it may yet complete, or the circuit breaker may roll it back."
  fi
  [ "$rollout" = "COMPLETED" ] || fail "the primary deployment's rollout is ${rollout}, not COMPLETED."
  [ "$count" = "1" ] || fail "${SERVICE} has ${count} deployments; the previous one has not drained."

  local placed
  placed="$(image_in "$definition" "$GATEWAY_CONTAINER")" || exit 1
  [ "$placed" = "$gateway" ] ||
    fail "the service runs task definition $(revision_of "$definition"), whose gateway image is $(redact "$placed"), not the one applied. The circuit breaker rolled it back, or another apply ran."

  # What a running gateway container may report for the applied image: its digest, and for an image
  # index the linux/arm64 image in it (image_digests, #783). Spaces around each, for the match below.
  local accepted
  accepted="$(image_digests "$gateway")" || exit 1
  accepted=" $(printf '%s' "$accepted" | tr '\n' ' ') "

  # Every running task's gateway container, by the digest ECS resolved when it started it, and the
  # task's private address, which is its target's id: the task runs in awsvpc mode and the target
  # group's target type is ip (infra/modules/cell/ecs.tf, alb.tf), whose target id is the address.
  # https://docs.aws.amazon.com/elasticloadbalancing/latest/APIReference/API_TargetDescription.html
  # https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Container.html (imageDigest,
  # networkInterfaces)
  aws_read "the running tasks of ${SERVICE}" ecs list-tasks --cluster "$CLUSTER" --service-name "$SERVICE" \
    --desired-status RUNNING --query taskArns
  # shellcheck disable=SC2046
  set -- $(tr '\t' ' ' < "$OUT")
  [ "$#" -gt 0 ] || fail "${SERVICE} is stable with no running task."
  aws_read "the tasks of ${SERVICE}" ecs describe-tasks --cluster "$CLUSTER" --tasks "$@" \
    --query "tasks[].[taskArn, lastStatus, taskDefinitionArn, containers[?name=='${GATEWAY_CONTAINER}'] | [0].imageDigest, containers[?name=='${GATEWAY_CONTAINER}'] | [0].networkInterfaces[0].privateIpv4Address]"
  local arn status task_definition running address matched wrong="" addresses=""
  while IFS="$(printf '\t')" read -r arn status task_definition running address; do
    [ -n "$arn" ] || continue
    addresses="${addresses} ${arn##*/}=${address}"
    case "$accepted" in
      *" ${running} "*) matched=1 ;;
      *) matched=0 ;;
    esac
    if [ "$status" != "RUNNING" ] || [ "$task_definition" != "$definition" ] || [ "$matched" != 1 ]; then
      wrong="${wrong}  task ${arn##*/}: ${status}, $(revision_of "$task_definition"), gateway digest ${running}"$'\n'
    fi
  done < "$OUT"
  if [ -n "$wrong" ]; then
    printf '%s: a running task is not the applied gateway %s:\n%s' "$PROGRAM" "$digest" "$wrong" >&2
    exit 1
  fi

  # The target is healthy on /readyz, which answers 200 only once a registry snapshot is live
  # (contracts/pipeline.md): this is the "gateway build that answers /readyz" of the row's done-when.
  aws_read "the target group's health check" elbv2 describe-target-groups --target-group-arns "$group" \
    --query 'TargetGroups[0].HealthCheckPath'
  [ "$(printed)" = "$READY_PATH" ] || fail "the target group checks $(printed), not ${READY_PATH}."
  aws_read "the target group's targets" elbv2 describe-target-health --target-group-arn "$group" \
    --query 'TargetHealthDescriptions[].[Target.Id, TargetHealth.State]'
  # Every target healthy or draining, and nothing else: a list of the bad states would pass one it
  # left out. TargetHealth's State is initial, healthy, unhealthy, unhealthy.draining, unused,
  # draining or unavailable, and draining means the target is being deregistered:
  # https://docs.aws.amazon.com/elasticloadbalancing/latest/APIReference/API_TargetHealth.html
  # A stable service still lists the previous task's target as draining for the group's
  # deregistration delay, and on the first deployment that task, the sample image, also fails the
  # new /readyz check meanwhile; deploy.sh exited 1 on exactly that in the sitting of #58 (#207).
  # unhealthy.draining is not draining and still fails. A draining target is tolerated only as a
  # task that is going away: each running task's own target has to be healthy, below.
  local id state states="" healthy=" "
  while IFS="$(printf '\t')" read -r id state; do
    [ -n "$id" ] || continue
    states="${states} ${state}"
    if [ "$state" = "healthy" ]; then healthy="${healthy}${id} "; fi
  done < "$OUT"
  states="$(printf '%s' "$states" | awk '{$1 = $1; print}')"
  [ -n "$states" ] || fail "the target group has no target."
  # Word splitting on purpose: one state per word, and no state holds a space.
  # shellcheck disable=SC2086
  for state in $states; do
    case "$state" in
      healthy | draining) ;;
      *) fail "the target group's targets are: ${states}." ;;
    esac
  done
  # Each running task, all of them the applied gateway by the checks above, has its own target
  # healthy on the ready path: a healthy target that is no running task's does not stand in for it.
  local entry task found
  for entry in $addresses; do
    task="${entry%%=*}" address="${entry#*=}"
    case "$healthy" in
      *" ${address} "*) ;;
      *)
        state="not registered"
        while IFS="$(printf '\t')" read -r id found; do
          [ "$id" = "$address" ] && state="$found"
        done < "$OUT"
        fail "task ${task}'s target ${address} is not healthy on ${READY_PATH}: ${state}."
        ;;
    esac
  done

  # The image every reader of the outputs document is told runs, which apply_images rewrote from
  # the platform root's gateway_image output.
  local recorded
  recorded="$(outputs_field gatewayImage)"
  [ "$recorded" = "$gateway" ] || fail "the outputs document's gatewayImage is $(redact "$recorded"), not the image applied."
  note "steady: task definition $(revision_of "$definition") runs gateway ${digest}, healthy on ${READY_PATH}"
}

# --- convergence -----------------------------------------------------------------------------------

# Wait until every running task of $SERVICE in $CLUSTER has answered /readyz at revision $1 or later,
# read through a tunnel the wait opens itself, at the app host $3, or through the gateway origin $2
# when the caller names one. Change request P2-5, decision 6 (#309): the load balancer hands each
# read to the task it picks, so one answer at N says only that one task is at N.
#
# The tasks are the service's RUNNING ones, each named by its task id, the last segment of its ARN
# and never the ARN, which carries the account id and the Region (P2-5, decision 1). spactl wait
# reads through the one origin until each id has answered at $1 or later, and times out naming each
# one still behind or never answered: a task the load balancer never picks fails the wait rather
# than passing it. A task that starts during the wait is not listed and is not waited for; it reads
# the registry when it starts.
#
# It knows nothing of ECS states. A task ECS is stopping has desired status STOPPED and leaves the
# list, and a draining target receives no new requests, so neither is read here (P2-5, decision 6;
# desiredStatus in https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ListTasks.html,
# deregistration delay in https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html#deregistration-delay).
# The 2-second poll and the 5-minute deadline are spactl's own.
#
# deploy.sh is its first caller. The ALB is internal, so from a workstation /readyz is read through
# a Session Manager port forward, and the wait opens a tunnel of its own: tools/scripts/tunnel.sh,
# started in the background on a free local port the system picks from its ephemeral range, which
# 8443 lies below, and never one a socket holds, so an operator's tunnel is left alone. Its hop is
# the cell's bastion task (#1167), never a task of the deployment it waits on. The wait runs after
# the apply, whose outputs apply_images wrote to the document, so a document that then names no
# bastion fails the wait before any tunnel opens, naming bastion = true and --url. The origin is
# https://$3:<that port>, where $3 is a host name the caller took from the live registry (deploy.sh
# takes its first app's, without the port the registry carries, #1351), on the loopback address by
# the operator's hosts-file line, and the gateway answers /readyz on any host (contracts/pipeline.md,
# UsePlatformHealth). The wait closes it when the wait ends, pass or fail,
# and cell_cleanup closes it on an exit or an interrupt before then. Until #1008 the wait read through
# an operator's tunnel, which had to be started by hand, through a task of the new deployment,
# between the steady line and the end of the wait; sitting D missed that window, and deploy.sh exited
# 1 after a healthy, steady deployment (#242).
wait_for_revision() {
  local revision="$1" origin="${2:-}" host="${3:-}" arn ids="" status=0
  aws_read "the running tasks of ${SERVICE}" ecs list-tasks --cluster "$CLUSTER" --service-name "$SERVICE" \
    --desired-status RUNNING --query taskArns
  # Word splitting on purpose: --output text prints a list's strings tab-separated, a line for each
  # page the CLI fetched, and no ARN holds a space or a glob character.
  # https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-output-format.html#text-output
  for arn in $(tr '\t' ' ' < "$OUT"); do
    ids="${ids:+${ids},}${arn##*/}"
  done
  [ -n "$ids" ] || fail "${SERVICE} has no running task to wait for."
  if [ -z "$origin" ]; then
    [ -n "$(outputs_bastion)" ] || fail "$(no_bastion) Or pass --url with an origin this workstation already reaches, and the wait opens no tunnel."
    [ -n "$host" ] || fail "wait_for_revision: no host to read through."
    open_wait_tunnel
    origin="https://${host}:${WAIT_TUNNEL_PORT}"
  fi
  note "waiting through ${origin} until each running task reports revision ${revision} or later: ${ids}"
  spactl wait --url "$origin" --revision "$revision" --instances "$ids" > "$OUT" 2> "$ERR" || status=$?
  close_wait_tunnel
  redact_stream < "$OUT"
  if [ "$status" -ne 0 ]; then
    redact_stream < "$ERR" >&2
    fail "not every running task of ${SERVICE} reports revision ${revision} through ${origin}."
  fi
}

# --- the wait's own tunnel -------------------------------------------------------------------------

# The tunnel's process: tunnel.sh, which becomes the CLI's `ssm start-session` by exec, and the
# Session Manager plugin the CLI starts as its child. Empty while none is open.
WAIT_TUNNEL_PID=""
WAIT_TUNNEL_PORT=""
# How long the tunnel has to start listening, in seconds of bash's own clock (SECONDS) rather than a
# count of polls, so a case that stubs sleep does not run the bound out at once. SPA_WAIT_TUNNEL_SECONDS
# sets another, which deploy_tests.py does to reach the bound in a case's time.
WAIT_TUNNEL_SECONDS="${SPA_WAIT_TUNNEL_SECONDS:-60}"

# A local port no socket holds now: bind's port 0 asks the system for an ephemeral one
# (https://man7.org/linux/man-pages/man7/ip.7.html, ip_local_port_range; on macOS the range is
# net.inet.ip.portrange.first to .last, 49152 to 65535 by default). The socket closes before
# tunnel.sh binds it, and tunnel.sh refuses a port that something took in between.
free_port() {
  python3 -I -c 'import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])'
}

# Starts tunnel.sh in the background and returns once its local port, WAIT_TUNNEL_PORT, accepts a
# connection. A tunnel.sh that exits first (no task a session can reach, StartSession refused, the
# port taken in between), or a port still closed after WAIT_TUNNEL_SECONDS, fails, each saying which,
# with tunnel.sh's own lines, which name an AWS error by its code alone.
#
# `set -m` puts the background job in a process group of its own, whose id is its pid, so
# close_wait_tunnel ends the CLI and the plugin together: the CLI's child would hold the port after
# the CLI alone had gone. It is on only for that one command, and the group also keeps a Ctrl-C at
# the terminal, which goes to the foreground group, from reaching the tunnel before cell_cleanup
# closes it. https://www.gnu.org/software/bash/manual/html_node/Job-Control-Basics.html
# Run by $BASH, the shell running this script, rather than by its shebang.
open_wait_tunnel() {
  local port deadline ended=0
  port="$(free_port)" || fail "could not find a free local port for the wait's tunnel."
  note "opening a tunnel of the wait's own on local port ${port} (tools/scripts/tunnel.sh); it closes when the wait ends"
  WAIT_TUNNEL_PORT="$port"
  set -m
  "$BASH" "${SCRIPTS_DIR}/tunnel.sh" --local-port "$port" < /dev/null > "${WORK}/tunnel.out" 2> "${WORK}/tunnel.err" &
  WAIT_TUNNEL_PID=$!
  set +m
  deadline=$((SECONDS + WAIT_TUNNEL_SECONDS))
  # bash's /dev/tcp connects, as tunnel.sh's own check of the port does.
  # https://www.gnu.org/software/bash/manual/html_node/Redirections.html
  while ! (exec 3<> "/dev/tcp/127.0.0.1/${port}") 2> /dev/null; do
    if ! kill -0 "$WAIT_TUNNEL_PID" 2> /dev/null; then
      wait "$WAIT_TUNNEL_PID" 2> /dev/null || ended=$?
      close_wait_tunnel
      redact_stream < "${WORK}/tunnel.err" >&2
      fail "the wait's tunnel ended before it opened: tools/scripts/tunnel.sh exited ${ended}, and its lines are above."
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      close_wait_tunnel
      redact_stream < "${WORK}/tunnel.err" >&2
      fail "the wait's tunnel did not open on local port ${port} within ${WAIT_TUNNEL_SECONDS} seconds; tools/scripts/tunnel.sh's lines are above."
    fi
    sleep 1
  done
}

# Ends the tunnel's process group and reaps it; nothing when none is open. The signal is TERM, kill's
# default, sent to the group, so the CLI and the plugin each receive it and the plugin is not left
# holding the port as an orphan. Whether the real pair closes on it is sitting evidence, not a
# companion's: the companion's plugin is a double (deploy_tests.py). The closing line is lost on a
# Ctrl-C during spactl's read: bash runs the trap when the command it waited on returns, still inside
# that call's redirection to $OUT (https://www.gnu.org/software/bash/manual/html_node/Signals.html).
close_wait_tunnel() {
  [ -n "$WAIT_TUNNEL_PID" ] || return 0
  # The process alone when there is no such group, so the wait below never waits on a live one.
  kill -TERM -- "-${WAIT_TUNNEL_PID}" 2> /dev/null || kill -TERM "$WAIT_TUNNEL_PID" 2> /dev/null || true
  wait "$WAIT_TUNNEL_PID" 2> /dev/null || true
  WAIT_TUNNEL_PID=""
  note "closed the wait's tunnel on local port ${WAIT_TUNNEL_PORT}"
}
