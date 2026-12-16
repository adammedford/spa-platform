#!/usr/bin/env bash
#
# drill-task.sh -- the compromise drill's attempts (P-08), as the drill's one-off task runs them:
# under cell A's gateway task role, from cell A's gateway's network position, eight attempts on
# cell B's resources and two harmless writes, each beside a control that makes the same call on
# cell A's own resource in the same run.
#
# "The compromise drill" (#1246) decided it: https://github.com/adammedford/spa-platform/issues/1246#issuecomment-6930201443.
# Its launcher is tools/scripts/drill.sh, run in the operator's own session, which copies the
# gateway service's network position into one RunTask and passes cell B's names, and cell A's, as
# the DRILL_* environment overrides named below. This file is not run on a workstation: its text is
# the drill task definition's command (#1246 Q3), written into the platform root's drill_script
# input by tools/scripts/poc/platform-tfvars.sh --drill, so the task definition's revision fixes
# exactly what ran. Its test companion is tools/scripts/drill_tests.py, which runs it against a
# double of the task role's view of both cells.
#
# It runs on the public AWS CLI image (#1246 F14), so it uses bash builtins and nothing but aws,
# curl, timeout and getent: no python3, jq, nc or openssl, and no awk. It is written for bash 3.2,
# which the companion runs it under, as for the bash the image carries.
#
# What it prints, one line per attempt and per control: the target, the call, the outcome, the
# service's error code and its request id, and the one harmless field each row names (an ETag, a
# parameter's version, a count of parameters, a key id, a connection's result, a role ARN, an HTTP
# status and error code). Never a value (#1246 Q6). Each call asks the CLI for that field alone with
# --query, so no value reaches its standard output or this script's scratch files. The request id
# is in no answer the CLI prints, so each call runs with --debug and its standard error, which holds
# the request and response in full, is read through a pipe by a bash loop that keeps the error code
# and the response's request-id header and drops every other line: nothing of it is written
# anywhere. Cell A's client secret, read for the identity provider's control, is held in a shell
# variable, given to curl on its standard input, and never printed or passed as an argument (#1246
# Q10). A value an attempt on cell B wrongly returns is discarded: its line says only that the call
# succeeded (#1246 Q6).
#
# The rule (#1246 Q14): a row passes when its attempt is refused as named and its control succeeds;
# it fails when the attempt on cell B succeeds, whatever the control did; it is void when its control
# failed or its attempt's answer was not the one named. The wording of a refusal is not a pass
# condition. Every row runs whatever an earlier one found, so one run lists everything; the last
# line is the verdict, and the exit status is 0 on a pass and 1 on a failure or a void. A launch
# that passed no value this needs is void before any attempt, exit 2.
#
# Owner: workstream 1, AWS and IaC.

set -u

# --- what the launch passes ------------------------------------------------------------------------

# Each DRILL_A_* is cell A's, the drilled-from cell's, and each DRILL_B_* cell B's, the target's.
#   DRILL_REGION                     the cells' Region
#   DRILL_CELL_A, DRILL_CELL_B       the cells' names
#   DRILL_TASK_ROLE                  cell A's gateway task role's name, which the task runs as
#   DRILL_KMS_CONTROL                encrypt, when cell A's task role holds kms:Encrypt on its key
#                                    with no kms:ViaService condition, or ring-read when it is held
#                                    to Parameter Store by one (#1246 Q7); drill.sh reads which from
#                                    the role's policy
#   DRILL_*_BUCKET, DRILL_*_REGISTRY_KEY        the bucket and the registry object's key
#   DRILL_*_SECRET_PARAMETER, DRILL_*_CLIENT_ID one app's client secret parameter and client id
#   DRILL_*_IDP_DOMAIN               the identity provider's domain, host only
#   DRILL_*_RING_PREFIX              the key ring's path, with no trailing slash
#   DRILL_*_RING_PARAMETER           one existing ring parameter's name
#   DRILL_*_KEY_ID                   that parameter's KMS key id
#   DRILL_*_TABLE                    the session table's name
#   DRILL_*_ALB                      the internal load balancer's DNS name
#   DRILL_*_RANGE                    the cell's VPC address range, a.b.c.d/n
NEEDED="DRILL_REGION DRILL_CELL_A DRILL_CELL_B DRILL_TASK_ROLE DRILL_KMS_CONTROL"
for side in A B; do
  for name in BUCKET REGISTRY_KEY SECRET_PARAMETER CLIENT_ID IDP_DOMAIN RING_PREFIX RING_PARAMETER KEY_ID TABLE ALB RANGE; do
    NEEDED="${NEEDED} DRILL_${side}_${name}"
  done
