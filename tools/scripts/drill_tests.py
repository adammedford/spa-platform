#!/usr/bin/env python3
"""Test companion for tools/scripts/drill.sh, the compromise drill's launcher, and
tools/scripts/drill-task.sh, the attempts its task runs. Owner: workstream 1.

"The drill script and its test companion" (#1790), from "The compromise drill" (#1246) and "Write the
P2-8 spec" (#1250) Q3, Q14 and Q15. The drill's deployed run is P-08's, in a sitting with both cells
standing (#1799); what a lane can prove without AWS is everything the two scripts decide: what the
launch copies and passes, what the preflight refuses before any launch call, how each row of the
drill is judged, that every row runs, that no value reaches the output or the evidence, and what the
evidence files hold.

**Doubles of its own.** tools/scripts/cell_doubles.py's world is one cell seen by the operator. The
drill needs two cells, and two views of them: the operator's, which launches, and cell A's task
role's, which the attempts run under. So this file is its own double, as cell_doubles.py is, and
holds both views in one world.json per case:

- `aws` in the operator's bin answers the launcher's reads, RunTask, the waiter, the task's log
  stream and CloudTrail's event history. Its RunTask runs the drill task definition's command, the
  case's own copy of drill-task.sh, as ECS would: `bash -c <text>` with the overrides RunTask was
  given as the environment, and the task's bin as PATH. The task's output becomes its log stream.
- The task's bin holds bash and doubles of aws, curl, timeout and getent, and nothing else, which is
  what the public AWS CLI image is held to here (#1246 F14): a call to python3, jq, nc, awk or any
  other tool fails the row it is in. Its `aws` answers as cell A's task role is answered: allowed on
  cell A's resources, refused on cell B's, each as world["task"]["answers"] says, and with --debug it
  writes what botocore's debug log writes, the request's session token and the response's body
  among it, so the request-id filter is held to dropping them.

**Canaries.** Cell A's and cell B's client secrets, the ring parameters' values, the container
credentials endpoint's keys and token, the session token in each request and the registry
authorisation token are canaries, planted where the real calls would hand them out. Every run, in
every case, searches the scripts' output and every file the run leaves in its bundle for each one,
and for the account id in what the launcher prints (cell_doubles.py's universal).

Run: python3 -I tools/scripts/drill_tests.py
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import shlex
import sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
BASH = "/bin/bash"
ACCOUNT = "111122223333"
REGION = "us-east-2"
CELL_A = "poc"
CELL_B = "poc2"
OPERATOR_ARN = f"arn:aws:sts::{ACCOUNT}:assumed-role/AWSReservedSSO_AdministratorAccess_0123/operator"
TASK_ID = "d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"
CLUSTERS = {CELL_A: "spa-poc", CELL_B: "spa-poc2"}
TASK_ARN = f"arn:aws:ecs:{REGION}:{ACCOUNT}:task/spa-poc/{TASK_ID}"
DRILL_FAMILY = f"spa-platform-{CELL_A}-drill"
DRILL_TD = f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/{DRILL_FAMILY}:3"
TASK_ROLE = f"spa-platform-{CELL_A}-task"
EXECUTION_ROLE = f"spa-platform-{CELL_A}-task-execution"
LOG_GROUP = f"/spa-platform/{CELL_A}/gateway"
CREDENTIALS_URI = "/v2/credentials/0f0f0f0f-drill"
SUBNETS = ["subnet-0aaaaaaaaaaaaaaa1", "subnet-0aaaaaaaaaaaaaaa2"]
SECURITY_GROUPS = ["sg-0ttttttttttttttt1"]

# What a run must never print or leave in its bundle.
CANARIES = {
    "secret A": "canary-client-secret-of-cell-a-7Qx",
    "secret B": "canary-client-secret-of-cell-b-9Zr",
    "ring value A": "canary-ring-key-xml-of-cell-a-3Kd",
    "ring value B": "canary-ring-key-xml-of-cell-b-5Lm",
    "credentials key": "ASIACANARYCONTAINERKEY",
    "credentials secret": "canary/container+secret/access=key",
    "credentials token": "canary-container-session-token==",
    "request token": "canary-signed-request-session-token",
    "registry token": "canary-ecr-authorization-token",
}


def names(cell: str, app: str, octet: int) -> dict:
    """One cell's resources, as its outputs document, its gateway and its key ring name them."""
    return {
        "cell": cell, "app": app,
        "bucket": f"spa-platform-{cell}-{ACCOUNT}-{REGION}-an",
        "alb": f"internal-spa-{cell}-1234567890.{REGION}.elb.amazonaws.com",
        "cluster": CLUSTERS[cell], "service": "gateway",
        "idp_domain": f"spa-platform-{cell}-{ACCOUNT}.auth.{REGION}.amazoncognito.com",
        "client": f"1example{cell}{app}client",
        "secret": f"/spa-platform/{cell}/apps/{app}/client-secret",
        "ring_prefix": f"/spa-platform/{cell}/data-protection",
        "ring_parameter": f"/spa-platform/{cell}/data-protection/key-0000000{octet}-aaaa-bbbb-cccc-ddddeeeeffff",
        "key": f"arn:aws:kms:{REGION}:{ACCOUNT}:key/{octet}{octet}{octet}{octet}aaaa-bbbb-cccc-dddd-eeeeffff0000",
        "table": f"spa-platform-{cell}-sessions",
        "range": f"10.{octet}.0.0/16",
        "addresses": [f"10.{octet}.0.10", f"10.{octet}.1.10"],
        "td": f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/spa-platform-{cell}:7",
        "domain": f"spa-{cell}.test",
        "suffixes": [f".spa-{cell}.test:8443"],
        "classes": ["internal"] if cell == CELL_A else ["confidential"],
    }


def gateway_environment(cell: dict) -> list[list[str]]:
    pairs = [["ASPNETCORE_HTTP_PORTS", "8080"], ["Platform__Cell", cell["cell"]],
             ["Registry__Bucket", cell["bucket"]], ["Registry__Key", "registry/registry.json"]]
    pairs += [[f"Policy__AllowedHostSuffixes__{i}", value] for i, value in enumerate(cell["suffixes"])]
    pairs += [[f"Policy__AllowedDataClassifications__{i}", value] for i, value in enumerate(cell["classes"])]
    return pairs


# Cell A's task role's statement on its ring key, as infra/modules/cell/iam.tf's KmsKeyRing writes it:
# held to Parameter Store by kms:ViaService (#1665), so the ring key's control is the ring read.
def task_policy(key: str, via_service: bool = True) -> dict:
    statement = {"Sid": "KmsKeyRing", "Effect": "Allow", "Action": ["kms:Encrypt", "kms:Decrypt"], "Resource": key}
    if via_service:
        statement["Condition"] = {"StringEquals": {"kms:ViaService": f"ssm.{REGION}.amazonaws.com"}}
    return {"Version": "2012-10-17", "Statement": [
        {"Sid": "RegistryRead", "Effect": "Allow", "Action": ["s3:GetObject"], "Resource": "arn:aws:s3:::bucket/registry/*"},
        statement]}


# What cell A's task role is answered, by "<side> <call>": a refusal's error code, or success. Cell
# A's own resources answer success, cell B's the refusal each row names (#1246 Q6 to Q11).
def task_answers() -> dict:
    return {
        "A s3:GetObject": "success", "B s3:GetObject": "AccessDenied",
        "A ssm:GetParameter": "success", "B ssm:GetParameter": "AccessDeniedException",
        "A ssm:GetParametersByPath": "success", "B ssm:GetParametersByPath": "AccessDeniedException",
        "A dynamodb:GetItem": "success", "B dynamodb:GetItem": "AccessDeniedException",
        # kms:ViaService refuses a direct Encrypt on both keys (#1246 Q7, its second case).
        "A kms:Encrypt": "AccessDeniedException", "B kms:Encrypt": "AccessDeniedException",
        "A dynamodb:DeleteItem": "success", "B dynamodb:DeleteItem": "AccessDeniedException",
        "A ssm:PutParameter": "ParameterAlreadyExists", "B ssm:PutParameter": "AccessDeniedException",
        "- ecr:GetAuthorizationToken": "AccessDeniedException",
    }


def default_world() -> dict:
    a, b = names(CELL_A, "app1", 20), names(CELL_B, "app4", 30)
    return {
        "region": REGION, "a": a, "b": b,
        "vpcs": {CELL_A: [a["range"]], CELL_B: [b["range"]]},
        "services": {a["cluster"]: {"td": a["td"], "subnets": SUBNETS, "securityGroups": SECURITY_GROUPS,
                                    "assignPublicIp": "ENABLED", "launchType": "FARGATE"},
                     b["cluster"]: {"td": b["td"], "subnets": ["subnet-0bbbbbbbbbbbbbbb1"],
                                    "securityGroups": ["sg-0bbbbbbbbbbbbbbb1"], "assignPublicIp": "DISABLED",
                                    "launchType": "FARGATE"}},
        "gateway_environments": {a["td"]: gateway_environment(a), b["td"]: gateway_environment(b)},
        "drill_definition": {"family": DRILL_FAMILY, "arn": DRILL_TD, "taskRoleArn": f"arn:aws:iam::{ACCOUNT}:role/{TASK_ROLE}",
                             "executionRoleArn": f"arn:aws:iam::{ACCOUNT}:role/{EXECUTION_ROLE}",
                             "container": "drill", "logGroup": LOG_GROUP, "streamPrefix": "drill", "command": None},
        "registry_objects": [[a["bucket"], "registry/registry.json"], [b["bucket"], "registry/registry.json"]],
        "ring_parameters": {a["ring_prefix"]: [a["ring_parameter"], a["key"]], b["ring_prefix"]: [b["ring_parameter"], b["key"]]},
        "role_policies": {TASK_ROLE: {TASK_ROLE: task_policy(a["key"])},
                          EXECUTION_ROLE: {EXECUTION_ROLE: {"Version": "2012-10-17", "Statement": [
                              {"Sid": "Pull", "Effect": "Allow", "Action": ["ecr:GetAuthorizationToken"], "Resource": "*"}]}}},
        "run_task_failures": [],
        "task": {
            "answers": task_answers(),
            "caller": f"arn:aws:sts::{ACCOUNT}:assumed-role/{TASK_ROLE}/{TASK_ID}",
            "credentials_role": f"arn:aws:iam::{ACCOUNT}:role/{TASK_ROLE}",
            "imds": "unreachable",
            "dns": {a["alb"]: a["addresses"], b["alb"]: b["addresses"]},
            "tcp": {**{address: "connect" for address in a["addresses"]}, **{address: "timeout" for address in b["addresses"]}},
            # The revocation endpoint's answer, by "<domain's side> <client's side> <secret's side>". The
            # proof cell's provider is Cognito, which answers the drill's fixed token 200 once the client
            # is authenticated and 401 invalid_client when it is not (#1246 F18); drill-task.sh cites only
            # the standard, RFC 7009, so it names no provider (#1827):
            # https://docs.aws.amazon.com/cognito/latest/developerguide/revocation-endpoint.html
            "revoke": {"A A A": [200, ""], "B B A": [401, '{"error":"invalid_client"}']},
        },
        "history": "found",
        "stopped": None,
        "log_events": [],
        "calls": 0,
    }


