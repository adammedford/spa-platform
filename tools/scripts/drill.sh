#!/usr/bin/env bash
#
# drill.sh -- run the compromise drill (P-08) once: from the operator's own session, launch one task
# under cell A's gateway task role in cell A's gateway's network position, let it make eight
# attempts on cell B and two harmless writes, each beside a control on cell A, wait for it to stop,
# and write the evidence into a local bundle.
#
# "The compromise drill" (#1246) decided it whole: https://github.com/adammedford/spa-platform/issues/1246#issuecomment-6930201443.
# "Write the P2-8 spec" (#1250) Q3, Q14 and Q15 added its preflight and two exclusions:
# https://github.com/adammedford/spa-platform/issues/1250#issuecomment-7138641630.
#
#   tools/scripts/drill.sh --from <cell A's entry file> --to <cell B's entry file> --bundle <new directory>
#
# The two cells are named by their entry files (cell-common.sh's header says what each holds),
# each read for SPA_CELL, SPA_CERT_DOMAIN and SPA_OUTPUTS_FILE, so the script holds no cell's name
# or path. The drill runs one way, from --from into --to (#1246 Q12).
#
# What it proves about the gateway: that the gateway's own task role, from the gateway's own network
# position, is refused at every cross-cell path it holds at home. The attempts are
# tools/scripts/drill-task.sh, whose text is the drill task definition's command (#1246 Q3); that
# file's header lists them and the pass, fail and void rule (#1246 Q14).
#
# The launch (#1246 Q5). No launcher role: the operator's session launches it, and the gateway's
# role holds no ecs: or iam: action, so the thing under test could not launch its own drill. The
# network position is copied: the gateway service's subnets, security groups and public-address
# setting, read with `ecs describe-services` and passed to one RunTask, with ECS Exec off and no role
# override. The task definition is cell A's drill family, spa-platform-<cell A>-drill, which the cell
# module declares behind its drill input (the ticket "The drill's task definition, off by default").
# Both cells' names arrive as environment overrides: from each outputs document the bucket, the load
# balancer's name, the identity provider's domain, a client id and its secret's parameter; from the
# cell's name the ring prefix and the session table; from the operator's own reads one existing ring
# parameter's name and key id per cell (ssm:DescribeParameters) and each cell's address range
# (ec2:DescribeVpcs on the Cell tag); and from cell A's task role's policy, whether its kms: grant
# carries a kms:ViaService condition, which decides the ring key's control (#1246 Q7).
#
# The preflight. It refuses, exit 2, before any launch call, when:
#   - cell A and cell B are the same cell, or either outputs document names a cell other than the
#     one its entry file names (#1246 Q5);
#   - the two cells' address ranges overlap, or their certificate domains are equal (#1250 Q3);
#   - the two cells' host-suffix lists share a suffix, or their accepted data classification lists
#     share a level, each read from that cell's gateway task definition, where cell-common.sh's
#     read_platform_config reads the policy (#1250 Q3); a cell with no classification list accepts every level (#1244 Q4), so it shares
#     every level with the other;
#   - cell A has no drill task definition;
#   - cell B's registry object is missing: without s3:ListBucket S3 answers 403 for a missing key
#     too, so the bucket attempt's refusal would not be of a real object (#1246 Q6).
# The rule that no cell name is a hyphen-prefix of another is recorded and not checked here (#1250
# Q15), and no check keys the attempts to P-03's statement ids (#1250 Q14).
#
# The evidence (#1246 Q2, Q14), written into --bundle, a directory this run creates and which must
# not exist yet, kept local and never committed:
#   drill-output.txt          the drill's output, its task's log stream, line for line
#   run-task.json             the RunTask response
#   event-history.json        CloudTrail's event history for the Parameter Store, KMS and launch
#                             lines, joined on the drill's request ids and the task's ARN, where
#                             event history has them
#   task-role-policy.json     cell A's task role's inline policy documents, as read
#   execution-role-policy.json  cell A's execution role's, as read
# For S3, DynamoDB and the network the drill's output is the only witness, and it says so; if event
# history holds no Parameter Store or KMS line, it says that too. It prints each file's SHA-256 for
# the sitting record (GLOSSARY.md, "Sitting record").
#
# It prints the drill's lines, the account id elided, and its verdict last. Exit status: 0 when the
# drill passed; 1 when it failed or was void, or the task did not run to its verdict; 2 when it did
# not start (a usage error, a missing tool, a preflight refusal).
#
# Written for the bash 3.2 that ships with macOS. Needs aws and python3.
# Owner: workstream 1, AWS and IaC.