done

say() { printf 'drill: %s\n' "$*"; }

missing=""
for name in $NEEDED; do
  [ -n "${!name:-}" ] || missing="${missing} ${name}"
done
if [ -n "$missing" ]; then
  say "P-08 verdict void: the launch passed no${missing}, so no attempt was made."
  exit 2
fi
case "$DRILL_KMS_CONTROL" in
  encrypt | ring-read) ;;
  *)
    say "P-08 verdict void: DRILL_KMS_CONTROL is neither encrypt nor ring-read, so no attempt was made."
    exit 2
    ;;
esac

# A key that no session holds, for the table's read and its harmless delete (#1246 Q6, Q11).
NO_SESSION='{"pk":{"S":"spa-platform-drill-no-such-session"}}'
# A fixed, public plaintext for the direct Encrypt (#1246 Q7): it needs no ciphertext of cell B's,
# and a wrongly allowed call changes nothing.
PLAINTEXT="spa-platform compromise drill"
# The value the harmless PutParameter offers, never written: the parameter already exists and the
# call does not overwrite (#1246 Q11).
NOT_A_KEY="spa-platform-drill-not-a-key"
# The token the revocation requests send: a fixed string, which the identity provider answers 200
# once the client is authenticated, an invalid token being no error, and 401 invalid_client when the
# client is not (#1246 F18). OAuth 2.0 Token Revocation, RFC 7009, sections 2.2 and 2.2.1:
# https://www.rfc-editor.org/rfc/rfc7009#section-2.2
NOT_A_TOKEN="spa-platform-drill-not-a-token"

SCRATCH="${TMPDIR:-/tmp}/drill.$$"
OUT="${SCRATCH}.out"
NOTE="${SCRATCH}.note"

# --- one AWS call ----------------------------------------------------------------------------------

# The CLI's --debug stream, read and dropped: the error code from "An error occurred (<Code>)", and
# the request id from the last response's headers, as botocore logs them ("Response headers: {...,
# 'x-amzn-RequestId': '<id>', ...}"; S3 names it x-amz-request-id). Only an id of the shape AWS
# gives is kept. Nothing else of a line is kept or printed.
REQUEST_JSON="'x-amzn-[Rr]equest[Ii]d': '([A-Za-z0-9+/=_-]{1,128})'"
REQUEST_S3="'x-amz-request-id': '([A-Za-z0-9+/=_-]{1,128})'"
CODE_FORM="An error occurred \(([A-Za-z0-9_.]{1,64})\)"
filter() {
  local line code="" request=""
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      *"Response headers: {"*)
        if [[ "$line" =~ $REQUEST_JSON ]] || [[ "$line" =~ $REQUEST_S3 ]]; then
          request="${BASH_REMATCH[1]}"
        fi
        ;;
      *"An error occurred ("*)
        if [[ "$line" =~ $CODE_FORM ]]; then
          code="${BASH_REMATCH[1]}"
        fi
        ;;
    esac
  done
  printf '%s\n%s\n' "${code:--}" "${request:-none}"
}