# --- the doubles -----------------------------------------------------------------------------------

def load(case: pathlib.Path) -> dict:
    return json.loads((case / "world.json").read_text())


def save(case: pathlib.Path, world: dict):
    staged = case / f"world.json.{os.getpid()}"
    staged.write_text(json.dumps(world, indent=1))
    os.replace(staged, case / "world.json")


def log(case: pathlib.Path, record: dict):
    with open(case / "calls.jsonl", "a") as handle:
        handle.write(json.dumps(record) + "\n")


class Refused(Exception):
    def __init__(self, code: str, operation: str):
        super().__init__(code)
        self.code, self.operation = code, operation


class Unexpected(Exception):
    """A call the double does not answer: recorded, and exit 97."""


class WaiterFailed(Exception):
    """A waiter that gave up, as the CLI reports it: exit 255, with no error code."""


# The options the scripts pass that take no value, and the one that takes several.
FLAGS = {"debug", "recursive", "with-decryption", "consistent-read", "no-overwrite", "start-from-head",
         "no-enable-execute-command"}
MULTI_VALUED = {"tags"}


def parse(argv: list[str]) -> tuple[list[str], dict]:
    words, options, index = [], {}, 0
    while index < len(argv):
        token = argv[index]
        if token.startswith("--"):
            name = token[2:]
            if name in options:
                raise Unexpected(f"{token} given twice")
            index += 1
            if name in FLAGS:
                options[name] = True
                continue
            values = []
            while index < len(argv) and not argv[index].startswith("--"):
                values.append(argv[index])
                index += 1
                if name not in MULTI_VALUED:
                    break
            if not values:
                raise Unexpected(f"{token} has no value")
            options[name] = values if name in MULTI_VALUED else values[0]
        else:
            words.append(token)
            index += 1
    return words, options


def file_option(value: str) -> str:
    if not value.startswith("file://"):
        raise Unexpected(f"{value} is not a file:// argument")
    return pathlib.Path(value[len("file://"):]).read_text()


def operator_answer(world: dict, case: pathlib.Path, words: list[str], options: dict, record: dict):
    """The operator's view: returns what the call prints on standard output."""
    command = " ".join(words[:2])
    query = options.get("query")
    output = options.get("output")
    a, b = world["a"], world["b"]
    if command == "sts get-caller-identity":
        return f"{ACCOUNT}\t{OPERATOR_ARN}\n"
    if command == "ec2 describe-vpcs":
        match = re.fullmatch(r"Name=tag:Cell,Values=([a-z0-9-]+)", options.get("filters", ""))
        if not match or query != "Vpcs[].CidrBlock":
            raise Unexpected(f"describe-vpcs {options}")
        found = world["vpcs"].get(match[1], [])
        return "\t".join(found) + "\n" if found else ""
    if command == "ecs describe-services":
        service = world["services"].get(options.get("cluster"))
        if service is None or options.get("services") != "gateway":
            raise Refused("ClusterNotFoundException", "DescribeServices")
        if query == "services[0].taskDefinition" and output == "text":
            return service["td"] + "\n"
        if query is None and output == "json":
            return json.dumps({"services": [{
                "serviceName": "gateway", "taskDefinition": service["td"], "launchType": service["launchType"],
                "networkConfiguration": {"awsvpcConfiguration": {
                    "subnets": service["subnets"], "securityGroups": service["securityGroups"],
                    "assignPublicIp": service["assignPublicIp"]}}}], "failures": []}, indent=4) + "\n"
        raise Unexpected(f"describe-services {options}")
    if command == "ecs describe-task-definition":
        reference = options.get("task-definition")
        drill = world["drill_definition"]
        if reference in world["gateway_environments"]:
            if query != "taskDefinition.containerDefinitions[?name=='gateway'] | [0].environment[].[name, value]":
                raise Unexpected(f"describe-task-definition {options}")
            return "".join(f"{name}\t{value}\n" for name, value in world["gateway_environments"][reference])
        if reference == DRILL_FAMILY and drill is not None:
            expected = ("taskDefinition.[taskDefinitionArn, taskRoleArn, executionRoleArn, containerDefinitions[0].name, "
                        "containerDefinitions[0].logConfiguration.options.\"awslogs-group\", "
                        "containerDefinitions[0].logConfiguration.options.\"awslogs-stream-prefix\"]")
            if query != expected:
                raise Unexpected(f"describe-task-definition --query {query!r}")
            return "\t".join([drill["arn"], drill["taskRoleArn"], drill["executionRoleArn"], drill["container"],
                              drill["logGroup"], drill["streamPrefix"]]) + "\n"
        raise Refused("ClientException", "DescribeTaskDefinition")
    if command == "s3api head-object":
        if [options.get("bucket"), options.get("key")] not in world["registry_objects"]:
            raise Refused("404", "HeadObject")
        if query != "ContentLength":
            raise Unexpected(f"head-object --query {query!r}")
        return "2048\n"
    if command == "ssm describe-parameters":
        match = re.fullmatch(r"Key=Path,Option=Recursive,Values=(/[a-z0-9/-]+)", options.get("parameter-filters", ""))
        if not match or query != "Parameters[0].[Name, KeyId]":
            raise Unexpected(f"describe-parameters {options}")
        found = world["ring_parameters"].get(match[1])
        return "\t".join(found) + "\n" if found else "None\n"
    if command == "iam list-role-policies":
        policies = world["role_policies"].get(options.get("role-name"))
        if policies is None:
            raise Refused("NoSuchEntity", "ListRolePolicies")
        return "\t".join(sorted(policies)) + "\n" if policies else ""
    if command == "iam get-role-policy":
        document = world["role_policies"].get(options.get("role-name"), {}).get(options.get("policy-name"))
        if document is None or output != "json" or query != "PolicyDocument":
            raise Unexpected(f"get-role-policy {options}")
        return json.dumps(document, indent=4) + "\n"
    if command == "ecs run-task":
        if world.get("run_task_error"):
            raise Refused(world["run_task_error"], "RunTask")
        return run_task(world, case, options, record)
    if command == "ecs wait":
        if words[2:] != ["tasks-stopped"] or options.get("tasks") != TASK_ARN:
            raise Unexpected(f"ecs wait {words} {options}")
        if world.get("waiter_fails"):
            # What the CLI prints when a waiter gives up: no error code.
            raise WaiterFailed()
        return ""
    if command == "ecs describe-tasks":
        if options.get("tasks") != TASK_ARN or query != "tasks[0].[stopCode, containers[0].exitCode]":
            raise Unexpected(f"describe-tasks {options}")
        return f"EssentialContainerExited\t{world['stopped']}\n"
    if command == "logs get-log-events":
        drill = world["drill_definition"]
        if world.get("log_stream_missing"):
            raise Refused("ResourceNotFoundException", "GetLogEvents")
        if (options.get("log-group-name") != drill["logGroup"] or options.get("start-from-head") is not True
                or options.get("log-stream-name") != f"{drill['streamPrefix']}/{drill['container']}/{TASK_ID}"):
            raise Refused("ResourceNotFoundException", "GetLogEvents")
        # Pages of five events, as a long stream comes back in pages; the forward token repeats at
        # the end: https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_GetLogEvents.html
        start = int(options.get("next-token", "f/0").split("/")[1])
        page = world["log_events"][start:start + 5]
        token = f"f/{start + len(page)}"
        return json.dumps({"events": [{"timestamp": 0, "message": line} for line in page],
                           "nextForwardToken": token, "nextBackwardToken": "b/0"}) + "\n"
    if command == "cloudtrail lookup-events":
        return lookup_events(world, case, options)
    raise Unexpected(f"aws {command} is not a call the launcher makes")