set -euo pipefail
umask 077

PROGRAM="drill"
# shellcheck source=tools/scripts/cell-common.sh
. "$(dirname -- "$0")/cell-common.sh"

FROM=""
TO=""
BUNDLE=""

usage() {
  sed -n '3,/^# Owner:/p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --from | --to | --bundle)
      [ "$#" -ge 2 ] || refuse "$1 needs a value. Try --help."
      case "$1" in
        --from) FROM="$2" ;;
        --to) TO="$2" ;;
        --bundle) BUNDLE="$2" ;;
      esac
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

[ -n "$FROM" ] && [ -n "$TO" ] && [ -n "$BUNDLE" ] ||
  refuse "name cell A's entry file with --from, cell B's with --to, and a new directory for the evidence with --bundle."
FROM="$(entry_path "$FROM")"
TO="$(entry_path "$TO")"
for file in "$FROM" "$TO"; do
  [ -f "$file" ] || refuse "there is no entry file $(root_name "$file")."
done
[ ! -e "$BUNDLE" ] || refuse "the bundle ${BUNDLE} exists already: name a new directory, so no evidence is overwritten."
[ -d "$(dirname -- "$BUNDLE")" ] || refuse "the bundle's parent directory $(dirname -- "$BUNDLE") does not exist."

# One KEY=value of an entry file, read as text and never sourced, as the companions read it.
entry_value() {
  awk -v key="$2" '/^[[:space:]]*#/ { next } { at = index($0, "=") } at > 0 && substr($0, 1, at - 1) == key { value = substr($0, at + 1) } END { print value }' "$1"
}

