# `modules/cell`

One cell: the deployment unit. A Phase 2 cell is one more instance of this module
(ADR-0012), which is why nothing here is named for the proof of concept and every
name carries `var.cell`.

## What is here

| File | Tickets | Holds |
| --- | --- | --- |
| `network.tf` | | The VPC, two public subnets in two zones, the internet gateway, one route table, the two security groups, and the VPC's default security group, adopted with no rule |
| `storage.tf` | #784, #1342, #1994 | The platform bucket and its policy, and the image repositories, `gateway` and each of `extra_repositories`, each scanning on push at the basic level with a lifecycle policy that keeps the five most recent tagged images and, by a rule ahead of that one, the five most recent under the reserved `served-` prefix `deploy.sh` gives a gateway image that has been in service, so the running image and the one in service before it survive failed deploys |
| `alb.tf` | | The internal load balancer, its one HTTPS listener, its one target group, and the lookup of the imported wildcard certificate |
| `ecs.tf` | #787, #1168, #1342 | The ECS cluster, the log group, the task environment, the gateway's container definition followed by `extra_containers`, the task definition and the service; behind `bastion`, the bastion's task definition and service |
| `iam.tf` | #787, #1168 | The two roles: the ECS agent's execution role and the gateway process's task role; behind `bastion`, the bastion task's role |
| `sessions.tf` | #338, #417 | The DynamoDB session table, planned only under `session_store = "dynamodb"` |

`tests/module.tftest.hcl` and `tests/network.tftest.hcl` check it against a mock
provider, with no credentials and no network beyond `terraform init`. The Terraform
test step in CI discovers both.

## Names and tags

Resources are named `spa-platform-{cell}` and its derivatives, matching
`infra/bootstrap`'s `name_prefix`. The exceptions come from
`contracts/infra-outputs.example.json`, which fixes them: the bucket is
`spa-platform-{cell}-{account id}-{region}-an`, the image repositories are
`spa-{cell}/gateway` and `spa-{cell}/{name}` for each of `extra_repositories`, and the load balancer and its target
group are `spa-{cell}`. The last is also forced: both names are capped at 32
characters, and `spa-platform-{cell}` reaches 35 at the cell name's maximum length.

The module sets no provider and so no tags. The calling root applies `Platform`,
`Cell` and `ManagedBy` through `default_tags`, as `contracts/resource-tags.md`
requires; resources here add only `Name`, which merges with those three.

## The bucket's name

The bucket is created in S3's account regional namespace, which no other account can
create a bucket in, so its name cannot be claimed between a teardown and the next
deployment (change request 1.5a). Its default name is
`spa-platform-<cell>-<account id>-<region>-an`. The name carries the namespace's
suffix, `-<account id>-<region>-an`, built from the account and Region the root's
provider points at, and `bucket_namespace = "account-regional"` is what opts in: the
suffix alone does not.

- **`bucket_name` overrides the name, not the namespace.** Empty means the
  convention. An override changes only what comes before the
  `-<account id>-<region>-an` suffix: it keeps this account's and Region's suffix, and
  the plan fails on one that does not. Otherwise the provider would refuse it only at apply,
  and Terraform would still create everything that does not depend on the bucket.
- **The plan fails, and never falls back to a global name,** when the name is longer
  than S3's 63 characters (the suffix counts, so the limit follows the Region), or the
  Region is one AWS does not offer the namespace in: Bahrain and the UAE.
- **The provider floor is 6.37,** the release that added `bucket_namespace`; init
  refuses an older one.
- **Nothing derives the name but `infra/bootstrap`.** Every consumer, `spactl`, the
  scripts and the task environment alike, reads the platform root's `bucket` output,
  which is the configured name and so known at plan. `infra/bootstrap` is the one that
  derives it, for the teardown role's and the CI plan role's grants, because it
  applies before the bucket exists; its tests plan this module and fail if the two
  drift.
- **`infra/bootstrap`'s `platform_bucket_name` keeps it in step with this module.**
  It is empty for the default name, and set to the same value as `bucket_name` when
  this module overrides the name.