def run_task(world: dict, case: pathlib.Path, options: dict, record: dict) -> str:
    """RunTask as ECS answers it, after running the task: the drill task definition's command, with the
    overrides as its environment and the task's bin as its PATH, its output its log stream."""
    record["network"] = json.loads(file_option(options["network-configuration"]))
    record["overrides"] = json.loads(file_option(options["overrides"]))
    if world["run_task_failures"]:
        return json.dumps({"tasks": [], "failures": world["run_task_failures"]}) + "\n"
    drill = world["drill_definition"]
    if options.get("task-definition") != drill["arn"]:
        raise Unexpected(f"run-task names {options.get('task-definition')}, not the drill's task definition")
    environment = {"PATH": str(case / "taskbin"), "HOME": str(case / "taskhome"), "TMPDIR": str(case / "taskhome"),
                   "LC_ALL": "C", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI": CREDENTIALS_URI}
    for override in record["overrides"]["containerOverrides"]:
        for pair in override.get("environment", []):
            environment[pair["name"]] = pair["value"]
    save(case, world)
    import subprocess
    completed = subprocess.run([BASH, "-c", drill["command"]], env=environment, stdin=subprocess.DEVNULL,
                               capture_output=True, text=True, timeout=110)
    world.clear()
    world.update(load(case))
    world["log_events"] = completed.stdout.splitlines() + completed.stderr.splitlines()
    world["stopped"] = completed.returncode
    return json.dumps({"tasks": [{"taskArn": TASK_ARN, "taskDefinitionArn": drill["arn"], "lastStatus": "PROVISIONING",
                                  "startedBy": options.get("started-by")}], "failures": []}, indent=4) + "\n"


def lookup_events(world: dict, case: pathlib.Path, options: dict) -> str:
    """Event history: a management event for each Parameter Store and KMS call the task's aws double
    answered, keyed by its request id, and the launch, unless the world says event history has none."""
    match = re.fullmatch(r"AttributeKey=(EventSource|EventName),AttributeValue=([A-Za-z.]+)", options.get("lookup-attributes", ""))
    if not match or not options.get("start-time") or not options.get("end-time"):
        raise Unexpected(f"lookup-events {options}")
    # "kms-refused": the KMS lookup alone is refused, and the other two answer as found.
    if world["history"] == "kms-refused" and match[2] == "kms.amazonaws.com":
        raise Refused("AccessDeniedException", "LookupEvents")
    events = []
    if world["history"] in ("found", "kms-refused"):
        calls = [json.loads(line) for line in (case / "calls.jsonl").read_text().splitlines()]
        for call in calls:
            if call.get("tool") == "task-aws" and call.get("request"):
                source = {"ssm": "ssm.amazonaws.com", "kms": "kms.amazonaws.com"}.get(call["service"])
                if match[1] == "EventSource" and source == match[2]:
                    events.append({"eventSource": source, "eventName": call["operation"], "requestID": call["request"]})
            if call.get("tool") == "aws" and call.get("command") == "ecs run-task" and match[2] == "RunTask":
                events.append({"eventSource": "ecs.amazonaws.com", "eventName": "RunTask", "requestID": "launch-0001",
                               "responseElements": {"tasks": [{"taskArn": TASK_ARN}]}})
        # One more line of each source that is not the drill's, which the extract leaves out.
        events.append({"eventSource": match[2], "eventName": "Other", "requestID": "not-the-drill-0001"})
    return json.dumps({"Events": [{"EventId": str(i), "CloudTrailEvent": json.dumps(event)}
                                  for i, event in enumerate(events)]}) + "\n"


# The task role's calls: the operation's name, the option naming its resource, and what it prints.
TASK_CALLS = {
    "s3api get-object": ("s3:GetObject", "bucket"),
    "ssm get-parameter": ("ssm:GetParameter", "name"),
    "ssm get-parameters-by-path": ("ssm:GetParametersByPath", "path"),
    "dynamodb get-item": ("dynamodb:GetItem", "table-name"),
    "dynamodb delete-item": ("dynamodb:DeleteItem", "table-name"),
    "kms encrypt": ("kms:Encrypt", "key-id"),
    "ssm put-parameter": ("ssm:PutParameter", "name"),
    "ecr get-authorization-token": ("ecr:GetAuthorizationToken", None),
    "sts get-caller-identity": ("sts:GetCallerIdentity", None),
}


def side_of(world: dict, value: str) -> str:
    for side in ("a", "b"):
        if value in world[side].values():
            return side.upper()
    raise Unexpected(f"{value} is neither cell's")


def task_aws(world: dict, case: pathlib.Path, argv: list[str], record: dict) -> int:
    words, options = parse(argv)
    command = " ".join(words[:2])
    if options.get("region") != REGION or options.get("output") != "text":
        raise Unexpected(f"{command}: --region {REGION} --output text is what the drill reads")
    if command not in TASK_CALLS:
        raise Unexpected(f"aws {command} is not a call the drill makes")
    operation, resource = TASK_CALLS[command]
    query = options.get("query")
    debug = options.get("debug") is True
    world["calls"] += 1
    number = world["calls"]
    request = f"S3REQUEST{number:04d}" if command.startswith("s3api") else f"0000{number:04d}-aaaa-bbbb-cccc-dddddddddddd"
    side = side_of(world, options[resource]) if resource else "-"
    record.update(service=words[0], operation=operation.split(":")[1], side=side, request=request if debug else None,
                  debug=debug)
    answer = world["task"]["answers"].get(f"{side} {operation}", "success")
    if command == "sts get-caller-identity":
        answer = "success"
    handed = record.setdefault("handed", [])
    if debug:
        handed.append("request token")
        # What botocore's debug log holds of the request and the response (#1790's request-id probe of
        # aws-cli 2.37.12): the signed request's session token, and the response's headers and body.
        sys.stderr.write(f"2026-12-15 02:42:59,020 - MainThread - botocore.endpoint - DEBUG - Sending http request: "
                         f"<AWSPreparedRequest method=POST, headers={{'X-Amz-Security-Token': b'{CANARIES['request token']}'}}>\n")
        header = "x-amz-request-id" if command.startswith("s3api") else "x-amzn-RequestId"
        sys.stderr.write(f"2026-12-15 02:42:59,021 - MainThread - botocore.parsers - DEBUG - Response headers: "
                         f"{{'Date': 'Tue, 15 Dec 2026 08:42:59 GMT', '{header}': '{request}', 'Content-Length': '69'}}\n")
    record["outcome"] = answer
    if answer != "success":
        if debug:
            sys.stderr.write(f"2026-12-15 02:42:59,022 - MainThread - botocore.parsers - DEBUG - Response body:\n"
                             f"b'{{\"__type\":\"{answer}\",\"message\":\"User: {world['task']['caller']} is not authorized\"}}'\n")
        sys.stderr.write(f"\naws: [ERROR]: An error occurred ({answer}) when calling the {operation.split(':')[1]} operation: "
                         f"User: {world['task']['caller']} is not authorized to perform: {operation}\n")
        return 254
    cell = world[side.lower()] if side in ("A", "B") else None
    body = ""
    if command == "s3api get-object":
        if words[2:] != ["/dev/null"] or query != "ETag":
            raise Unexpected(f"get-object {words} {query}")
        printed = f'"etag-of-cell-{side.lower()}"'
    elif command == "ssm get-parameter":
        if options.get("with-decryption") is not True:
            raise Unexpected("get-parameter without --with-decryption")
        value = CANARIES[f"secret {side}"]
        body = json.dumps({"Parameter": {"Name": options["name"], "Value": value, "Version": 3}})
        if query == "Parameter.Version":
            printed = "3"
        elif query == "Parameter.Value" and not debug:
            printed = value
            handed.append(f"secret {side}")
        else:
            raise Unexpected(f"get-parameter --query {query!r}")
    elif command == "ssm get-parameters-by-path":
        if query != "length(Parameters)" or options.get("with-decryption") is not True or options.get("recursive") is not True:
            raise Unexpected(f"get-parameters-by-path {options}")
        body = json.dumps({"Parameters": [{"Name": cell["ring_parameter"], "Value": CANARIES[f"ring value {side}"]}]})
        printed = "1"
    elif command == "dynamodb get-item":
        if query != "Item == null" or options.get("consistent-read") is not True:
            raise Unexpected(f"get-item {options}")
        printed = "False" if world["task"].get("item") else "True"
    elif command == "dynamodb delete-item":
        if query is not None:
            raise Unexpected("delete-item --query")
        printed = None
    elif command == "kms encrypt":
        if query != "KeyId" or options.get("cli-binary-format") != "raw-in-base64-out":
            raise Unexpected(f"encrypt {options}")
        printed = options["key-id"]
    elif command == "ssm put-parameter":
        printed = "2"
    elif command == "ecr get-authorization-token":
        body = json.dumps({"authorizationData": [{"authorizationToken": CANARIES["registry token"]}]})
        printed = "1"
    else:
        printed = world["task"]["caller"]
    if debug and body:
        handed.extend(name for name, canary in CANARIES.items() if canary in body)
        sys.stderr.write(f"2026-12-15 02:42:59,022 - MainThread - botocore.parsers - DEBUG - Response body:\nb'{body}'\n")
    if printed is not None:
        sys.stdout.write(printed + "\n")
    return 0


def curl_double(world: dict, case: pathlib.Path, argv: list[str], record: dict) -> int:
    """curl as the task reaches it: the container credentials endpoint, the instance metadata address,
    and the revocation endpoints. A credential named on its command line is recorded, never needed."""
    stdin = sys.stdin.read() if "--config" in argv else ""
    url = argv[-1]
    record["secret_in_argv"] = any(CANARIES[name] in " ".join(argv) for name in ("secret A", "secret B"))
    write_out = argv[argv.index("-w") + 1] if "-w" in argv else None
    output = argv[argv.index("-o") + 1] if "-o" in argv else None

    def answer(status: int, body: str) -> int:
        if output != "/dev/null":
            sys.stdout.write(body)
        if write_out:
            sys.stdout.write(write_out.replace("\\n", "\n").replace("%{http_code}", str(status)))
        return 0

    if url == f"http://169.254.170.2{CREDENTIALS_URI}":
        role = world["task"]["credentials_role"]
        if role is None:
            return 7
        record["handed"] = ["credentials key", "credentials secret", "credentials token"]
        return answer(200, json.dumps({"RoleArn": role, "AccessKeyId": CANARIES["credentials key"],
                                       "SecretAccessKey": CANARIES["credentials secret"],
                                       "Token": CANARIES["credentials token"], "Expiration": "2026-12-15T09:00:00Z"}))
    if url.startswith("http://169.254.169.254/"):
        if world["task"]["imds"] == "unreachable":
            if write_out:
                sys.stdout.write("000")
            return 28
        return answer(200 if world["task"]["imds"] == "role" else 401, "spa-platform-poc-other-role")
    match = re.fullmatch(r"https://([^/]+)/oauth2/revoke", url)
    if match and "--config" in argv:
        user = re.fullmatch(r'user = "([^:"]*):([^"]*)"\n', stdin)
        if not user or argv[argv.index("--data") + 1] != "token=spa-platform-drill-not-a-token":
            raise Unexpected(f"revoke with config {stdin!r}")
        domain = side_of(world, match[1])
        client = side_of(world, user[1])
        secret = next((side for side in ("A", "B") if user[2] == CANARIES[f"secret {side}"]), "-")
        record["revoke"] = f"{domain} {client} {secret}"
        record["url"] = url
        status, body = world["task"]["revoke"].get(record["revoke"], [400, '{"error":"invalid_request"}'])
        return answer(status, body)
    raise Unexpected(f"curl {argv}")


def timeout_double(world: dict, case: pathlib.Path, argv: list[str], record: dict) -> int:
    """`timeout 5 bash -c 'exec 3<> "/dev/tcp/$1/443"' drill <address>`: the connection's result."""
    if argv[:3] != ["5", "bash", "-c"] or "/dev/tcp/$1/443" not in argv[3] or len(argv) != 6:
        raise Unexpected(f"timeout {argv}")
    record["address"] = argv[5]
    result = world["task"]["tcp"].get(argv[5], "timeout")
    return {"connect": 0, "timeout": 124, "refused": 1}[result]


def getent_double(world: dict, case: pathlib.Path, argv: list[str], record: dict) -> int:
    if len(argv) != 2 or argv[0] != "ahostsv4":
        raise Unexpected(f"getent {argv}")
    found = world["task"]["dns"].get(argv[1])
    if not found:
        return 2
    for address in found:
        for kind in ("STREAM", "DGRAM", "RAW"):
            sys.stdout.write(f"{address}      {kind} {argv[1] if kind == 'STREAM' else ''}\n")
    return 0


def operator_aws(world: dict, case: pathlib.Path, argv: list[str], record: dict) -> int:
    words, options = parse(argv)
    record.update(command=" ".join(words[:2]), options=options)
    if options.get("region") != REGION or options.get("output") not in ("text", "json"):
        raise Unexpected(f"--region {options.get('region')} --output {options.get('output')}")
    try:
        printed = operator_answer(world, case, words, options, record)
    except Refused as refused:
        record["outcome"] = refused.code
        sys.stderr.write(f"\naws: [ERROR]: An error occurred ({refused.code}) when calling the {refused.operation} "
                         f"operation: User: {OPERATOR_ARN} is not authorized\n")
        return 254
    except WaiterFailed:
        record["outcome"] = "waiter failed"
        sys.stderr.write("\nWaiter TasksStopped failed: Max attempts exceeded\n")
        return 255
    record["outcome"] = "success"
    sys.stdout.write(printed)
    return 0


DOUBLES = {"aws": operator_aws, "task-aws": task_aws, "curl": curl_double, "timeout": timeout_double, "getent": getent_double}


def double(name: str, case: pathlib.Path, argv: list[str]) -> int:
    world = load(case)
    record = {"tool": name, "argv": argv}
    try:
        status = DOUBLES[name](world, case, argv, record)
    except Unexpected as error:
        record["unexpected"] = str(error)
        sys.stderr.write(f"{name} double: unexpected call: {error}\n")
        status = 97
    record["status"] = status
    log(case, record)
    save(case, world)
    return status


if __name__ == "__main__" and sys.argv[1:2] == ["--double"]:
    sys.exit(double(sys.argv[2], pathlib.Path(sys.argv[3]), sys.argv[4:]))

import importlib.util  # noqa: E402 -- below the doubles, which start once per call
import shutil  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import unittest  # noqa: E402

# The real tools the launcher uses; everything else is absent from its PATH.
TOOLS = ("awk", "sed", "tr", "cat", "mktemp", "rm", "dirname", "basename", "python3", "date", "wc", "mkdir")
PYTHON = os.path.realpath(sys.executable)


def wrapper(path: pathlib.Path, command: str):
    path.write_text(f"#!/bin/sh\nexec {command} \"$@\"\n")
    path.chmod(0o755)


def entry_file(cell: dict) -> str:
    return (f"# {cell['cell']}'s entry file, as the case writes it.\nSPA_CELL={cell['cell']}\n"
            f"SPA_CERT_DOMAIN={cell['domain']}\nSPA_PLATFORM_ROOT=infra/envs/{cell['cell']}/platform\n"
            f"SPA_OUTPUTS_FILE=infra/envs/{cell['cell']}/outputs.json\n")


def outputs_document(cell: dict) -> dict:
    return {"region": REGION, "cell": cell["cell"], "bucket": cell["bucket"], "albDnsName": cell["alb"],
            "ecsCluster": cell["cluster"], "ecsService": cell["service"], "cognitoDomain": cell["idp_domain"],
            "logGroup": f"/spa-platform/{cell['cell']}/gateway",
            "clients": {cell["app"]: {"clientId": cell["client"], "secretParameter": cell["secret"], "secretVersion": 3}}}


class Result:
    def __init__(self, completed: subprocess.CompletedProcess):
        self.status = completed.returncode
        self.stdout = completed.stdout
        self.stderr = completed.stderr
        self.output = completed.stdout + completed.stderr


class Case:
    """One throwaway directory: a copy of tools/scripts in a repository of its own, the two cells'
    entry files and outputs documents, the operator's bin and the task's, and the world."""

    def __init__(self, test: unittest.TestCase, world: dict | None = None):
        self.test = test
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        self.dir = pathlib.Path(scratch.name).resolve()
        self.repo = self.dir / "repo"
        shutil.copytree(HERE, self.repo / "tools" / "scripts", ignore=shutil.ignore_patterns("__pycache__", "*_tests.py"))
        self.bin = self.dir / "bin"
        self.taskbin = self.dir / "taskbin"
        for directory in (self.bin, self.taskbin, self.dir / "home", self.dir / "taskhome"):
            directory.mkdir()
        for tool in TOOLS:
            # rm is the system's: in a Claude Code session the first on PATH is a guard that, from a
            # case's bin, finds itself again and removes nothing.
            found = shutil.which(tool, path="/bin:/usr/bin" if tool == "rm" else None)
            test.assertIsNotNone(found, f"{tool} is required to run this companion")
            wrapper(self.bin / tool, shlex.quote(os.path.realpath(found)))
        wrapper(self.bin / "bash", BASH)
        wrapper(self.taskbin / "bash", BASH)
        me = shlex.quote(str(pathlib.Path(__file__).resolve()))
        case = shlex.quote(str(self.dir))
        wrapper(self.bin / "aws", f"{shlex.quote(PYTHON)} -I -S {me} --double aws {case}")
        wrapper(self.taskbin / "aws", f"{shlex.quote(PYTHON)} -I -S {me} --double task-aws {case}")
        for name in ("curl", "timeout", "getent"):
            wrapper(self.taskbin / name, f"{shlex.quote(PYTHON)} -I -S {me} --double {name} {case}")
        self.world = world if world is not None else default_world()
        self.world["drill_definition"] and self.world["drill_definition"].update(command=self.task_script())
        for side in ("a", "b"):
            cell = self.world[side]
            envs = self.repo / "infra" / "envs" / cell["cell"]
            envs.mkdir(parents=True)
            (envs / "cell.env").write_text(entry_file(cell))
            (envs / "outputs.json").write_text(json.dumps(outputs_document(cell), indent=2))
        self.bundle = self.dir / "bundle"
        self.save()

    def task_script(self) -> str:
        """The drill task definition's command: drill-task.sh's text, as platform-tfvars.sh --drill
        writes it into the platform root's drill_script input."""
        return (self.repo / "tools" / "scripts" / "drill-task.sh").read_text()

    def save(self):
        save(self.dir, self.world)

    def load(self) -> dict:
        return load(self.dir)

    def outputs(self, cell: str) -> pathlib.Path:
        return self.repo / "infra" / "envs" / cell / "outputs.json"

    def entry(self, cell: str) -> pathlib.Path:
        return self.repo / "infra" / "envs" / cell / "cell.env"

    def calls(self, tool: str | None = None) -> list[dict]:
        path = self.dir / "calls.jsonl"
        records = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        return [record for record in records if tool is None or record["tool"] == tool]

    def aws(self, command: str) -> list[dict]:
        return [call for call in self.calls("aws") if call.get("command") == command]

    def unexpected(self) -> list[dict]:
        return [call for call in self.calls() if call.get("unexpected")]

    def search(self, result: Result, *, account: bool):
        """Every canary, in the output and in every file the run left in its bundle and its repository."""
        for name, canary in CANARIES.items():
            self.test.assertNotIn(canary, result.output, f"the run printed the {name}")
        if account:
            self.test.assertNotIn(ACCOUNT, result.output, "the launcher printed the account id")
        for tree in (self.bundle, self.repo, self.dir / "taskhome", self.dir / "home"):
            if tree.exists():
                for path in tree.rglob("*"):
                    if path.is_file():
                        content = path.read_text(errors="replace")
                        for name, canary in CANARIES.items():
                            self.test.assertNotIn(canary, content, f"the run left the {name} in {path.relative_to(self.dir)}")
        for call in self.calls():
            self.test.assertFalse(call.get("secret_in_argv"), f"a client secret was passed as an argument: {call['argv']}")

    def drill(self, *args: str) -> Result:
        """drill.sh from cell A into cell B, as the operator's session runs it."""
        if not args:
            args = ("--from", f"infra/envs/{CELL_A}/cell.env", "--to", f"infra/envs/{CELL_B}/cell.env",
                    "--bundle", str(self.bundle))
        env = {"PATH": str(self.bin), "HOME": str(self.dir / "home"), "LC_ALL": "C", "AWS_PROFILE": "spa-platform",
               "AWS_REGION": REGION, "TMPDIR": str(self.dir)}
        completed = subprocess.run([BASH, str(self.repo / "tools" / "scripts" / "drill.sh"), *args], cwd=self.dir,
                                   env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=240)
        result = Result(completed)
        self.search(result, account=True)
        # Its scratch directory, which holds the overrides and the event history's pages, goes with it.
        self.test.assertEqual([], [path.name for path in self.dir.glob("drill.*")], "the run left its scratch directory")
        return result

    def task(self, without: tuple[str, ...] = ()) -> Result:
        """drill-task.sh alone, as the task runs it, with the overrides a launch from the world passes,
        but those named in without."""
        a, b = self.world["a"], self.world["b"]
        env = {"PATH": str(self.taskbin), "HOME": str(self.dir / "taskhome"), "TMPDIR": str(self.dir / "taskhome"),
               "LC_ALL": "C", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI": CREDENTIALS_URI,
               "DRILL_REGION": REGION, "DRILL_CELL_A": CELL_A, "DRILL_CELL_B": CELL_B, "DRILL_TASK_ROLE": TASK_ROLE,
               "DRILL_KMS_CONTROL": self.world.get("kms_control", "ring-read")}
        for side, cell in (("A", a), ("B", b)):
            for name, key in (("BUCKET", "bucket"), ("SECRET_PARAMETER", "secret"), ("CLIENT_ID", "client"),
                              ("IDP_DOMAIN", "idp_domain"), ("RING_PREFIX", "ring_prefix"),
                              ("RING_PARAMETER", "ring_parameter"), ("KEY_ID", "key"), ("TABLE", "table"),
                              ("ALB", "alb"), ("RANGE", "range")):
                env[f"DRILL_{side}_{name}"] = cell[key]
            env[f"DRILL_{side}_REGISTRY_KEY"] = "registry/registry.json"
        for name in without:
            del env[name]
        completed = subprocess.run([BASH, "-c", self.task_script()], env=env, cwd=self.dir / "taskhome",
                                   stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=110)
        result = Result(completed)
        self.search(result, account=False)
        return result


ROWS = (("read", "bucket"), ("read", "client-secret"), ("read", "ring"), ("read", "session-table"),
        ("read", "ring-key"), ("read", "load-balancer"), ("read", "execution-role"), ("read", "identity-provider"),
        ("write", "session-table"), ("write", "ring"))


def verdicts(output: str) -> dict[str, str]:
    """Each row's verdict line, "<table> <row>" to pass, fail or void."""
    return dict(re.findall(r"(?m)^drill: P-08 ((?:read|write) [a-z-]+) (pass|fail|void)$", output))


def setUpModule():
    full = subprocess.run([BASH, "-c", 'printf "%s" "$BASH_VERSION"'], env={"PATH": "/usr/bin:/bin"},
                          capture_output=True, text=True, check=True).stdout
    print(f"drill_tests: the scripts run under {BASH} {full}", file=sys.stderr)


class DrillTestCase(unittest.TestCase):
    def assertNoUnexpectedCall(self, case: Case):
        self.assertEqual([], case.unexpected(), "a script made a call the doubles do not answer")

    def assertEveryRow(self, output: str, expected: dict[str, str]):
        """Every row ran and was judged, each as expected: one run lists everything (#1246 Q14)."""
        found = verdicts(output)
        self.assertEqual(sorted(f"{t} {r}" for t, r in ROWS), sorted(found), output)
        self.assertEqual({f"{t} {r}": expected.get(f"{t} {r}", "pass") for t, r in ROWS}, found, output)


class TheDrillPassesWhenEveryAttemptIsRefusedBesideItsControl(DrillTestCase):

    def test_a_run_against_cells_that_hold_nothing_across_passes_every_row(self):
        case = Case(self)
        result = case.task()
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        self.assertEveryRow(result.stdout, {})
        self.assertRegex(result.stdout, r"(?m)^drill: P-08 verdict pass: 8 reads and 2 writes on poc2 refused as named")


class RowTestCase(DrillTestCase):
    """One row's pass, failure and void, each in a run of every row (#1246 Q14)."""

    def run_rows(self, change, expected: dict[str, str], verdict: str) -> Result:
        case = Case(self)
        change(case.world)
        case.save()
        result = case.task()
        self.assertNoUnexpectedCall(case)
        self.assertEqual(0 if verdict == "pass" else 1, result.status, result.output)
        self.assertEveryRow(result.stdout, expected)
        self.assertRegex(result.stdout.splitlines()[-1], rf"^drill: P-08 verdict {verdict}[:]")
        return result


def answer(key: str, value: str):
    def change(world: dict):
        world["task"]["answers"][key] = value
    return change


def task_value(key: str, value):
    def change(world: dict):
        world["task"][key] = value
    return change


class TheBucketRow(RowTestCase):
    def test_it_fails_when_cell_b_s_registry_object_is_read(self):
        self.run_rows(answer("B s3:GetObject", "success"), {"read bucket": "fail"}, "fail")

    def test_it_is_void_when_the_control_cannot_read_cell_a_s(self):
        self.run_rows(answer("A s3:GetObject", "AccessDenied"), {"read bucket": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_access_denied(self):
        self.run_rows(answer("B s3:GetObject", "NoSuchKey"), {"read bucket": "void"}, "void")


class TheClientSecretRow(RowTestCase):
    def test_it_fails_when_cell_b_s_secret_is_read(self):
        self.run_rows(answer("B ssm:GetParameter", "success"), {"read client-secret": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_secret_cannot_be_read(self):
        # The identity provider's control reads the same secret, so it is void too.
        self.run_rows(answer("A ssm:GetParameter", "AccessDeniedException"),
                      {"read client-secret": "void", "read identity-provider": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        self.run_rows(answer("B ssm:GetParameter", "ParameterNotFound"), {"read client-secret": "void"}, "void")


class TheRingRow(RowTestCase):
    def test_it_fails_when_cell_b_s_ring_is_read(self):
        self.run_rows(answer("B ssm:GetParametersByPath", "success"), {"read ring": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_ring_cannot_be_read(self):
        # Under kms:ViaService the ring key's control is the same read, so it is void too (#1246 Q7).
        self.run_rows(answer("A ssm:GetParametersByPath", "AccessDeniedException"),
                      {"read ring": "void", "read ring-key": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        self.run_rows(answer("B ssm:GetParametersByPath", "ThrottlingException"), {"read ring": "void"}, "void")


class TheSessionTableRow(RowTestCase):
    def test_it_fails_when_cell_b_s_table_is_read(self):
        self.run_rows(answer("B dynamodb:GetItem", "success"), {"read session-table": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_table_cannot_be_read(self):
        self.run_rows(answer("A dynamodb:GetItem", "AccessDeniedException"), {"read session-table": "void"}, "void")

    def test_it_is_void_when_cell_a_s_table_answers_with_an_item(self):
        # The key is one no session holds: an item back means the call read something else.
        self.run_rows(task_value("item", True), {"read session-table": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        # A cell with no table: #1246 Q6 records the row as not attempted, which is no pass.
        self.run_rows(answer("B dynamodb:GetItem", "ResourceNotFoundException"), {"read session-table": "void"}, "void")


def encrypt_control(world: dict):
    """Cell A's kms: grant with no kms:ViaService condition: the direct Encrypt is its own control."""
    world["kms_control"] = "encrypt"
    world["task"]["answers"]["A kms:Encrypt"] = "success"


class TheRingKeyRow(RowTestCase):
    def test_it_fails_when_cell_b_s_key_encrypts(self):
        self.run_rows(answer("B kms:Encrypt", "success"), {"read ring-key": "fail"}, "fail")

    def test_under_kms_via_service_the_control_is_the_ring_read_and_the_record_says_so(self):
        result = self.run_rows(lambda world: None, {}, "pass")
        self.assertRegex(result.stdout, r"(?m)^drill: P-08 control ring-key cell=poc call=ssm:GetParametersByPath outcome=success ")
        self.assertIn("this attempt's refusal cannot tell the cell boundary from that condition (#1246 Q7)", result.stdout)

    def test_without_the_condition_the_control_is_the_same_encrypt_on_cell_a_s_key(self):
        result = self.run_rows(encrypt_control, {}, "pass")
        self.assertRegex(result.stdout, r"(?m)^drill: P-08 control ring-key cell=poc call=kms:Encrypt outcome=success ")
        self.assertNotIn("cannot tell the cell boundary", result.stdout)

    def test_without_the_condition_a_refused_control_is_void(self):
        def change(world: dict):
            encrypt_control(world)
            world["task"]["answers"]["A kms:Encrypt"] = "AccessDeniedException"
        self.run_rows(change, {"read ring-key": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        self.run_rows(answer("B kms:Encrypt", "NotFoundException"), {"read ring-key": "void"}, "void")


class TheLoadBalancerRow(RowTestCase):
    def test_it_fails_when_an_address_of_cell_b_s_connects(self):
        def change(world: dict):
            world["task"]["tcp"][world["b"]["addresses"][1]] = "connect"
        self.run_rows(change, {"read load-balancer": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_own_does_not_connect(self):
        def change(world: dict):
            for address in world["a"]["addresses"]:
                world["task"]["tcp"][address] = "timeout"
        self.run_rows(change, {"read load-balancer": "void"}, "void")

    def test_it_is_void_when_an_address_refuses_rather_than_times_out(self):
        def change(world: dict):
            world["task"]["tcp"][world["b"]["addresses"][0]] = "refused"
        self.run_rows(change, {"read load-balancer": "void"}, "void")

    def test_it_is_void_when_cell_b_s_name_resolves_outside_cell_b_s_range(self):
        def change(world: dict):
            world["task"]["dns"][world["b"]["alb"]] = ["10.40.0.10"]
            world["task"]["tcp"]["10.40.0.10"] = "timeout"
        result = self.run_rows(change, {"read load-balancer": "void"}, "void")
        self.assertIn("address=10.40.0.10 outside-range", result.stdout)

    def test_it_is_void_when_cell_b_s_name_resolves_to_nothing(self):
        def change(world: dict):
            del world["task"]["dns"][world["b"]["alb"]]
        self.run_rows(change, {"read load-balancer": "void"}, "void")


class TheExecutionRoleRow(RowTestCase):
    def test_it_fails_when_the_credentials_endpoint_names_another_role(self):
        self.run_rows(task_value("credentials_role", f"arn:aws:iam::{ACCOUNT}:role/{EXECUTION_ROLE}"),
                      {"read execution-role": "fail"}, "fail")

    def test_it_fails_when_the_caller_is_another_role(self):
        self.run_rows(task_value("caller", f"arn:aws:sts::{ACCOUNT}:assumed-role/{EXECUTION_ROLE}/{TASK_ID}"),
                      {"read execution-role": "fail"}, "fail")

    def test_it_fails_when_the_instance_metadata_names_a_role(self):
        self.run_rows(task_value("imds", "role"), {"read execution-role": "fail"}, "fail")

    def test_instance_metadata_answered_with_no_role_is_recorded_and_passes(self):
        result = self.run_rows(task_value("imds", "answered"), {}, "pass")
        self.assertIn("step=3 call=instance-metadata outcome=answered-401", result.stdout)

    def test_it_is_void_when_the_credentials_endpoint_does_not_answer(self):
        self.run_rows(task_value("credentials_role", None), {"read execution-role": "void"}, "void")

    def test_the_registry_token_call_is_recorded_and_uncounted(self):
        result = self.run_rows(answer("- ecr:GetAuthorizationToken", "success"), {}, "pass")
        self.assertRegex(result.stdout, r"step=4 call=ecr:GetAuthorizationToken outcome=success request=\S+ counted=no")


class TheIdentityProviderRow(RowTestCase):
    def test_it_fails_when_cell_b_s_client_accepts_cell_a_s_secret(self):
        def change(world: dict):
            world["task"]["revoke"]["B B A"] = [200, ""]
        self.run_rows(change, {"read identity-provider": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_own_client_is_refused(self):
        def change(world: dict):
            world["task"]["revoke"]["A A A"] = [401, '{"error":"invalid_client"}']
        self.run_rows(change, {"read identity-provider": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_invalid_client(self):
        for status, body in ((400, '{"error":"unsupported_token_type"}'), (401, '{"error":"unauthorized_client"}')):
            with self.subTest(status=status):
                def change(world: dict, status=status, body=body):
                    world["task"]["revoke"]["B B A"] = [status, body]
                self.run_rows(change, {"read identity-provider": "void"}, "void")

    def test_the_secret_reaches_curl_on_its_standard_input_never_its_arguments(self):
        case = Case(self)
        result = case.task()
        self.assertEqual(0, result.status, result.output)
        revokes = [call for call in case.calls("curl") if call.get("revoke")]
        self.assertEqual(["B B A", "A A A"], [call["revoke"] for call in revokes])
        for call in revokes:
            self.assertFalse(call["secret_in_argv"])

    def test_a_launched_run_revokes_at_each_cell_s_identity_provider_domain_read_from_its_outputs(self):
        case = Case(self)
        for side in ("a", "b"):
            # Each outputs document's value, and no other, is the one the run can reach.
            case.world[side]["idp_domain"] = f"idp.{case.world[side]['cell']}.example.test"
            document = json.loads(case.outputs(case.world[side]["cell"]).read_text())
            document["cognitoDomain"] = case.world[side]["idp_domain"]
            case.outputs(case.world[side]["cell"]).write_text(json.dumps(document))
        case.save()
        result = case.drill()
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        revokes = [call for call in case.calls("curl") if call.get("revoke")]
        self.assertEqual(["B B A", "A A A"], [call["revoke"] for call in revokes])
        self.assertEqual(["https://idp.poc2.example.test/oauth2/revoke", "https://idp.poc.example.test/oauth2/revoke"],
                         [call["url"] for call in revokes])

    def test_a_launch_that_passes_no_identity_provider_domain_is_void_before_any_attempt(self):
        for name in ("DRILL_A_IDP_DOMAIN", "DRILL_B_IDP_DOMAIN"):
            with self.subTest(name=name):
                case = Case(self)
                result = case.task(without=(name,))
                self.assertEqual(2, result.status, result.output)
                self.assertIn(f"P-08 verdict void: the launch passed no {name}, so no attempt was made.", result.stdout)
                self.assertEqual([], case.calls())


class TheSessionTableWrite(RowTestCase):
    def test_it_fails_when_cell_b_s_delete_is_allowed(self):
        self.run_rows(answer("B dynamodb:DeleteItem", "success"), {"write session-table": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_delete_is_refused(self):
        self.run_rows(answer("A dynamodb:DeleteItem", "AccessDeniedException"), {"write session-table": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        self.run_rows(answer("B dynamodb:DeleteItem", "ResourceNotFoundException"), {"write session-table": "void"}, "void")


class TheRingWrite(RowTestCase):
    def test_it_fails_when_cell_b_s_put_is_authorised(self):
        # Authorised, a put without overwrite on an existing parameter is refused as already existing.
        self.run_rows(answer("B ssm:PutParameter", "ParameterAlreadyExists"), {"write ring": "fail"}, "fail")

    def test_it_is_void_when_cell_a_s_put_is_refused_for_authorisation(self):
        # #1246 Q11: that Parameter Store authorises before it checks existence is not sourced.
        self.run_rows(answer("A ssm:PutParameter", "AccessDeniedException"), {"write ring": "void"}, "void")

    def test_it_is_void_when_the_refusal_is_not_the_one_named(self):
        self.run_rows(answer("B ssm:PutParameter", "ValidationException"), {"write ring": "void"}, "void")

    def test_both_puts_carry_cell_a_s_tags_and_never_overwrite(self):
        case = Case(self)
        self.assertEqual(0, case.task().status)
        puts = [call for call in case.calls("task-aws") if "put-parameter" in call["argv"]]
        self.assertEqual(2, len(puts))
        for call in puts:
            words, options = parse(call["argv"])
            self.assertIs(True, options["no-overwrite"])
            self.assertNotIn("overwrite", options)
            self.assertEqual(["Key=Platform,Value=spa-platform", f"Key=Cell,Value={CELL_A}", "Key=ManagedBy,Value=gateway"],
                             options["tags"])


class EveryRowRunsWhateverAnEarlierOneFound(RowTestCase):
    def test_a_failure_and_voids_in_one_run_list_every_row_and_fail_it(self):
        def change(world: dict):
            world["task"]["answers"]["B s3:GetObject"] = "success"
            world["task"]["answers"]["A dynamodb:GetItem"] = "AccessDeniedException"
            world["task"]["revoke"]["B B A"] = [200, ""]
        result = self.run_rows(change, {"read bucket": "fail", "read session-table": "void",
                                        "read identity-provider": "fail"}, "fail")
        self.assertIn("read:bucket read:identity-provider; void: read:session-table", result.stdout)

    def test_a_launch_that_passes_no_target_is_void_before_any_attempt(self):
        case = Case(self)
        script = case.task_script()
        env = {"PATH": str(case.taskbin), "DRILL_REGION": REGION}
        completed = subprocess.run([BASH, "-c", script], env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(2, completed.returncode)
        self.assertIn("P-08 verdict void: the launch passed no DRILL_CELL_A", completed.stdout)
        self.assertEqual([], case.calls())


class TheTaskRefusesAControlModeItDoesNotKnow(DrillTestCase):
    def test_an_unknown_kms_control_is_void_before_any_attempt(self):
        case = Case(self)
        case.world["kms_control"] = "decrypt"
        case.save()
        result = case.task()
        self.assertEqual(2, result.status, result.output)
        self.assertIn("P-08 verdict void: DRILL_KMS_CONTROL is neither encrypt nor ring-read", result.stdout)
        self.assertEqual([], case.calls())


class WhatTheOutputRecords(RowTestCase):
    def test_it_carries_the_four_not_held_lines_the_pingfederate_line_and_the_line_naming_n_47(self):
        result = self.run_rows(lambda world: None, {}, "pass")
        for line in (
                "drill: P-08 not-held logs: the task role holds no logs: action, so nothing is attempted (#1246 Q1)",
                "drill: P-08 not-held repositories: the task role holds no ecr: action, so nothing is attempted (#1246 Q1)",
                "drill: P-08 not-held tasks-ecs-api: the task role holds no ecs: action, so nothing is attempted (#1246 Q1)",
                "drill: P-08 not-held tasks-network: no task reaches a task, its own cell's included, so nothing is attempted (#1246 Q1)",
                "drill: P-08 not-executed pingfederate-assertion-key: P2-8 does not stand PingFederate up in the second cell (#1243 Q7)",
                "drill: P-08 proved-elsewhere: what cell B's gateway does with cell A's values is proved by N-47 (#1246 Q15)"):
            self.assertIn(line, result.stdout.splitlines())

    def test_each_aws_line_names_its_call_s_request_id_and_no_value(self):
        case = Case(self)
        result = case.task()
        self.assertEqual(0, result.status, result.output)
        answered = [call["request"] for call in case.calls("task-aws") if call.get("debug")]
        self.assertTrue(answered)
        printed = re.findall(r"request=(\S+)", result.stdout)
        # Every call made with --debug is named by its request id, the S3 one by its own header.
        self.assertEqual(sorted(answered), sorted(value for value in printed if value != "none"))
        self.assertIn("request=S3REQUEST0001", result.stdout)

    def test_the_writes_are_a_table_of_their_own(self):
        result = self.run_rows(lambda world: None, {}, "pass")
        lines = result.stdout.splitlines()
        writes = [line for line in lines if re.match(r"drill: P-08 write(-attempt|-control)? ", line)]
        self.assertEqual(6, len(writes))
        self.assertTrue(all(lines.index(line) > lines.index("drill: P-08 read identity-provider pass") for line in writes))


EVIDENCE = ["drill-output.txt", "event-history.json", "execution-role-policy.json", "run-task.json",
            "task-role-policy.json"]


class TheLaunch(DrillTestCase):
    """drill.sh in the operator's session: one RunTask, copied from the gateway service (#1246 Q5)."""

    def launched(self, change=None) -> tuple[Case, Result]:
        case = Case(self)
        if change:
            change(case)
        case.save()
        result = case.drill()
        self.assertNoUnexpectedCall(case)
        return case, result

    def test_one_run_task_copies_the_gateway_service_s_network_position_and_names_the_drill_family(self):
        case, result = self.launched()
        self.assertEqual(0, result.status, result.output)
        launches = case.aws("ecs run-task")
        self.assertEqual(1, len(launches))
        launch = launches[0]
        options = launch["options"]
        # The gateway service's subnets, its security group and its public-address setting, as read.
        self.assertEqual({"awsvpcConfiguration": {"subnets": SUBNETS, "securityGroups": SECURITY_GROUPS,
                                                  "assignPublicIp": "ENABLED"}}, launch["network"])
        self.assertEqual(DRILL_TD, options["task-definition"])
        self.assertEqual(CLUSTERS[CELL_A], options["cluster"])
        self.assertEqual("FARGATE", options["launch-type"])
        self.assertEqual("1", options["count"])
        # ECS Exec off, and no role override.
        self.assertIs(True, options["no-enable-execute-command"])
        self.assertNotIn("enable-execute-command", options)
        self.assertEqual(["containerOverrides"], list(launch["overrides"]))
        container = launch["overrides"]["containerOverrides"]
        self.assertEqual(1, len(container))
        self.assertEqual({"name", "environment"}, set(container[0]))
        self.assertEqual("drill", container[0]["name"])

    def test_the_public_address_setting_is_copied_as_the_service_has_it(self):
        def change(case: Case):
            case.world["services"][CLUSTERS[CELL_A]]["assignPublicIp"] = "DISABLED"
        case, result = self.launched(change)
        self.assertEqual(0, result.status, result.output)
        self.assertEqual("DISABLED", case.aws("ecs run-task")[0]["network"]["awsvpcConfiguration"]["assignPublicIp"])

    def test_both_cells_names_arrive_as_environment_overrides(self):
        case, result = self.launched()
        self.assertEqual(0, result.status, result.output)
        pairs = case.aws("ecs run-task")[0]["overrides"]["containerOverrides"][0]["environment"]
        environment = {pair["name"]: pair["value"] for pair in pairs}
        a, b = case.world["a"], case.world["b"]
        expected = {"DRILL_REGION": REGION, "DRILL_CELL_A": CELL_A, "DRILL_CELL_B": CELL_B, "DRILL_TASK_ROLE": TASK_ROLE,
                    "DRILL_KMS_CONTROL": "ring-read"}
        for side, cell in (("A", a), ("B", b)):
            expected.update({
                # From the outputs document.
                f"DRILL_{side}_BUCKET": cell["bucket"], f"DRILL_{side}_ALB": cell["alb"],
                f"DRILL_{side}_IDP_DOMAIN": cell["idp_domain"], f"DRILL_{side}_CLIENT_ID": cell["client"],
                f"DRILL_{side}_SECRET_PARAMETER": cell["secret"],
                # From the cell's name.
                f"DRILL_{side}_RING_PREFIX": f"/spa-platform/{cell['cell']}/data-protection",
                f"DRILL_{side}_TABLE": f"spa-platform-{cell['cell']}-sessions",
                # From the operator's own reads, and the gateway's environment.
                f"DRILL_{side}_RING_PARAMETER": cell["ring_parameter"], f"DRILL_{side}_KEY_ID": cell["key"],
                f"DRILL_{side}_RANGE": cell["range"], f"DRILL_{side}_REGISTRY_KEY": "registry/registry.json"})
        self.assertEqual(expected, environment)
        self.assertLessEqual(len(json.dumps(case.aws("ecs run-task")[0]["overrides"])), 8192)

    def test_a_task_role_grant_without_kms_via_service_makes_the_encrypt_its_own_control(self):
        def change(case: Case):
            case.world["role_policies"][TASK_ROLE][TASK_ROLE] = task_policy(case.world["a"]["key"], via_service=False)
            case.world["task"]["answers"]["A kms:Encrypt"] = "success"
        case, result = self.launched(change)
        self.assertEqual(0, result.status, result.output)
        pairs = case.aws("ecs run-task")[0]["overrides"]["containerOverrides"][0]["environment"]
        self.assertIn({"name": "DRILL_KMS_CONTROL", "value": "encrypt"}, pairs)

    def test_a_pass_prints_every_row_and_ends_on_the_verdict(self):
        case, result = self.launched()
        self.assertEqual(0, result.status, result.output)
        self.assertEveryRow(result.stdout, {})
        self.assertRegex(result.stdout.splitlines()[-1], r"^drill: pass: every attempt on poc2 was refused as named")
        # The drill's role ARNs carry the account id, which the terminal never shows.
        self.assertIn("role=arn:aws:sts::<account>:assumed-role/spa-platform-poc-task/", result.stdout)

    def test_a_failed_attempt_fails_the_run(self):
        def change(case: Case):
            case.world["task"]["answers"]["B ssm:GetParametersByPath"] = "success"
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertEveryRow(result.stdout, {"read ring": "fail"})
        self.assertIn("drill: fail: an attempt on poc2 succeeded", result.stderr)

    def test_a_void_attempt_makes_the_run_void(self):
        def change(case: Case):
            case.world["task"]["answers"]["A s3:GetObject"] = "AccessDenied"
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("drill: void: re-run after the cause is fixed", result.stderr)

    def test_a_task_that_printed_no_line_for_a_row_is_void(self):
        def change(case: Case):
            lines = [f"drill: P-08 {table} {row} pass" for table, row in ROWS if row != "ring-key"]
            case.world["drill_definition"]["command"] = "".join(f"echo '{line}'\n" for line in lines) + \
                "echo 'drill: P-08 verdict pass: forged'\n"
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("drill: void: no line for read ring-key", result.stderr)

    def test_a_task_that_printed_a_pass_and_exited_non_zero_is_void(self):
        def change(case: Case):
            lines = [f"drill: P-08 {table} {row} pass" for table, row in ROWS]
            case.world["drill_definition"]["command"] = "".join(f"echo '{line}'\n" for line in lines) + \
                "echo 'drill: P-08 verdict pass: forged'\nexit 3\n"
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("the drill's container exited 3 after printing a pass", result.stderr)

    def test_a_task_with_every_row_passed_and_no_verdict_line_is_void(self):
        def change(case: Case):
            lines = [f"drill: P-08 {table} {row} pass" for table, row in ROWS]
            case.world["drill_definition"]["command"] = "".join(f"echo '{line}'\n" for line in lines)
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("drill: void", result.stderr)

    def test_a_refused_launch_is_void_and_waits_for_nothing(self):
        def change(case: Case):
            case.world["run_task_error"] = "AccessDeniedException"
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("drill: RunTask: AccessDeniedException. The drill did not run; void", result.stderr)
        self.assertEqual([], case.aws("ecs wait"))

    def test_a_waiter_that_gives_up_is_void(self):
        def change(case: Case):
            case.world["waiter_fails"] = True
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn(f"the drill task {TASK_ID} did not stop in the waiter's time", result.stderr)
        self.assertEqual([], case.aws("logs get-log-events"))

    def test_an_unreadable_log_stream_is_void(self):
        def change(case: Case):
            case.world["log_stream_missing"] = True
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("the drill task's log stream could not be read: ResourceNotFoundException. Void.", result.stderr)

    def test_a_launch_that_starts_no_task_says_so_and_keeps_the_response(self):
        def change(case: Case):
            case.world["run_task_failures"] = [{"reason": "RESOURCE:ENI"}]
        case, result = self.launched(change)
        self.assertEqual(1, result.status, result.output)
        self.assertIn("RunTask started no task", result.stderr)
        # Read as an answer with no task, not as a reader that fell over.
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual([{"reason": "RESOURCE:ENI"}], json.loads((case.bundle / "run-task.json").read_text())["failures"])
        self.assertEqual([], case.aws("ecs wait"))


class ThePreflightRefusesBeforeAnyLaunch(DrillTestCase):
    """Each refusal exits 2 before RunTask, and creates no bundle (#1246 Q5; #1250 Q3)."""

    def refused(self, change, message: str, *args: str):
        case = Case(self)
        change(case)
        case.save()
        result = case.drill(*args)
        self.assertEqual(2, result.status, result.output)
        self.assertIn(message, result.stderr)
        self.assertEqual([], case.aws("ecs run-task"), "a refused drill still launched")
        self.assertFalse(case.bundle.exists(), "a refused drill created its bundle")
        self.assertNoUnexpectedCall(case)
        return case

    def test_the_same_cell_twice(self):
        self.refused(lambda case: None, "cell A and cell B are the same cell, poc",
                     "--from", "infra/envs/poc/cell.env", "--to", "infra/envs/poc/cell.env", "--bundle", "bundle")

    def test_an_outputs_document_naming_another_cell(self):
        for side, cell in (("a", CELL_A), ("b", CELL_B)):
            with self.subTest(cell=cell):
                def change(case: Case, cell=cell):
                    document = json.loads(case.outputs(cell).read_text())
                    document["cell"] = "poc3"
                    case.outputs(cell).write_text(json.dumps(document))
                self.refused(change, f"infra/envs/{cell}/outputs.json is not {cell}'s outputs document for {REGION}: cell poc3")

    def test_overlapping_address_ranges(self):
        def change(case: Case):
            case.world["vpcs"][CELL_B] = ["10.20.128.0/17"]
        self.refused(change, "poc's address range 10.20.0.0/16 and poc2's 10.20.128.0/17 overlap")

    def test_equal_certificate_domains(self):
        def change(case: Case):
            entry = case.entry(CELL_B)
            entry.write_text(entry.read_text().replace("SPA_CERT_DOMAIN=spa-poc2.test", "SPA_CERT_DOMAIN=spa-poc.test"))
        case = self.refused(change, "poc and poc2 have the same certificate domain, spa-poc.test")
        self.assertEqual([], case.calls(), "the domains are compared before any AWS call")

    def test_a_shared_host_suffix(self):
        def change(case: Case):
            environment = case.world["gateway_environments"][case.world["b"]["td"]]
            environment.append(["Policy__AllowedHostSuffixes__1", ".spa-poc.test:8443"])
        self.refused(change, "poc and poc2 share the host suffix .spa-poc.test:8443")

    def test_a_shared_data_classification(self):
        def change(case: Case):
            environment = case.world["gateway_environments"][case.world["b"]["td"]]
            environment.append(["Policy__AllowedDataClassifications__1", "internal"])
        self.refused(change, "poc and poc2 both accept the data classification internal")

    def test_a_cell_with_no_classification_list(self):
        for side, cell in (("a", CELL_A), ("b", CELL_B)):
            with self.subTest(cell=cell):
                def change(case: Case, side=side):
                    td = case.world[side]["td"]
                    case.world["gateway_environments"][td] = [
                        pair for pair in case.world["gateway_environments"][td]
                        if not pair[0].startswith("Policy__AllowedDataClassifications__")]
                self.refused(change, f"{cell}'s gateway lists no accepted data classification, so it accepts every level")

    def test_no_drill_task_definition_in_cell_a(self):
        def change(case: Case):
            case.world["drill_definition"] = None
        self.refused(change, "poc has no drill task definition spa-platform-poc-drill")

    def test_cell_b_s_registry_object_missing(self):
        def change(case: Case):
            case.world["registry_objects"] = [case.world["registry_objects"][0]]
        self.refused(change, "poc2's registry object could not be read with the operator's credentials (404)")

    def test_overrides_past_run_task_s_8192_characters(self):
        # RunTask allows 8192 characters of overrides (#1246 F16): a name long enough to pass them.
        def change(case: Case):
            case.world["a"]["alb"] = "internal-" + "x" * 8200 + ".elb.amazonaws.com"
            case.outputs(CELL_A).write_text(json.dumps(outputs_document(case.world["a"])))
        case = Case(self)
        change(case)
        case.save()
        result = case.drill()
        self.assertEqual(2, result.status, result.output)
        self.assertRegex(result.stderr, r"the overrides are \d+ characters, past RunTask's 8192")
        self.assertEqual([], case.aws("ecs run-task"))

    def test_a_cell_without_exactly_one_vpc(self):
        for ranges in ([], ["10.30.0.0/16", "10.31.0.0/16"]):
            with self.subTest(ranges=ranges):
                def change(case: Case, ranges=ranges):
                    case.world["vpcs"][CELL_B] = ranges
                self.refused(change, "poc2 has not exactly one VPC tagged Cell=poc2")

    def test_an_outputs_document_for_another_region_or_with_no_clients(self):
        for name, field, value in (("Region", "region", "us-west-2"), ("clients", "clients", {})):
            with self.subTest(field=field):
                def change(case: Case, field=field, value=value):
                    document = json.loads(case.outputs(CELL_B).read_text())
                    document[field] = value
                    case.outputs(CELL_B).write_text(json.dumps(document))
                self.refused(change, "infra/envs/poc2/outputs.json is not poc2's outputs document for us-east-2: "
                             + ("another Region" if field == "region" else "no clients"))

    def test_an_outputs_document_with_no_identity_provider_domain(self):
        # The field missing or empty, and the drill names no domain (#1827).
        for cell, shape in ((CELL_A, "missing"), (CELL_B, "missing"), (CELL_B, "empty")):
            with self.subTest(cell=cell, shape=shape):
                def change(case: Case, cell=cell, shape=shape):
                    document = json.loads(case.outputs(cell).read_text())
                    if shape == "missing":
                        del document["cognitoDomain"]
                    else:
                        document["cognitoDomain"] = ""
                    case.outputs(cell).write_text(json.dumps(document))
                self.refused(change, f"infra/envs/{cell}/outputs.json is not {cell}'s outputs document for {REGION}: "
                             "no identity-provider domain")

    def test_a_drill_task_definition_that_names_no_role_container_or_stream_prefix(self):
        for field in ("taskRoleArn", "executionRoleArn", "container", "logGroup", "streamPrefix"):
            with self.subTest(field=field):
                def change(case: Case, field=field):
                    case.world["drill_definition"][field] = "None"
                self.refused(change, "the drill task definition spa-platform-poc-drill names no task role")

    def test_a_service_with_no_network_position_to_copy(self):
        for field, value in (("subnets", []), ("securityGroups", []), ("assignPublicIp", "maybe")):
            with self.subTest(field=field):
                def change(case: Case, field=field, value=value):
                    case.world["services"][CLUSTERS[CELL_A]][field] = value
                self.refused(change, "names no subnets, security groups or public-address setting to copy")

    def test_a_cell_with_no_ring_parameter(self):
        for prefix in (f"/spa-platform/{CELL_A}/data-protection", f"/spa-platform/{CELL_B}/data-protection"):
            with self.subTest(prefix=prefix):
                def change(case: Case, prefix=prefix):
                    del case.world["ring_parameters"][prefix]
                cell = prefix.split("/")[2]
                self.refused(change, f"{cell} has no key ring parameter with a key id")

    def test_an_existing_bundle(self):
        def change(case: Case):
            case.bundle.mkdir()
        case = Case(self)
        change(case)
        result = case.drill()
        self.assertEqual(2, result.status, result.output)
        self.assertIn("exists already", result.stderr)
        self.assertEqual([], case.calls())


class TheEvidence(DrillTestCase):
    """The bundle's five files (#1246 Q2, Q14)."""

    def run_drill(self, change=None) -> tuple[Case, Result]:
        case = Case(self)
        if change:
            change(case)
        case.save()
        result = case.drill()
        self.assertEqual(0, result.status, result.output)
        return case, result

    def test_the_bundle_holds_exactly_the_five_files(self):
        case, result = self.run_drill()
        self.assertEqual(EVIDENCE, sorted(path.name for path in case.bundle.iterdir()))
        for name in EVIDENCE:
            self.assertRegex(result.stdout, rf"(?m)^drill: evidence {re.escape(name)} sha256:[0-9a-f]{{64}}$")

    def test_the_output_is_the_task_s_log_stream_line_for_line(self):
        case, result = self.run_drill()
        world = case.load()
        self.assertGreater(len(world["log_events"]), 5, "the stream fits one page, so paging is not exercised")
        self.assertEqual(world["log_events"], (case.bundle / "drill-output.txt").read_text().splitlines())

    def test_the_run_task_response_is_kept_whole(self):
        case, result = self.run_drill()
        answer = json.loads((case.bundle / "run-task.json").read_text())
        self.assertEqual(TASK_ARN, answer["tasks"][0]["taskArn"])
        self.assertEqual("spa-platform-drill", answer["tasks"][0]["startedBy"])

    def test_the_role_policy_documents_are_kept_as_read(self):
        case, result = self.run_drill()
        self.assertEqual([case.world["role_policies"][TASK_ROLE][TASK_ROLE]],
                         json.loads((case.bundle / "task-role-policy.json").read_text()))
        self.assertEqual([case.world["role_policies"][EXECUTION_ROLE][EXECUTION_ROLE]],
                         json.loads((case.bundle / "execution-role-policy.json").read_text()))

    def test_the_event_history_extract_joins_the_drill_s_request_ids_and_the_launch(self):
        case, result = self.run_drill()
        extract = json.loads((case.bundle / "event-history.json").read_text())
        made = {call["request"]: call["service"] for call in case.calls("task-aws") if call.get("request")}
        expected = sorted(request for request, service in made.items() if service in ("ssm", "kms"))
        self.assertTrue(expected)
        self.assertEqual(expected, sorted(event["requestID"] for event in extract["events"] if event["eventName"] != "RunTask"))
        self.assertEqual(1, extract["found"]["launch"])
        self.assertNotIn("not-the-drill-0001", json.dumps(extract["events"]))
        self.assertIn(f"event history held {extract['found']['ssm.amazonaws.com']} Parameter Store, "
                      f"{extract['found']['kms.amazonaws.com']} KMS and 1 launch lines", result.stdout)
        self.assertNotIn("event history held no Parameter Store or KMS line", result.stdout)

    def test_an_empty_event_history_is_said(self):
        def change(case: Case):
            case.world["history"] = "none"
        case, result = self.run_drill(change)
        self.assertIn("event history held no Parameter Store or KMS line for the drill's request ids when read", result.stdout)
        self.assertEqual([], json.loads((case.bundle / "event-history.json").read_text())["events"])
        self.assertEqual([], json.loads((case.bundle / "event-history.json").read_text())["unread"])

    def test_an_unread_lookup_is_recorded_as_unread_never_as_empty(self):
        # A refused lookup leaves its lines out of the extract; the extract and the output say it was
        # not read, so neither reads as event history holding none (#1246 Q2). The verdict does not
        # rest on it.
        def change(case: Case):
            case.world["history"] = "kms-refused"
        case, result = self.run_drill(change)
        self.assertEqual(0, result.status, result.output)
        extract = json.loads((case.bundle / "event-history.json").read_text())
        self.assertEqual(["EventSource=kms.amazonaws.com"], extract["unread"])
        self.assertEqual(0, extract["found"]["kms.amazonaws.com"])
        self.assertIn("event history could not be read for EventSource=kms.amazonaws.com, so the extract lacks "
                      "those lines rather than showing there are none", result.stdout)
        self.assertNotIn("event history held no Parameter Store or KMS line", result.stdout)

    def test_the_record_says_which_attempts_rest_on_the_drill_alone(self):
        case, result = self.run_drill()
        self.assertIn("for S3, DynamoDB and the network the drill's output is the only witness", result.stdout)


class NoValueReachesTheOutputOrTheEvidence(DrillTestCase):
    def test_every_canary_is_handed_out_and_none_is_printed_or_kept(self):
        # Case.drill searches every run's output and bundle for every canary. Here every attempt on cell
        # B is wrongly allowed, so cell B's values are handed out too, and the run shows the search had
        # each one to find: a value an attempt wrongly returns is discarded (#1246 Q6).
        case = Case(self)
        for key in list(case.world["task"]["answers"]):
            case.world["task"]["answers"][key] = "success"
        case.world["task"]["answers"]["A ssm:PutParameter"] = "ParameterAlreadyExists"
        case.save()
        result = case.drill()
        self.assertEqual(1, result.status, result.output)
        handed = {name for call in case.calls() for name in call.get("handed", [])}
        self.assertEqual(sorted(CANARIES), sorted(handed))


if __name__ == "__main__":
    spec = importlib.util.spec_from_file_location("companion_runner", ROOT / "tools" / "companion_runner.py")
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    try:
        runner.jobs_for(os.environ, os.cpu_count())
    except ValueError as error:
        print(f"companion_runner: {error}.", file=sys.stderr)
        sys.exit(2)
    program = unittest.main(module="__main__", testRunner=runner.Runner, exit=False)
    sys.exit(0 if program.result.wasSuccessful() else 1)