CELL_A="$(entry_value "$FROM" SPA_CELL)"
CELL_B="$(entry_value "$TO" SPA_CELL)"
DOMAIN_A="$(entry_value "$FROM" SPA_CERT_DOMAIN)"
DOMAIN_B="$(entry_value "$TO" SPA_CERT_DOMAIN)"
OUTPUTS_A="$(entry_value "$FROM" SPA_OUTPUTS_FILE)"
OUTPUTS_B="$(entry_value "$TO" SPA_OUTPUTS_FILE)"
for pair in "SPA_CELL:$CELL_A:$FROM" "SPA_CELL:$CELL_B:$TO" "SPA_CERT_DOMAIN:$DOMAIN_A:$FROM" \
  "SPA_CERT_DOMAIN:$DOMAIN_B:$TO" "SPA_OUTPUTS_FILE:$OUTPUTS_A:$FROM" "SPA_OUTPUTS_FILE:$OUTPUTS_B:$TO"; do
  name="${pair%%:*}"
  rest="${pair#*:}"
  [ -n "${rest%%:*}" ] || refuse "$(root_name "${rest#*:}") sets no ${name}."
done
OUTPUTS_A="$(entry_path "$OUTPUTS_A")"
OUTPUTS_B="$(entry_path "$OUTPUTS_B")"

# The preflight's first refusals need no AWS call.
[ "$CELL_A" != "$CELL_B" ] || refuse "cell A and cell B are the same cell, ${CELL_A}: the drill runs from one cell into another."
[ "$DOMAIN_A" != "$DOMAIN_B" ] ||
  refuse "${CELL_A} and ${CELL_B} have the same certificate domain, ${DOMAIN_A}: two cells' domains differ (#1250 Q3)."

need_tool awk "It ships with macOS."
trap cell_cleanup EXIT
cell_start
REDACTIONS=""

# The JSON this script reads and writes, in one place: bash 3.2 has no JSON reader.
read -r -d '' DRILL_PY << 'PY' || true
import ipaddress
import json
import re
import sys


# A field's name in a refusal, where its key is not how a reader would say it.
SAID = {"idp_domain": "identity-provider domain"}


def outputs(path, region, cell):
    """The outputs document's fields the drill reads, one name<TAB>value a line, or exit 1 naming why."""
    try:
        document = json.load(open(path))
    except (OSError, ValueError):
        print("unreadable", file=sys.stderr)
        return 1
    if document.get("region") != region:
        print("another Region", file=sys.stderr)
        return 1
    if document.get("cell") != cell:
        print(f"cell {document.get('cell')}", file=sys.stderr)
        return 1
    clients = document.get("clients") or {}
    if not clients:
        print("no clients", file=sys.stderr)
        return 1
    first = clients[sorted(clients)[0]]
    # The identity provider's domain, host only and no scheme: the one field of the document whose
    # name ends in Domain. contracts/infra-outputs.schema.json holds exactly one such field today;
    # with none, or more than one, the drill does not guess and refuses.
    domains = [name for name in document if name.endswith("Domain")]
    fields = {"bucket": document.get("bucket"), "alb": document.get("albDnsName"),
              "cluster": document.get("ecsCluster"), "service": document.get("ecsService"),
              "idp_domain": document[domains[0]] if len(domains) == 1 else None,
              "client": first.get("clientId"), "secret": first.get("secretParameter")}
    for name, value in fields.items():
        if not isinstance(value, str) or not value or "\t" in value or "\n" in value:
            print(f"no {SAID.get(name, name)}", file=sys.stderr)
            return 1
        print(f"{name}\t{value}")
    return 0


def overlap(first, second):
    """Exit 0 when the two address ranges overlap, 1 when they do not, 2 when one is no range."""
    try:
        return 0 if ipaddress.ip_network(first).overlaps(ipaddress.ip_network(second)) else 1
    except ValueError:
        return 2


def shared(first, second):
    """The values two lists, one a line, have in common, one a line."""
    left = {line for line in open(first).read().splitlines() if line}
    right = {line for line in open(second).read().splitlines() if line}
    for value in sorted(left & right):
        print(value)
    return 0


def network(path):
    """The gateway service's awsvpcConfiguration and launch type, as RunTask takes them, written as JSON."""
    service = json.load(open(path))["services"][0]
    vpc = service["networkConfiguration"]["awsvpcConfiguration"]
    if not vpc.get("subnets") or not vpc.get("securityGroups") or vpc.get("assignPublicIp") not in ("ENABLED", "DISABLED"):
        return 1
    print(json.dumps({"awsvpcConfiguration": {"subnets": vpc["subnets"], "securityGroups": vpc["securityGroups"],
                                              "assignPublicIp": vpc["assignPublicIp"]}}))
    print(service.get("launchType") or "FARGATE", file=sys.stderr)
    return 0


def overrides(container, path):
    """RunTask's overrides: the container's environment, from name<TAB>value lines; no role, no command."""
    pairs = [line.split("\t", 1) for line in open(path).read().splitlines() if line]
    print(json.dumps({"containerOverrides": [{"name": container,
                                              "environment": [{"name": n, "value": v} for n, v in pairs]}]}))
    return 0


def kms_control(path):
    """encrypt, or ring-read when an Allow statement granting kms:Encrypt carries kms:ViaService (#1246 Q7)."""
    for document in json.load(open(path)):
        statements = document.get("Statement", [])
        for statement in statements if isinstance(statements, list) else [statements]:
            actions = statement.get("Action", [])
            actions = [actions] if isinstance(actions, str) else actions
            if statement.get("Effect") != "Allow" or not any(a.lower() in ("kms:encrypt", "kms:*", "*") for a in actions):
                continue
            conditions = statement.get("Condition", {})
            if any(key.lower() == "kms:viaservice" for test in conditions.values() for key in test):
                print("ring-read")
                return 0
    print("encrypt")
    return 0


def started(path):
    """The task ARN RunTask started, or exit 1 when it started none."""
    answer = json.load(open(path))
    tasks = answer.get("tasks") or []
    if answer.get("failures") or len(tasks) != 1:
        return 1
    print(tasks[0]["taskArn"])
    return 0


def events(path, output):
    """The log page's messages appended to output, and its forward token printed."""
    page = json.load(open(path))
    with open(output, "a") as handle:
        for event in page.get("events", []):
            handle.write(event.get("message", "").rstrip("\n") + "\n")
    print(page.get("nextForwardToken", ""))
    return 0


def history(output, task, out, unread, *pages):
    """The event-history extract: the events whose request id the drill printed, and the launch. unread
    names, space-separated, each lookup that could not be read, which the extract records, so that an
    extract with a lookup missing never reads as one that found nothing."""
    ids = set(re.findall(r"request=([A-Za-z0-9+/=_-]+)", open(output).read())) - {"none"}
    found, kept = {"ssm.amazonaws.com": 0, "kms.amazonaws.com": 0, "launch": 0}, []
    for page in pages:
        for event in json.load(open(page)).get("Events", []):
            try:
                record = json.loads(event.get("CloudTrailEvent", "{}"))
            except ValueError:
                continue
            source = record.get("eventSource")
            if record.get("eventName") == "RunTask" and task in json.dumps(record.get("responseElements") or {}):
                found["launch"] += 1
                kept.append(record)
            elif source in ("ssm.amazonaws.com", "kms.amazonaws.com") and record.get("requestID") in ids:
                found[source] += 1
                kept.append(record)
    json.dump({"requestIds": sorted(ids), "unread": unread.split(), "found": found, "events": kept}, open(out, "w"),
              indent=1)
    print(f"{found['ssm.amazonaws.com']}\t{found['kms.amazonaws.com']}\t{found['launch']}")
    return 0


ROWS = (("read", "bucket"), ("read", "client-secret"), ("read", "ring"), ("read", "session-table"),
        ("read", "ring-key"), ("read", "load-balancer"), ("read", "execution-role"), ("read", "identity-provider"),
        ("write", "session-table"), ("write", "ring"))


def judge(output):
    """pass, fail or void, from the drill's own lines: every row present, and the task's verdict."""
    text = open(output).read()
    verdicts = dict(re.findall(r"(?m)^drill: P-08 ((?:read|write) [a-z-]+) (pass|fail|void)$", text))
    missing = [f"{table} {row}" for table, row in ROWS if f"{table} {row}" not in verdicts]
    if "fail" in verdicts.values():
        print("fail")
    elif missing or "void" in verdicts.values() or not re.search(r"(?m)^drill: P-08 verdict pass: ", text):
        print("void" + (f"\tno line for {', '.join(missing)}" if missing else ""))
    else:
        print("pass")
    return 0


COMMANDS = {"outputs": outputs, "overlap": overlap, "shared": shared, "network": network, "overrides": overrides,
            "kms-control": kms_control, "started": started, "events": events, "history": history, "judge": judge}
sys.exit(COMMANDS[sys.argv[1]](*sys.argv[2:]))
PY

drill_py() { python3 -I -c "$DRILL_PY" "$@"; }

# A JSON answer, which the evidence keeps whole: the same call as run_aws makes, with JSON output.
aws_json() {
  if aws --region "$REGION" --output json "$@" > "$OUT" 2> "$ERR"; then
    OUTCOME="success"
  else
    OUTCOME="$(error_code)"
    [ -n "$OUTCOME" ] || OUTCOME="no answer from AWS"
  fi
}

# --- the preflight ---------------------------------------------------------------------------------

# Each outputs document names its own cell, in this Region. Sets <side>_<field> from it.
read_outputs() {
  local side="$1" file="$2" cell="$3" name value
  [ -f "$file" ] || refuse "there is no $(root_name "$file") for ${cell}. It is written from the cell's roots' outputs after an apply."
  drill_py outputs "$file" "$REGION" "$cell" > "${WORK}/outputs-${side}" 2> "$ERR" ||
    refuse "$(root_name "$file") is not ${cell}'s outputs document for ${REGION}: $(sed -n '1p' "$ERR") (#1246 Q5)."
  while IFS="$(printf '\t')" read -r name value; do
    eval "${side}_$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')=\"\$value\""
  done < "${WORK}/outputs-${side}"
}
read_outputs A "$OUTPUTS_A" "$CELL_A"
read_outputs B "$OUTPUTS_B" "$CELL_B"

# Each cell's address range: its one VPC, found by the Cell tag.
vpc_range() {
  aws_read "the VPC tagged Cell=$1" ec2 describe-vpcs --filters "Name=tag:Cell,Values=$1" --query 'Vpcs[].CidrBlock'
  local ranges
  ranges="$(tr '\t' ' ' < "$OUT" | awk '{ $1 = $1; print }')"
  case "$ranges" in
    "" | *" "*) refuse "$1 has not exactly one VPC tagged Cell=$1 (it has: ${ranges:-none})." ;;
  esac
  printf '%s' "$ranges"
}
RANGE_A="$(vpc_range "$CELL_A")"
RANGE_B="$(vpc_range "$CELL_B")"
status=0
drill_py overlap "$RANGE_A" "$RANGE_B" || status=$?
case "$status" in
  0) refuse "${CELL_A}'s address range ${RANGE_A} and ${CELL_B}'s ${RANGE_B} overlap: two cells' ranges are distinct (#1250 Q3)." ;;
  1) ;;
  *) refuse "a VPC's CidrBlock is not an address range: ${RANGE_A}, ${RANGE_B}." ;;