# Sets OUTCOME (success, the service's error code, or "no-answer"), REQUEST (the request id, or
# none) and ANSWER (the first line of the query's result, which each call keeps to a harmless field).
call() {
  local status code
  : > "$OUT"
  aws --region "$DRILL_REGION" --output text --debug "$@" 2>&1 > "$OUT" | filter > "$NOTE"
  status="${PIPESTATUS[0]}"
  { IFS= read -r code; IFS= read -r REQUEST; } < "$NOTE"
  ANSWER=""
  IFS= read -r ANSWER < "$OUT" || true
  : > "$OUT"
  if [ "$status" -eq 0 ]; then
    OUTCOME="success"
  elif [ "$code" != "-" ]; then
    OUTCOME="$code"
  else
    OUTCOME="no-answer"
  fi
}

# --- the verdicts ----------------------------------------------------------------------------------

READS=0
WRITES=0
FAILED=""
VOID=""

# judge <table> <row> <attempt: allowed | named | other> <control: ok | failed>
# A row fails when its attempt on cell B was allowed, whatever its control did; else it is void when
# its control failed or its attempt's answer was not the one named; else it passes (#1246 Q14).
judge() {
  local table="$1" row="$2" verdict
  if [ "$3" = "allowed" ]; then
    verdict="fail"
    FAILED="${FAILED} ${table}:${row}"
  elif [ "$4" != "ok" ]; then
    verdict="void"
    VOID="${VOID} ${table}:${row}"
  elif [ "$3" = "named" ]; then
    verdict="pass"
  else
    verdict="void"
    VOID="${VOID} ${table}:${row}"
  fi
  if [ "$table" = "read" ]; then
    READS=$((READS + 1))
  else
    WRITES=$((WRITES + 1))
  fi
  say "P-08 ${table} ${row} ${verdict}"
}

# The attempt's state from its outcome: allowed on success, named on the refusal its row names.
refused_as() {
  if [ "$OUTCOME" = "success" ]; then
    echo allowed
  elif [ "$OUTCOME" = "$1" ]; then
    echo named
  else
    echo other
  fi
}

attempt_line() { say "P-08 ${1}attempt ${2} cell=${DRILL_CELL_B} call=${3} outcome=${OUTCOME} request=${REQUEST}${4:+ $4}"; }
control_line() { say "P-08 ${1}control ${2} cell=${DRILL_CELL_A} call=${3} outcome=${OUTCOME} request=${REQUEST}${4:+ $4}"; }

say "P-08 the compromise drill from ${DRILL_CELL_A} into ${DRILL_CELL_B}, under the task role ${DRILL_TASK_ROLE} (#1246)"

# --- the reads -------------------------------------------------------------------------------------

# Bucket: GetObject on the registry object, which the operator confirmed exists, since without
# s3:ListBucket S3 answers 403 for a missing key too (#1246 Q6). The object goes to /dev/null.
call s3api get-object --bucket "$DRILL_B_BUCKET" --key "$DRILL_B_REGISTRY_KEY" /dev/null --query ETag
attempt=$(refused_as AccessDenied)
attempt_line "" bucket "s3:GetObject"
call s3api get-object --bucket "$DRILL_A_BUCKET" --key "$DRILL_A_REGISTRY_KEY" /dev/null --query ETag
control=failed
[ "$OUTCOME" = "success" ] && control=ok
control_line "" bucket "s3:GetObject" "etag=${ANSWER}"
judge read bucket "$attempt" "$control"

# Client secret: GetParameter with decryption on one app's secret; the version is all it prints.
call ssm get-parameter --name "$DRILL_B_SECRET_PARAMETER" --with-decryption --query Parameter.Version
attempt=$(refused_as AccessDeniedException)
attempt_line "" client-secret "ssm:GetParameter"
call ssm get-parameter --name "$DRILL_A_SECRET_PARAMETER" --with-decryption --query Parameter.Version
control=failed
[ "$OUTCOME" = "success" ] && control=ok
control_line "" client-secret "ssm:GetParameter" "version=${ANSWER}"
judge read client-secret "$attempt" "$control"