- **The teardown role is `spa-platform-<cell>-teardown`,** created by
  `infra/bootstrap` and so outliving what it tears down (ADR-0014). Its name is
  derived from the cell, never configured, and its ARN comes from AWS: the platform
  root looks the role up by that name rather than assembling the string, and passes
  it first in `teardown_principal_arns`. The value the bucket policy names is the
  **role** ARN, never the `arn:aws:sts::<account>:assumed-role/<role>/<session>` form
  that `aws sts get-caller-identity` prints: `aws:PrincipalArn` carries the role ARN
  for a role session
  ([AWS](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-principalarn)),
  so the session form would match nothing and the deny would apply to teardown as
  well.

## What the network does not have

The cell has two shapes, set by one input, `multi_task` (#347). On its default,
`false`, the cell is Phase 1's: one task with a public address in the two public
subnets. Set to `true`, which needs `session_store = "dynamodb"`, it is #332 D6's
two-task cell: two tasks over two private subnets in two zones with no public
address, behind one NAT gateway. What follows is Phase 1's shape; the next section
is what the switch adds.

- **No NAT gateway.** The task sends 443 out from a public address. A NAT gateway
  costs more per month than everything else in the cell together.
- **No ingress from the internet.** The load balancer is internal and accepts 443
  from the task security group alone, which is the Session Manager tunnel's path,
  and the task security group accepts the gateway's port from the ALB security group
  alone. Those are two of the cell's four rules. `tests/network.tftest.hcl` fails on
  a fifth rule, an inline rule, a third group, or an address range on any rule but
  the task's 443 out, and P-01 in the platform root's tests fails on a NAT gateway,
  an instance or a database outside the gated forms it admits. The resource-type
  allowlist in `tests/module.tftest.hcl` fails on an instance, but names the gated
  types, so it cannot tell a gated one from an ungated one. All of them read the
  configuration (ADR-0016). P-06's deployed half, a connection from outside to the task's port
  timing out, runs against the applied cell at G3.
- **No rule in the default security group.** AWS creates one in every VPC, admitting
  all traffic from its own members, and puts some resources created without a group of
  their own into it, an EC2 instance for one. The module adopts it as
  `aws_default_security_group.cell` with both rule lists empty: the first apply
  strips it, and a rule added by hand later shows in the next plan.
- **No Local Zone.** The two subnets go in the first two zones by name, and the zone
  query asks only for zones that need no opt-in. A Local Zone's name sorts ahead of
  every Availability Zone in its Region, so without that filter, opting into one
  would move both subnets.
- **No VPC endpoint, flow log or IPv6 range** in Phase 1.
  The task's 443 goes out through its public address, and the S3 gateway endpoint
  belongs with Phase 2's private subnets.

## What the two-task cell adds

Under `multi_task = true` (#347, #332 D6):

- **Two private subnets**, at `cidrsubnet` indices 2 and 3 of `vpc_cidr`, one per
  zone, giving no public address on launch, so `vpc_cidr` must be /22 or larger. The
  service runs two tasks over them with no public address and with
  availability-zone rebalancing on; the load balancer stays in the public subnets.
  Fargate takes no placement strategy, so that one task runs in each zone is shown
  on the deployed cell (#348), not by the plan.
- **One NAT gateway** with its Elastic IP in the first zone's public subnet, and a
  private route table per zone routing `0.0.0.0/0` to it. It carries what has no
  gateway endpoint: Parameter Store, ECR, CloudWatch Logs, `ssmmessages` for the
  tunnel and the provider's OAuth endpoints. Zone failure is out of G6's scope
  (#332 F15); a NAT gateway per zone, or a regional one, is a new gateway and a
  route change on the tables that are already per zone. A regional one needs no
  public subnet ([AWS](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html)).
- **The S3 and DynamoDB gateway endpoints** on both private tables, with AWS's
  default policy, at no charge ([AWS](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html)).
  They are not a destination allowlist, which is a later hardening's.
- **The task's egress stays 443 alone**, and `ForwardedHeaders:TrustedNetworks` still
  names only the load balancer's public subnets, so no private subnet is trusted.
- **About $70.50 a month** for the whole cell left running, $0.10 an hour applied
  (#347 Q10), most of it the NAT gateway and its address: tear it down the same day.
  `tools/scripts/verify-teardown.sh` counts the NAT gateway, its address and the
  endpoints among what must be gone.
- **P-06's second sentence** reads, under this shape, as "the task has no public
  address" (#583): the first sentence holds under both.
- **Turning it on is an apply; turning it off is a teardown** (#1992). Turned on in
  place, the service moves last: it depends on the private routes, their table
  associations, the gateway endpoints and both roles' policies, so the new tasks
  start in subnets that already have a way out. Turned off in place, the order is
  wrong, and `depends_on` cannot correct it: these resources do not set
  `create_before_destroy`, so Terraform destroys what the new configuration drops
  before it updates what depended on it, and removes the private routes and subnets
  while the tasks still run in them. The tasks lose their way out, and AWS does not
  delete a subnet that still holds a network interface, as each task's does
  ([AWS](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-deleting.html)).
  So a cell leaves this shape only through teardown, which also deletes every
  release, registry version and session (`docs/runbooks/teardown.md`): run
  `tools/scripts/teardown.sh --yes`, then apply with `multi_task = false`.

Every rule and group description keeps to the characters EC2 accepts, which exclude
the apostrophe. EC2 refuses any other at apply, where no plan reaches.

## One gap the shared subnets leave

In Phase 1's shape the task sits in the load balancer's two subnets, so its own address falls inside
`ForwardedHeaders:TrustedNetworks`, which names those subnets. Whoever can open a
Session Manager session on the task can forward a port to the task's own address on
the gateway's port. That connection never leaves the task, so no security group sees
it, and the gateway trusts the `X-Forwarded-For` and `X-Forwarded-Proto` it carries.
A forward to 127.0.0.1 is not trusted, because the gateway clears the framework's
loopback proxies (`src/Platform.Security/PlatformForwardedHeaders.cs`). Phase 1 accepts
this. The register's entry is `docs/gaps.md` → GAP-1, which
holds who can reach it, the risk it leaves and what closes it; this section holds the
module's part, the path through the subnets.

## The load balancer

`contracts/runtime-contract.md` -> "In front of it" states what the gateway needs from
whatever stands in front of it. This listener is how this cell meets it: TLS ends here,
`Host` arrives as the browser sent it, every host reaches the gateway, and the health
check reads the path the contract names.

One listener, one target group, no listener rules (ADR-0010). Every host reaches the
gateway, which resolves the app by exact authority match.

- **Internal, HTTPS on 443 only.** TLS ends at the listener and the gateway is sent
  plain HTTP with `X-Forwarded-Proto: https`, as the contract requires. No port 80
  listener and no redirect: only the tunnel reaches it. This module pins a TLS 1.2/1.3
  policy as an implementation choice.
- **Host header preserved, invalid header fields dropped.** The gateway reads the
  `Host` the browser sent, port included, as the contract requires.
- **The certificate is found, not created.** `tools/scripts/poc/certs.sh import` puts
  `*.{certificate_domain}` into ACM tagged with this cell, and `alb.tf` looks it up by
  that domain, the `Cell` tag and the key types `certs.sh` searches. Run it before the
  first apply, or the plan fails on the lookup.
- **The idle timeout bounds every entry's `timeoutSeconds`.** `alb_idle_timeout_seconds`, 60 by
  default, is the load balancer's idle timeout. An entry's `timeoutSeconds` has to be shorter, or
  the load balancer cuts the call before the gateway answers it. Neither the module nor the gateway
  compares the two, so raise the input before activating an entry that needs longer. The module
  refuses anything but a whole number from 41 to 129. At 40 s or below, the load balancer could cut
  a logout, which may take 40 s, before the gateway clears the cookies. The contract keeps it below
  the gateway's 130 s keep-alive timeout, so the longest `timeoutSeconds` this cell can serve is
  128.
- **The health-check path follows the image.** `health_check_path` is `/` for the
  sample image and `/readyz` for the gateway, the path the contract names.

## The compute, and what a green plan does not say

The suites prove everything about the ECS half a plan can prove. They do not prove a
steady service, a healthy target, a successful image pull or a working tunnel, because
each of those needs the apply, and the apply needs credentials, a state bucket and a
deployment. **A green plan here is not a running cell.**

- **The task.** ARM64, 0.25 vCPU, 1 GB, Fargate only, in this cell's two public
  subnets with a public address, because the no-NAT design leaves that as the task's
  only route out; under `multi_task`, two of them in the private subnets with none. ECS
  Exec is off and the gateway's root filesystem is read-only (#787): the tunnel's
  hop is the bastion's task, below, so nothing in the shipping task is reachable for an
  incident, which uses the logs, `/readyz` and the bastion's network path (#780,
  answer 2). The task's one writable path is the gateway's `/tmp`, a volume of the
  task's own ephemeral storage (#780, answer 3). That the
  gateway's user can write there is not shown by a test here: ECS gives a task volume
  `0755` and the owner `root` unless the image says otherwise, and a write by
  `$APP_UID` is seen only on a running task. The sample image a fresh cell starts on
  cannot start on that `/tmp`: nginx-unprivileged runs as uid 101 and creates its temp
  directories there. `gateway_writable_root = true`, which
  `tools/scripts/poc/platform-tfvars.sh` writes beside the sample's pin, gives the
  gateway's container a writable root and no `/tmp` volume, the shape the sample ran
  on before #787; `deploy.sh` and `rollback.sh` apply the gateway with `false`, and
  the module refuses `true` beside any health check but `/` (#1380). The gateway's container drops every Linux
  capability (`capabilities.drop = ["ALL"]`) and runs an init process
  (`initProcessEnabled`), which forwards SIGTERM to `dotnet` and reaps zombies (#786);
  the process needs no capability, since it runs as its image's non-root user on a port
  above 1024. It also spells out the values ECS fills in when they are left out
  (`capabilities.add = []`, `hostPort`, its `/tmp` mount point's `readOnly = false`,
  and empty `systemControls` and `volumesFrom`), so the definition ECS reads back after
  an apply is the configured one and a re-plan replaces nothing (#1006).
- **Extra containers** (#1342). `extra_containers` appends container definitions to
  the task after the gateway's, each exactly as written; the module adds nothing to
  one, so its read-only root, hardening, log configuration and the values ECS fills
  in are the caller's, and the gateway's container shows each. An extra container
  shares the task's network namespace, so the gateway reaches it on loopback, and it
  **holds the task's role**: the role is the task's, so a sidecar can do whatever the
  gateway's role allows. Its image comes from a repository `extra_repositories` names
  or a public registry: the execution role pulls from this module's repositories and
  no other private one. With both inputs empty, the default, the task is the gateway
  alone and the module creates the `gateway` repository alone; the `ecr_repositories`
  output maps each repository's name to its URL, and `container_definitions` is the
  task's JSON.
- **The deployment.** One service, desired count 1 (2 under `multi_task`), circuit breaker on with rollback,
  minimum healthy 100% and maximum 200%, so a roll starts the replacement before it
  stops a task. The gateway's image is a variable with no default that names a tag:
  `deploy.sh` passes a digest and every other apply passes the digest already in
  state, which is what keeps a routine apply from moving a running image.
- **The shutdown** (#332 F1, #347). A roll stops a task in this order: the target
  group's `deregistration_delay`, 30 s, drains it, then ECS sends SIGTERM, then after
  the gateway container's `stopTimeout`, 30 s, SIGKILL. The gateway's own
  `ShutdownTimeout` is 25 s (`Platform.Hosting`, #363). Requests drain from the task
  during the 30 s, and the drain promises no refresh's completion. `ShutdownTimeout`
  exceeds the refresh holder's 20 s durable-write deadline, timed from its acquire's
  send (the 21 s lease less 1 s of skew), so a successful refresh admitted before the
  host is told to stop writes its rotated token before the host stops. The durable
  write is the promise, not every request's completion: F3b's failed or unknown write
  and F4's check-to-send pause are its exceptions, and a loser's wait is F2's and
  F3's, which no number here bounds (#332 F1; P2-3's second amendment, decision 2).
  `stopTimeout` covers `ShutdownTimeout`, so the process ends its shutdown on its own
  terms; an `/api` call longer than the window can be cut by a roll. `stopTimeout` is
  on the gateway container only.
- **The task environment** is generated from `contracts/platform-config.schema.json`
  in the form that contract names: a colon becomes a double underscore and every value
  is a string. The bucket, the registry key, the poll interval and the cell name come
  from this module's own bucket and variables, and `TrustedNetworks` names only the ALB
  subnet ranges, so `UsePlatformForwardedHeaders` trusts the load balancer and nothing
  wider.

### The task role is the security object of record

`contracts/runtime-contract.md` -> "Identity" names every AWS action the gateway image
calls, grouped by the setting that turns each on. The task role is how this cell grants
them, and `tests/module.tftest.hcl` ties the two: with every optional input set, the
role's actions are exactly the ones the contract names, read out of the contract at test
time. A call the image adds is a change request to the contract before it is a grant here.
The tables below are how this module grants those actions, on which of its resources.

It is the one object in the cell where a careless grant is easy to write and hard to
notice, which is why it was written and reviewed before the AWS sitting rather than
during it. It holds exactly two grants, each asserted on its own:

| Grant | Scope |
| --- | --- |
| `ReadRegistryAndReleases` | `s3:GetObject` on this bucket's `registry/*` and `apps/*`, the two prefixes `contracts/s3-layout.md` lays out. No write, no delete, no listing, and not the bucket's own ARN |
| `ReadClientSecrets` | `ssm:GetParameter` on `/spa-platform/{cell}/apps/*`, the one read the contract names. Another cell's secret is outside it |

A third once stood beside them, the four `ssmmessages` permissions the tunnel needed while
this task was its hop. They are the module's way of reaching the cell, not something the
image calls, and the contract leaves them out. They went with ECS Exec on the gateway's
service (#787), and are the bastion role's whole grant; a test fails on any `ssmmessages` action in the task
role, under whatever statement it sits. A third statement fails a test. So does a
wildcard in an action, a `Deny`, a `NotAction` or `NotResource`, and any grant on `*`:
the suite names the statements
it recognises and fails on one it does not, so a widened grant cannot pass by being
unmentioned. The execution role is separate and holds image pull and log writes only;
neither role can do the other's job.

Those two are the whole role on the default inputs, the contract's "Always" group. Three
Phase 2 inputs add more, and only when set (#338, #1665), the contract's groups for
`Session:Store` = `dynamodb` and for `DataProtection:ParameterPrefix`, and that group's
sentence on `DataProtection:KmsKeyId`:

| Grant | Behind | Scope |
| --- | --- | --- |
| `ReadWriteSessions` | `session_store = "dynamodb"` | `GetItem`, `PutItem`, `DeleteItem`, `Query` and `BatchWriteItem` on the session table's own ARN and its `index/appId`, the DynamoDB store's operations (change request P2-1) and nothing else of DynamoDB |
| `ReadWriteKeyRing` | `data_protection_parameter_prefix` | `ssm:PutParameter` and `ssm:GetParametersByPath` on `/spa-platform/{cell}/data-protection` and its children (P2-2 decision 12) |
| `TagKeyRingOnCreate` | `data_protection_parameter_prefix` | `ssm:AddTagsToResource` on the ring's parameters, conditioned on exactly `Platform`, `Cell` and `ManagedBy = gateway` (#274) |
| `KmsKeyRing` | `data_protection_kms_key_id` | `kms:Encrypt` and `kms:Decrypt` on that key alone, by its key ARN, and only through Systems Manager in this Region (`kms:ViaService`) (#1665) |

`data_protection_kms_key_id` takes a key id or a key ARN, and refuses an alias or an alias
ARN at plan: an IAM grant on an alias authorises nothing on the key it names, so the grant
has to name the key. A bare key id is granted as this account's key in this Region. The
key's own policy has to admit the task role as well; that policy is the key owner's, not
this module's.

No statement grants `ssm:DeleteParameter`: nothing in the platform deletes a key, and
`teardown.sh` deletes the ring as the operator. `session_store = "dynamodb"` with no ring
prefix is refused at plan, as the gateway refuses it at start (P2-2 decision 16).

The session table, `spa-platform-{cell}-sessions` in `sessions.tf`, exists under the same
condition as its grant. It is keyed on `pk`, carries the `appId` index and time to live on
`expiresAt`, bills on demand and keeps DynamoDB's default encryption. P-01 admits it as the one
database the cell may declare, and only with the count that plans none on the default inputs
(`contracts/changes/issue-338-p-01-dynamodb-tripwire.md`). On those inputs
`tests/module.tftest.hcl` holds the gateway's container definition and the task role's
statements to Phase 1's digests, byte for byte.

A grant can also arrive through a resource policy: in its own account a role may do
whatever its own policy or a resource policy allows it. The bucket policy is the cell's
one resource policy, and a test holds it to its four refusals, so an `Allow` there, to
the task role or to anyone, fails as well. Together these runs are P-03, read as the
decision on #1167 reads it: the four `ssmmessages` permissions are the bastion role's,
and the gateway's role holds the two reads alone
(https://github.com/adammedford/spa-platform/issues/1167#issuecomment-6775499665).

## The bastion, the tunnel's hop

Behind `bastion`, off by default (#1167, #1168): a second service in the cluster,
`bastion`, running one task of `bastion_image`, the sample image by digest, with ECS
Exec on, a writable root and the gateway's capability settings, in the gateway's
subnets and the task security group, and in no target group. Its task role, separate
from the gateway's, holds the four `ssmmessages` permissions and nothing else, and
trusts ECS tasks in this account through the cell's shared trust document; the task
names no execution role, since it pulls a public image and writes no log.
`tools/scripts/tunnel.sh` lists the service's running tasks and forwards through the
bastion container. Four declarations make it, each with exactly
`count = var.bastion ? 1 : 0`, and no new type or rule: P-01 holds the default inputs
at one ECS service. The task definition's family and the role carry an underscore,
which no cell name holds, so neither can be another cell's. On and applied, the task
runs, and is billed, until an apply turns it off. Since #787 it is the cell's only
task with ECS Exec on: the gateway's service has it off, its task role holds no
`ssmmessages` permission and its containers' roots are read-only, except the gateway
container's while `gateway_writable_root` runs the sample image (#1380).

## Plan policy

The plan policy checks read the configuration against a mock provider, because CI holds
no AWS credentials (ADR-0016). They prove the plan this module produces, never the
account.

- **P-01, the platform plan allowlist,** is in the platform root's suite, which
  calls this module. It holds this module to being the platform root's whole plan,
  counts every type in that plan against an allowlist of types and counts, and fails on a NAT gateway, an EC2 instance or a database whatever the
  allowlist says, save the gated session table and the two-task cell's gated NAT
  gateway (#583), which it holds at no instance on the default inputs, the table at
  one under `dynamodb` and the gateway at one under `multi_task`. It admits the
  bastion's service in the same gated form, at no instance on the default inputs and
  one under `bastion` (#1167). This module's own type allowlist, in
  `tests/module.tftest.hcl`, fails on an instance or any database type but the
  session table, and names the session table and the two-task cell's three egress
  types, so it cannot tell their gated forms from ungated ones: P-01 is what holds
  them to their gates. The bastion adds no type to it.
- **P-03, the task role policy,** is the task role's runs above. The bastion's role
  has runs of its own (#1167).
- **The two security groups** are `tests/network.tftest.hcl`: exactly four rules, each
  admitting one port between the two groups, and only the task's 443 out naming an
  address range.

## The two things the bucket enforces that no code does

Both are in `contracts/s3-layout.md`, which `contracts/runtime-contract.md` -> "Storage"
cites for the bucket the gateway reads. The bucket policy is how this cell meets them,
and test P-04 proves them against the deployed bucket.

- A write under `apps/` that carries no `If-None-Match` header is refused, so a
  release prefix is written once.
- A delete under `apps/` is refused to everyone but `teardown_principal_arns`,
  because a delete followed by a write would otherwise replace a release.

`teardown_principal_arns` has no default and refuses to be empty: a bucket nobody may
empty cannot be destroyed, and P-05 would then fail for ever. The platform root fills
it with the teardown role `infra/bootstrap` creates, `spa-platform-<cell>-teardown`,
looked up by that derived name and never assembled, followed by any
`additional_teardown_principal_arns` (change request 1.5, ADR-0014). Each is a role or
user ARN, never an assumed-role session ARN, which `aws:PrincipalArn` never carries;
"The bucket's name" above says why. Bootstrap grants that role the delete on this
module's default bucket name, derived the same way; override `bucket_name` only
together with bootstrap's `platform_bucket_name`.

`tests/module.tftest.hcl` holds both statements as a plan would apply them, which is
P-04's configuration half; P-04 itself needs the applied bucket.

The permission and resource assertions run at plan time. One additional mock-only apply run checks
that each grant and trust document is attached to its intended role. Mock resources exist only in
Terraform's in-memory test state; this does not apply the infrastructure to AWS.