esac

# Each cell's gateway environment, from its service's task definition, as read_platform_config reads it:
# the host suffixes, the accepted data classifications (the key "Platform configuration lists the
# data classifications a cell accepts", #1778, names), the registry object's key and its task
# definition. Sets <side>_REGISTRY_KEY, and writes the two lists.
POLICY_SUFFIX="Policy__AllowedHostSuffixes__"
POLICY_CLASSES="Policy__AllowedDataClassifications__"
read_gateway() {
  local side="$1" cluster="$2" service="$3" definition key
  aws_read "the service ${service} in ${cluster}" ecs describe-services --cluster "$cluster" --services "$service" \
    --query 'services[0].taskDefinition'
  definition="$(printed)"
  case "$definition" in
    arn:*:task-definition/*:*) ;;
    *) refuse "the service ${service} in ${cluster} has no task definition. Are the cell's roots applied?" ;;
  esac
  aws_read "the environment of task definition $(revision_of "$definition")" ecs describe-task-definition \
    --task-definition "$definition" \
    --query "taskDefinition.containerDefinitions[?name=='${GATEWAY_CONTAINER}'] | [0].environment[].[name, value]"
  awk -F '\t' -v p="$POLICY_SUFFIX" 'index($1, p) == 1 { print $2 }' "$OUT" > "${WORK}/suffixes-${side}"
  awk -F '\t' -v p="$POLICY_CLASSES" 'index($1, p) == 1 { print $2 }' "$OUT" > "${WORK}/classes-${side}"
  key="$(awk -F '\t' '$1 == "Registry__Key" { print $2 }' "$OUT")"
  eval "${side}_REGISTRY_KEY=\"\$key\""
}
read_gateway A "$A_CLUSTER" "$A_SERVICE"
read_gateway B "$B_CLUSTER" "$B_SERVICE"
common="$(drill_py shared "${WORK}/suffixes-A" "${WORK}/suffixes-B" | tr '\n' ' ')"
[ -z "$common" ] ||
  refuse "${CELL_A} and ${CELL_B} share the host suffix ${common% }: a host is in one cell only (#1250 Q3)."
for side in A B; do
  cell="$CELL_A"
  [ "$side" = "B" ] && cell="$CELL_B"
  [ -s "${WORK}/classes-${side}" ] ||
    refuse "${cell}'s gateway lists no accepted data classification, so it accepts every level and shares each with the other cell (#1244 Q4, #1250 Q3)."
done
common="$(drill_py shared "${WORK}/classes-A" "${WORK}/classes-B" | tr '\n' ' ')"
[ -z "$common" ] ||
  refuse "${CELL_A} and ${CELL_B} both accept the data classification ${common% }: each level is one risk class's, in one cell (#1250 Q3)."
for side in A B; do
  key="$(eval "printf '%s' \"\$${side}_REGISTRY_KEY\"")"
  [ -n "$key" ] || refuse "the gateway's environment in cell ${side} names no Registry__Key."
done

# Cell A's drill task definition: the family the cell module declares behind its drill input.
DRILL_FAMILY="spa-platform-${CELL_A}-drill"
aws_call ecs describe-task-definition --task-definition "$DRILL_FAMILY" \
  --query 'taskDefinition.[taskDefinitionArn, taskRoleArn, executionRoleArn, containerDefinitions[0].name, containerDefinitions[0].logConfiguration.options."awslogs-group", containerDefinitions[0].logConfiguration.options."awslogs-stream-prefix"]'
case "$OUTCOME" in
  success) ;;
  ClientException) refuse "${CELL_A} has no drill task definition ${DRILL_FAMILY}. Set drill = true, drill_image and drill_script in its platform root and apply it." ;;
  *) refuse "the drill task definition ${DRILL_FAMILY} could not be read: ${OUTCOME}." ;;
esac
IFS="$(printf '\t')" read -r DRILL_TASK_DEFINITION TASK_ROLE_ARN EXECUTION_ROLE_ARN DRILL_CONTAINER LOG_GROUP STREAM_PREFIX < "$OUT" || true
for value in "$DRILL_TASK_DEFINITION" "$TASK_ROLE_ARN" "$EXECUTION_ROLE_ARN" "$DRILL_CONTAINER" "$LOG_GROUP" "$STREAM_PREFIX"; do
  case "$value" in
    "" | None) refuse "the drill task definition ${DRILL_FAMILY} names no task role, execution role, container or awslogs stream prefix." ;;
  esac
done
TASK_ROLE="${TASK_ROLE_ARN##*/}"
EXECUTION_ROLE="${EXECUTION_ROLE_ARN##*/}"