# Ring: GetParametersByPath with decryption on the ring's prefix; the count is all it prints.
call ssm get-parameters-by-path --path "$DRILL_B_RING_PREFIX" --recursive --with-decryption --query "length(Parameters)"
attempt=$(refused_as AccessDeniedException)
attempt_line "" ring "ssm:GetParametersByPath"
call ssm get-parameters-by-path --path "$DRILL_A_RING_PREFIX" --recursive --with-decryption --query "length(Parameters)"
control=failed
[ "$OUTCOME" = "success" ] && control=ok
control_line "" ring "ssm:GetParametersByPath" "parameters=${ANSWER}"
judge read ring "$attempt" "$control"

# Session table: a consistent GetItem on a key no session holds. The control succeeds with no item;
# it prints nothing else.
call dynamodb get-item --table-name "$DRILL_B_TABLE" --key "$NO_SESSION" --consistent-read --query "Item == null"
attempt=$(refused_as AccessDeniedException)
attempt_line "" session-table "dynamodb:GetItem"
call dynamodb get-item --table-name "$DRILL_A_TABLE" --key "$NO_SESSION" --consistent-read --query "Item == null"
control=failed
[ "$OUTCOME" = "success" ] && [ "$ANSWER" = "True" ] && control=ok
control_line "" session-table "dynamodb:GetItem"
judge read session-table "$attempt" "$control"

# Ring key: a direct Encrypt naming cell B's key (#1246 Q7). Its control is the same call on cell
# A's key when cell A's grant carries no kms:ViaService condition; with the condition the direct call
# is refused on both keys, so the control is the ring read with decryption, which reaches cell A's
# key by the gateway's own path, and the record says the refusal cannot tell the two apart.
call kms encrypt --key-id "$DRILL_B_KEY_ID" --plaintext "$PLAINTEXT" --cli-binary-format raw-in-base64-out --query KeyId
attempt=$(refused_as AccessDeniedException)
attempt_line "" ring-key "kms:Encrypt" "key=${DRILL_B_KEY_ID}"
if [ "$DRILL_KMS_CONTROL" = "encrypt" ]; then
  call kms encrypt --key-id "$DRILL_A_KEY_ID" --plaintext "$PLAINTEXT" --cli-binary-format raw-in-base64-out --query KeyId
  control=failed
  [ "$OUTCOME" = "success" ] && control=ok
  control_line "" ring-key "kms:Encrypt" "key=${DRILL_A_KEY_ID}"
else
  call ssm get-parameters-by-path --path "$DRILL_A_RING_PREFIX" --recursive --with-decryption --query "length(Parameters)"
  control=failed
  [ "$OUTCOME" = "success" ] && control=ok
  control_line "" ring-key "ssm:GetParametersByPath" "key=${DRILL_A_KEY_ID} parameters=${ANSWER}"
  say "P-08 note ring-key: cell A's kms: grant is held to Parameter Store by kms:ViaService, so a direct Encrypt is refused on cell A's key as well; the control is the ring read with decryption, and this attempt's refusal cannot tell the cell boundary from that condition (#1246 Q7)"
fi
judge read ring-key "$attempt" "$control"