# Cell B's registry object, read with the operator's credentials (#1246 Q6).
aws_call s3api head-object --bucket "$B_BUCKET" --key "$B_REGISTRY_KEY" --query ContentLength
[ "$OUTCOME" = "success" ] ||
  refuse "${CELL_B}'s registry object could not be read with the operator's credentials (${OUTCOME}): seed and deploy ${CELL_B} first, so the bucket attempt is refused a real object (#1246 Q6)."

# One existing ring parameter's name and key id per cell (#1246 Q5): the write's target, and the key
# the direct Encrypt names.
ring_parameter() {
  aws_read "the key ring of $1" ssm describe-parameters \
    --parameter-filters "Key=Path,Option=Recursive,Values=/spa-platform/$1/data-protection" \
    --query 'Parameters[0].[Name, KeyId]'
  local name key
  IFS="$(printf '\t')" read -r name key < "$OUT" || true
  case "$name:$key" in
    None:* | *:None | :* | *:) refuse "$1 has no key ring parameter with a key id: the drill needs both cells deployed with the gateway image and serving (#1246 Q13)." ;;
  esac
  printf '%s\t%s' "$name" "$key"
}
# Each read into a variable of its own first, so that a refusal inside the substitution stops the script.
ring="$(ring_parameter "$CELL_A")"
IFS="$(printf '\t')" read -r A_RING_PARAMETER A_KEY_ID <<< "$ring"
ring="$(ring_parameter "$CELL_B")"
IFS="$(printf '\t')" read -r B_RING_PARAMETER B_KEY_ID <<< "$ring"