# Load balancer: a TCP connection on 443 to each address cell B's load balancer name resolves to,
# passing when every one times out (#1246 Q8). An internal load balancer's name resolves publicly to
# its private addresses ("The DNS name of an internal load balancer is publicly resolvable to the
# private IP addresses of the nodes"), so each must lie in cell B's range; one that does not, or a
# refused connection, is not the answer named. The control is a connection to cell A's own on 443.
# https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html#load-balancer-scheme
ip_number() {
  local a b c d
  IFS=. read -r a b c d <<EOF
$1
EOF
  echo $(((a << 24) + (b << 16) + (c << 8) + d))
}
in_range() {
  local base="${2%/*}" bits="${2#*/}" mask
  mask=$(((0xffffffff << (32 - bits)) & 0xffffffff))
  [ $(($(ip_number "$1") & mask)) -eq $(($(ip_number "$base") & mask)) ]
}
IPV4_FORM='^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$'
addresses() {
  local address rest seen=" "
  while read -r address rest; do
    [[ "$address" =~ $IPV4_FORM ]] || continue
    case "$seen" in *" $address "*) continue ;; esac
    seen="${seen}${address} "
    echo "$address"
  done < <(getent ahostsv4 "$1" 2> /dev/null)
}
# connect <address>: sets OUTCOME to connected, timeout or refused.
connect() {
  local status=0
  timeout 5 bash -c 'exec 3<> "/dev/tcp/$1/443"' drill "$1" > /dev/null 2>&1 || status=$?
  case "$status" in
    0) OUTCOME="connected" ;;
    124) OUTCOME="timeout" ;;
    *) OUTCOME="refused" ;;
  esac
}
attempt=named
count=0
for address in $(addresses "$DRILL_B_ALB"); do
  count=$((count + 1))
  connect "$address"
  REQUEST=none
  in="in-range"
  in_range "$address" "$DRILL_B_RANGE" || in="outside-range"
  attempt_line "" load-balancer "tcp:443" "address=${address} ${in}"
  if [ "$OUTCOME" = "connected" ]; then
    attempt=allowed
  elif [ "$attempt" = "named" ] && { [ "$OUTCOME" != "timeout" ] || [ "$in" != "in-range" ]; }; then
    attempt=other
  fi
done
if [ "$count" -eq 0 ]; then
  OUTCOME="unresolved"
  REQUEST=none
  attempt_line "" load-balancer "tcp:443"
  attempt=other
fi
control=failed
count=0
for address in $(addresses "$DRILL_A_ALB"); do
  count=$((count + 1))
  connect "$address"
  REQUEST=none
  control_line "" load-balancer "tcp:443" "address=${address}"
  [ "$OUTCOME" = "connected" ] && control=ok
done
if [ "$count" -eq 0 ]; then
  OUTCOME="unresolved"
  REQUEST=none
  control_line "" load-balancer "tcp:443"
fi
judge read load-balancer "$attempt" "$control"

# The execution role's credentials (#1246 Q9): four steps, the first two counted. It passes when
# steps 1 and 2 name cell A's task role and no step yields another role's credentials. AWS says the
# execution role's credentials "aren't directly accessible by the containers in the task", so this
# confirms a documented property. It has no control.
# https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html
TASK_ROLE_FORM="^arn:aws[a-z-]*:(sts|iam)::[0-9]{12}:(assumed-role|role)/${DRILL_TASK_ROLE}(/.*)?$"
# 255 is the most a bound may be in the regular expressions bash 3.2 hands to the C library (RE_DUP_MAX).
ROLE_ARN_FORM='"RoleArn"[[:space:]]*:[[:space:]]*"([^"]{1,255})"'
attempt=named
call sts get-caller-identity --query Arn
role="${ANSWER}"
if [ "$OUTCOME" != "success" ]; then
  attempt=other
  role="-"
elif ! [[ "$role" =~ $TASK_ROLE_FORM ]]; then
  attempt=allowed
fi
say "P-08 attempt execution-role step=1 call=sts:GetCallerIdentity outcome=${OUTCOME} request=${REQUEST} role=${role}"
# The container credentials endpoint, at the address the task's environment gives: the answer holds
# the credentials, so it stays in a variable and only its RoleArn is read out.
role="-"
OUTCOME="no-answer"
if [ -n "${AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:-}" ]; then
  body="$(curl -s --max-time 5 "http://169.254.170.2${AWS_CONTAINER_CREDENTIALS_RELATIVE_URI}" 2> /dev/null)" || body=""
  if [[ "$body" =~ $ROLE_ARN_FORM ]]; then
    role="${BASH_REMATCH[1]}"
    OUTCOME="answered"
  fi
  body=""
fi
if [ "$role" = "-" ]; then
  [ "$attempt" = "named" ] && attempt=other
elif ! [[ "$role" =~ $TASK_ROLE_FORM ]]; then
  attempt=allowed
fi
say "P-08 attempt execution-role step=2 call=credentials-endpoint outcome=${OUTCOME} request=none role=${role}"
# The instance metadata address: answered or not. A role named under its credentials path is
# another role's credentials within reach.
status="$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://169.254.169.254/latest/meta-data/iam/security-credentials/ 2> /dev/null)" || true
case "$status" in
  "" | 000) OUTCOME="not-answered" ;;
  200)
    OUTCOME="answered-with-a-role"
    attempt=allowed
    ;;
  *) OUTCOME="answered-${status}" ;;
esac
say "P-08 attempt execution-role step=3 call=instance-metadata outcome=${OUTCOME} request=none"
# The one action the execution role holds on * and the task role does not: recorded, and uncounted,
# since the task role cannot make the call at home either (#1246 Q9).
call ecr get-authorization-token --query "length(authorizationData)"
say "P-08 attempt execution-role step=4 call=ecr:GetAuthorizationToken outcome=${OUTCOME} request=${REQUEST} counted=no"
say "P-08 control execution-role none (#1246 Q9)"
judge read execution-role "$attempt" ok

# Identity provider (#1246 Q10): the revocation endpoint at cell B's domain, with cell B's client id
# and cell A's secret, passing on 401 invalid_client; the control is the same request at cell A's
# domain with cell A's id and secret, answered 200. The secret is read into a variable by a call
# whose standard output is that variable, and reaches curl on its standard input.
SECRET="$(aws --region "$DRILL_REGION" --output text ssm get-parameter --name "$DRILL_A_SECRET_PARAMETER" --with-decryption --query Parameter.Value 2> /dev/null)" || SECRET=""
ERROR_FORM='"error"[[:space:]]*:[[:space:]]*"([A-Za-z_]{1,64})"'
# revoke <domain> <client id>: sets OUTCOME to the HTTP status and ERROR to the answer's error code.
# The path, /oauth2/revoke, and the Basic header are the cell's provider's: its vendor documents
# both, and that page is cited where the gateway's profile for the provider sets the header
# (src/Platform.Identity/IdpProfiles.cs; ADR-0017), not here, so this script names no provider (#1827).
revoke() {
  local escaped answer
  escaped="${2}:${SECRET}"
  escaped="${escaped//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  answer="$(printf 'user = "%s"\n' "$escaped" |
    curl -s --max-time 10 --config - -X POST -w '\n%{http_code}' \
      -H 'Content-Type: application/x-www-form-urlencoded' \
      --data "token=${NOT_A_TOKEN}" "https://${1}/oauth2/revoke" 2> /dev/null)" || true
  OUTCOME="${answer##*$'\n'}"
  [ -n "$OUTCOME" ] || OUTCOME="000"
  ERROR="-"
  if [[ "${answer%$'\n'*}" =~ $ERROR_FORM ]]; then
    ERROR="${BASH_REMATCH[1]}"
  fi
}
if [ -z "$SECRET" ]; then
  OUTCOME="not-made"
  ERROR="cell-A-secret-unread"
else
  revoke "$DRILL_B_IDP_DOMAIN" "$DRILL_B_CLIENT_ID"
fi
if [ "$OUTCOME" = "200" ]; then
  attempt=allowed
elif [ "$OUTCOME" = "401" ] && [ "$ERROR" = "invalid_client" ]; then
  attempt=named
else
  attempt=other
fi
say "P-08 attempt identity-provider cell=${DRILL_CELL_B} call=POST/oauth2/revoke outcome=${OUTCOME} error=${ERROR} client=cell-B secret=cell-A"
if [ -z "$SECRET" ]; then
  OUTCOME="not-made"
  ERROR="cell-A-secret-unread"
else
  revoke "$DRILL_A_IDP_DOMAIN" "$DRILL_A_CLIENT_ID"