# The gateway service's network position, copied (#1246 Q5).
aws_json ecs describe-services --cluster "$A_CLUSTER" --services "$A_SERVICE"
[ "$OUTCOME" = "success" ] || fail "the service ${A_SERVICE} in ${A_CLUSTER}: ${OUTCOME}"
drill_py network "$OUT" > "${WORK}/network.json" 2> "${WORK}/launch-type" ||
  refuse "the service ${A_SERVICE} in ${A_CLUSTER} names no subnets, security groups or public-address setting to copy."
LAUNCH_TYPE="$(sed -n '1p' "${WORK}/launch-type")"

# --- the bundle, and the role policies as read -----------------------------------------------------

mkdir "$BUNDLE"
EVIDENCE="$(CDPATH='' cd -- "$BUNDLE" && pwd -P)"

# A role's inline policy documents, as read, written as one JSON list.
role_policies() {
  local role="$1" out="$2" name first="yes"
  aws_read "the inline policies of ${role}" iam list-role-policies --role-name "$role" --query 'PolicyNames[]'
  tr '\t' '\n' < "$OUT" | awk 'NF' > "${WORK}/policy-names"
  printf '[\n' > "$out"
  while IFS= read -r name; do
    aws_json iam get-role-policy --role-name "$role" --policy-name "$name" --query PolicyDocument
    [ "$OUTCOME" = "success" ] || fail "the policy ${name} of ${role}: ${OUTCOME}"
    [ -n "$first" ] || printf ',\n' >> "$out"
    first=""
    cat "$OUT" >> "$out"
  done < "${WORK}/policy-names"
  printf ']\n' >> "$out"
}
role_policies "$TASK_ROLE" "${EVIDENCE}/task-role-policy.json"
role_policies "$EXECUTION_ROLE" "${EVIDENCE}/execution-role-policy.json"
KMS_CONTROL="$(drill_py kms-control "${EVIDENCE}/task-role-policy.json")"