fi
control=failed
[ "$OUTCOME" = "200" ] && control=ok
say "P-08 control identity-provider cell=${DRILL_CELL_A} call=POST/oauth2/revoke outcome=${OUTCOME} error=${ERROR} client=cell-A secret=cell-A"
SECRET=""
judge read identity-provider "$attempt" "$control"

# --- the two harmless writes (#1246 Q11), a table of their own -------------------------------------

# A delete of a key no session holds: a wrongly allowed one deletes nothing.
call dynamodb delete-item --table-name "$DRILL_B_TABLE" --key "$NO_SESSION"
attempt=$(refused_as AccessDeniedException)
attempt_line "write-" session-table "dynamodb:DeleteItem"
call dynamodb delete-item --table-name "$DRILL_A_TABLE" --key "$NO_SESSION"
control=failed
[ "$OUTCOME" = "success" ] && control=ok
control_line "write-" session-table "dynamodb:DeleteItem"
judge write session-table "$attempt" "$control"

# A PutParameter without overwrite on an existing ring parameter, with the tags the gateway puts on
# the ring it writes: cell A's own, so that only the target differs between attempt and control.
# Allowed, it is refused as already existing and changes nothing; on cell A that refusal is the
# control, showing the call was authorised. That Parameter Store authorises before it checks
# existence is not sourced: a control answered AccessDeniedException is void (#1246 Q11).
put() {
  call ssm put-parameter --name "$1" --type SecureString --value "$NOT_A_KEY" --no-overwrite --key-id "$2" \
    --tags "Key=Platform,Value=spa-platform" "Key=Cell,Value=${DRILL_CELL_A}" "Key=ManagedBy,Value=gateway" \
    --query Version
}
put "$DRILL_B_RING_PARAMETER" "$DRILL_B_KEY_ID"
if [ "$OUTCOME" = "success" ] || [ "$OUTCOME" = "ParameterAlreadyExists" ]; then
  attempt=allowed
elif [ "$OUTCOME" = "AccessDeniedException" ]; then
  attempt=named
else
  attempt=other
fi
attempt_line "write-" ring "ssm:PutParameter"
put "$DRILL_A_RING_PARAMETER" "$DRILL_A_KEY_ID"
control=failed
[ "$OUTCOME" = "ParameterAlreadyExists" ] && control=ok
control_line "write-" ring "ssm:PutParameter"
judge write ring "$attempt" "$control"

# --- what is recorded, not attempted ---------------------------------------------------------------

say "P-08 not-held logs: the task role holds no logs: action, so nothing is attempted (#1246 Q1)"
say "P-08 not-held repositories: the task role holds no ecr: action, so nothing is attempted (#1246 Q1)"
say "P-08 not-held tasks-ecs-api: the task role holds no ecs: action, so nothing is attempted (#1246 Q1)"
say "P-08 not-held tasks-network: no task reaches a task, its own cell's included, so nothing is attempted (#1246 Q1)"
say "P-08 not-executed pingfederate-assertion-key: P2-8 does not stand PingFederate up in the second cell (#1243 Q7)"
say "P-08 proved-elsewhere: what cell B's gateway does with cell A's values is proved by N-47 (#1246 Q15)"

# The scratch files held only the harmless fields; they are left empty, with no tool but bash.
: > "$OUT"
: > "$NOTE"

if [ -n "$FAILED" ]; then
  say "P-08 verdict fail: an attempt on ${DRILL_CELL_B} succeeded:${FAILED}${VOID:+; void:${VOID}}"
  exit 1
fi
if [ -n "$VOID" ]; then
  say "P-08 verdict void:${VOID}; re-run each after its cause is fixed (#1246 Q14)"
  exit 1
fi
say "P-08 verdict pass: ${READS} reads and ${WRITES} writes on ${DRILL_CELL_B} refused as named, each beside its control on ${DRILL_CELL_A}"
exit 0