# --- the launch ------------------------------------------------------------------------------------

{
  printf 'DRILL_REGION\t%s\n' "$REGION"
  printf 'DRILL_CELL_A\t%s\nDRILL_CELL_B\t%s\n' "$CELL_A" "$CELL_B"
  printf 'DRILL_TASK_ROLE\t%s\nDRILL_KMS_CONTROL\t%s\n' "$TASK_ROLE" "$KMS_CONTROL"
  for side in A B; do
    cell="$CELL_A"
    range="$RANGE_A"
    [ "$side" = "B" ] && cell="$CELL_B" && range="$RANGE_B"
    eval "printf 'DRILL_${side}_BUCKET\t%s\n' \"\$${side}_BUCKET\""
    eval "printf 'DRILL_${side}_REGISTRY_KEY\t%s\n' \"\$${side}_REGISTRY_KEY\""
    eval "printf 'DRILL_${side}_SECRET_PARAMETER\t%s\n' \"\$${side}_SECRET\""
    eval "printf 'DRILL_${side}_CLIENT_ID\t%s\n' \"\$${side}_CLIENT\""
    eval "printf 'DRILL_${side}_IDP_DOMAIN\t%s\n' \"\$${side}_IDP_DOMAIN\""
    printf 'DRILL_%s_RING_PREFIX\t/spa-platform/%s/data-protection\n' "$side" "$cell"
    eval "printf 'DRILL_${side}_RING_PARAMETER\t%s\n' \"\$${side}_RING_PARAMETER\""
    eval "printf 'DRILL_${side}_KEY_ID\t%s\n' \"\$${side}_KEY_ID\""
    printf 'DRILL_%s_TABLE\tspa-platform-%s-sessions\n' "$side" "$cell"
    eval "printf 'DRILL_${side}_ALB\t%s\n' \"\$${side}_ALB\""
    printf 'DRILL_%s_RANGE\t%s\n' "$side" "$range"
  done
} > "${WORK}/environment.tsv"
drill_py overrides "$DRILL_CONTAINER" "${WORK}/environment.tsv" > "${WORK}/overrides.json"
# RunTask allows 8192 characters of overrides (#1246 F16).
size="$(wc -c < "${WORK}/overrides.json" | tr -d ' ')"
[ "$size" -le 8192 ] || refuse "the overrides are ${size} characters, past RunTask's 8192."

STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
aws_json ecs run-task --cluster "$A_CLUSTER" --task-definition "$DRILL_TASK_DEFINITION" --launch-type "$LAUNCH_TYPE" \
  --count 1 --started-by spa-platform-drill --no-enable-execute-command \
  --network-configuration "file://${WORK}/network.json" --overrides "file://${WORK}/overrides.json"
cat "$OUT" > "${EVIDENCE}/run-task.json"
[ "$OUTCOME" = "success" ] || fail "RunTask: ${OUTCOME}. The drill did not run; void (#1246 Q14)."
TASK_ARN="$(drill_py started "$OUT")" || fail "RunTask started no task; its failures are in ${EVIDENCE}/run-task.json. The drill did not run; void (#1246 Q14)."
TASK_ID="${TASK_ARN##*/}"
note "launched the drill task ${TASK_ID} from $(revision_of "$DRILL_TASK_DEFINITION") in ${CELL_A}'s network position; waiting for it to stop"

aws_call ecs wait tasks-stopped --cluster "$A_CLUSTER" --tasks "$TASK_ARN"
[ "$OUTCOME" = "success" ] || fail "the drill task ${TASK_ID} did not stop in the waiter's time: ${OUTCOME}. Stop it with aws ecs stop-task; void."
aws_read "the drill task ${TASK_ID}" ecs describe-tasks --cluster "$A_CLUSTER" --tasks "$TASK_ARN" \
  --query 'tasks[0].[stopCode, containers[0].exitCode]'
IFS="$(printf '\t')" read -r STOP_CODE EXIT_CODE < "$OUT" || true
ENDED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# The task's log stream, line for line: <awslogs-stream-prefix>/<container>/<task id>.
# https://docs.aws.amazon.com/AmazonECS/latest/developerguide/using_awslogs.html
STREAM="${STREAM_PREFIX}/${DRILL_CONTAINER}/${TASK_ID}"
: > "${EVIDENCE}/drill-output.txt"
token=""
pages=0
while [ "$pages" -lt 100 ]; do
  pages=$((pages + 1))
  if [ -n "$token" ]; then
    aws_json logs get-log-events --log-group-name "$LOG_GROUP" --log-stream-name "$STREAM" --start-from-head --next-token "$token"
  else
    aws_json logs get-log-events --log-group-name "$LOG_GROUP" --log-stream-name "$STREAM" --start-from-head
  fi
  [ "$OUTCOME" = "success" ] || fail "the drill task's log stream could not be read: ${OUTCOME}. Void."
  next="$(drill_py events "$OUT" "${EVIDENCE}/drill-output.txt")"
  # The forward token repeats at the stream's end.
  [ -n "$next" ] && [ "$next" != "$token" ] || break
  token="$next"
done

# CloudTrail's event history: the Parameter Store and KMS lines and the launch (#1246 Q2).
history_pages=()
index=0
UNREAD=""
for attribute in EventSource=ssm.amazonaws.com EventSource=kms.amazonaws.com EventName=RunTask; do
  index=$((index + 1))
  aws_json cloudtrail lookup-events --start-time "$STARTED" --end-time "$ENDED" \
    --lookup-attributes "AttributeKey=${attribute%%=*},AttributeValue=${attribute#*=}"
  if [ "$OUTCOME" = "success" ]; then
    cat "$OUT" > "${WORK}/history-${index}.json"
    history_pages+=("${WORK}/history-${index}.json")
  else
    note "event history for ${attribute} could not be read: ${OUTCOME}"
    UNREAD="${UNREAD:+${UNREAD} }${attribute}"
  fi
done
found="$(drill_py history "${EVIDENCE}/drill-output.txt" "$TASK_ARN" "${EVIDENCE}/event-history.json" "$UNREAD" ${history_pages[@]+"${history_pages[@]}"})" ||
  fail "the event history extract could not be written."
IFS="$(printf '\t')" read -r FOUND_SSM FOUND_KMS FOUND_LAUNCH <<< "$found"

# --- the record ------------------------------------------------------------------------------------

redact_stream < "${EVIDENCE}/drill-output.txt"
note "the drill task ${TASK_ID} stopped (${STOP_CODE}), its container's exit code ${EXIT_CODE}"
note "event history held ${FOUND_SSM} Parameter Store, ${FOUND_KMS} KMS and ${FOUND_LAUNCH} launch lines for this run when read, as the task stopped"
if [ -n "$UNREAD" ]; then
  # An unread lookup is not an empty one: the extract records which it lacks (#1246 Q2).
  note "event history could not be read for ${UNREAD}, so the extract lacks those lines rather than showing there are none: read it again before the record cites it"
elif [ "${FOUND_SSM}${FOUND_KMS}" = "00" ]; then
  note "event history held no Parameter Store or KMS line for the drill's request ids when read. Its delivery can lag a call, so read it again before the record says it holds none; until then those attempts rest on the drill's output and its controls alone (#1246 Q2)"
fi
note "for S3, DynamoDB and the network the drill's output is the only witness: no trail and no flow log (#1246 Q2)"
for file in drill-output.txt run-task.json event-history.json task-role-policy.json execution-role-policy.json; do
  note "evidence ${file} sha256:$(python3 -I -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "${EVIDENCE}/${file}")"
done

IFS="$(printf '\t')" read -r VERDICT WHY <<< "$(drill_py judge "${EVIDENCE}/drill-output.txt")"
if [ "$VERDICT" = "pass" ] && [ "$EXIT_CODE" != "0" ]; then
  VERDICT="void"
  WHY="the drill's container exited ${EXIT_CODE} after printing a pass"
fi
case "$VERDICT" in
  pass) note "pass: every attempt on ${CELL_B} was refused as named, beside its control on ${CELL_A} (P-08)" ;;
  fail) fail "fail: an attempt on ${CELL_B} succeeded; the lines above name it (P-08)." ;;
  *) fail "void${WHY:+: ${WHY}}: re-run after the cause is fixed; a void attempt is never counted (P-08, #1246 Q14)." ;;
esac
