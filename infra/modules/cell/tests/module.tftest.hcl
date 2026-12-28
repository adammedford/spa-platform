# Checks the cell module against a mock AWS provider: no credentials, no AWS apply
# and no network beyond `terraform init`. Permission assertions use plan; the final attachment
# assertion uses only the mock provider's in-memory apply.
#   terraform -chdir=infra/modules/cell init -backend=false
#   terraform -chdir=infra/modules/cell test
#
# What this file proves is the configuration the module produces, which is everything about the
# cell's ECS resources that can be decided without AWS. What it does not prove is a steady service,
# a healthy target, a successful image pull or a working tunnel. A green run here is reviewed
# Terraform, not a running cell. Those four need the apply, and the apply needs credentials, a state
# bucket and a human.
#
# Expected values are read from the files the module answers to, never copied here:
# contracts/platform-config.schema.json for the task environment, contracts/s3-layout.md for the
# bucket prefixes the task role may read, and contracts/infra-outputs.{schema,example}.json for the
# outputs. The module holds no fixture knowledge: a root that adds a container proves that
# container in its own suite.
#
# Prior art for the seam: infra/modules/idp-cognito/tests/module.tftest.hcl.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = {
      names = ["us-east-1a", "us-east-1b", "us-east-1c"]
    }
  }

  mock_data "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:111122223333:certificate/00000000-0000-0000-0000-000000000000"
    }
  }

  # A mock provider returns a generated value for `json`, not the rendered policy, so no assertion
  # below treats it as rendered permissions. Permission claims read the configured statement
  # blocks; the final wiring run uses distinct JSON sentinels to identify attached documents.
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}

# Distinct JSON values make attachment wiring observable despite the mock provider. Only json
# is overridden: the statement blocks remain the actual configuration checked by the grant tests.
# Sid distinguishes valid policy documents without duplicating the permissions they test.
override_data {
  target          = data.aws_iam_policy_document.task
  override_during = plan
  values = {
    json = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"task\",\"Effect\":\"Deny\",\"Action\":\"sts:AssumeRole\",\"Resource\":\"*\"}]}"
  }
}

override_data {
  target          = data.aws_iam_policy_document.task_execution
  override_during = plan
  values = {
    json = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"taskexecution\",\"Effect\":\"Deny\",\"Action\":\"sts:AssumeRole\",\"Resource\":\"*\"}]}"
  }
}

override_data {
  target          = data.aws_iam_policy_document.ecs_tasks_trust
  override_during = plan
  values = {
    json = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"ecstaskstrust\",\"Effect\":\"Deny\",\"Action\":\"sts:AssumeRole\",\"Resource\":\"*\"}]}"
  }
}

# The bucket policy's document, whose two release statements P-04's configuration half reads. The
# wiring run checks the bucket policy selects it.
override_data {
  target          = data.aws_iam_policy_document.platform_bucket
  override_during = plan
  values = {
    json = "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"platformbucket\",\"Effect\":\"Deny\",\"Action\":\"sts:AssumeRole\",\"Resource\":\"*\"}]}"
  }
}

# The three account facts the task role's ARNs are built from. `override_during = plan` is what
# makes them known during a plan rather than only after an apply, so the permission runs can
# assert the complete account-scoped ARN at plan time.
override_data {
  target          = data.aws_partition.current
  override_during = plan
  values          = { partition = "aws", dns_suffix = "amazonaws.com" }
}

override_data {
  target          = data.aws_region.current
  override_during = plan
  values          = { region = "us-east-1" }
}

override_data {
  target          = data.aws_caller_identity.current
  override_during = plan
  values          = { account_id = "111122223333" }
}

# The bucket's ARN, which the task role's two prefixes are built from. Overridden rather than
# asserted around: the point of the assertions below is the prefix, and a generated ARN would make
# them unreadable.
#
# It is deliberately not the ARN the bucket's name would give, so a grant assembled from the name
# rather than read from the bucket fails those assertions (ADR-0014: the actual bucket ARN).
override_resource {
  target          = aws_s3_bucket.platform
  override_during = plan
  values          = { arn = "arn:aws:s3:::the-arn-aws-returns" }
}

override_resource {
  target          = aws_lb_target_group.gateway
  override_during = plan
  values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:111122223333:targetgroup/spa-poc/0123456789abcdef" }
}

override_resource {
  target          = aws_subnet.public["us-east-1a"]
  override_during = plan
  values          = { id = "subnet-0a" }
}

override_resource {
  target          = aws_subnet.public["us-east-1b"]
  override_during = plan
  values          = { id = "subnet-0b" }
}

override_resource {
  target          = aws_security_group.task
  override_during = plan
  values          = { id = "sg-task" }
}

# The two-task shape's private subnets and route tables (#347), known at plan so a run can check that
# the service sits in the one and the endpoints sit on the other. On the default inputs neither
# instance exists, and an override of an instance the plan does not hold changes nothing.
override_resource {
  target          = aws_subnet.private["us-east-1a"]
  override_during = plan
  values          = { id = "subnet-1a" }
}

override_resource {
  target          = aws_subnet.private["us-east-1b"]
  override_during = plan
  values          = { id = "subnet-1b" }
}

override_resource {
  target          = aws_route_table.private["us-east-1a"]
  override_during = plan
  values          = { id = "rtb-1a" }
}

override_resource {
  target          = aws_route_table.private["us-east-1b"]
  override_during = plan
  values          = { id = "rtb-1b" }
}

override_resource {
  target          = aws_eip.nat[0]
  override_during = plan
  values          = { id = "eipalloc-0" }
}

override_resource {
  target          = aws_nat_gateway.egress[0]
  override_during = plan
  values          = { id = "nat-0" }
}

# The log group and the repositories, which the execution role's two grants are scoped to: the
# gateway's, and the extra one the runs on extra_repositories pass. On the default inputs the extra
# instance does not exist, and an override of an instance the plan does not hold changes nothing.
override_resource {
  target          = aws_cloudwatch_log_group.gateway
  override_during = plan
  values          = { arn = "arn:aws:logs:us-east-1:111122223333:log-group:/spa-platform/poc/gateway" }
}

override_resource {
  target          = aws_ecr_repository.repository["gateway"]
  override_during = plan
  values          = { arn = "arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/gateway" }
}

override_resource {
  target          = aws_ecr_repository.repository["sidecar"]
  override_during = plan
  values          = { arn = "arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/sidecar" }
}

# The two role ARNs, so the task definition can be checked to carry each in its own place rather
# than the same one twice.
override_resource {
  target          = aws_iam_role.task
  override_during = plan
  values          = { arn = "arn:aws:iam::111122223333:role/spa-platform-poc-task" }
}

override_resource {
  target          = aws_iam_role.task_execution
  override_during = plan
  values          = { arn = "arn:aws:iam::111122223333:role/spa-platform-poc-task-execution" }
}

# The bastion's role (#1167), a third ARN, so the bastion's task definition can be checked to carry
# its own role and never the gateway's. On the default inputs the instance does not exist, and an
# override of an instance the plan does not hold changes nothing.
override_resource {
  target          = aws_iam_role.bastion_task[0]
  override_during = plan
  values          = { arn = "arn:aws:iam::111122223333:role/spa-platform-poc-bastion_task" }
}

variables {
  cell                    = "poc"
  vpc_cidr                = "10.20.0.0/16"
  certificate_domain      = "spa-poc.test"
  teardown_principal_arns = ["arn:aws:iam::111122223333:role/Admin"]

  # No tag anywhere in it: deploy.sh pushes by digest and asserts the running digest afterwards,
  # and the sample image the service starts on is passed the same way.
  gateway_image = "public.ecr.aws/nginx/nginx@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

  # Assumption A4: one issuer per environment. The value comes from the identity root's `issuer`
  # and `cognito_domain` outputs, which is why it is an input here and not a lookup.
  issuers = {
    "cognito-poc" = {
      authority      = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE"
      profile        = "cognito"
      browser_origin = "https://spa-poc.auth.us-east-1.amazoncognito.com"
    }
  }

  allowed_host_suffixes = [".spa-poc.test:8443"]
  allowed_upstreams     = ["http://127.0.0.1:5080", "http://127.0.0.1:5081"]
}

# --- The resource set -------------------------------------------------------------------------

# This reads the module's own source, because a plan holds no list of its resources that a test can
# enumerate, and ADR-0016 makes plan policy an assertion on the configuration. A resource type added
# here fails until the allowlist below is edited in the same change, which is where the author is
# made to say what the new type is for. The platform root's tests hold the rest of P-01: how many of
# each type the plan holds, and that this module is the root's whole plan.
#
# It holds one part of test P-01's "No NAT gateway, database or EC2 instance" statically rather than
# only against a deployed account: no instance or database type can be declared. The two gated
# exceptions, the session table and the two-task cell's NAT gateway, are named below with the input
# that creates each, so this set cannot tell a gated one from an ungated one; the platform root's
# tripwire holds both to their gates, at no instance on the default inputs. The bastion (#1167) adds
# no type: it is a second ECS service, task definition, role and role policy behind the bastion
# input, which P-01 admits in one gated form and holds at no instance on the default inputs, where
# the network's "no NAT, bastion or database" holds (#1167, the decision's reading of it).
run "the_module_declares_only_the_cell_s_intended_resource_types" {
  command = plan

  assert {
    condition = toset([
      for m in regexall(
        "(?m)^resource \"([a-z0-9_]+)\"",
        join("\n", [for f in fileset(path.module, "*.tf") : file("${path.module}/${f}")])
      ) : m[0]
      ]) == toset([
      # network.tf
      "aws_vpc",
      "aws_internet_gateway",
      "aws_subnet",
      "aws_route_table",
      "aws_route",
      "aws_route_table_association",
      "aws_security_group",
      "aws_vpc_security_group_ingress_rule",
      "aws_vpc_security_group_egress_rule",
      # The VPC's own default group, adopted so that it holds no rule (tests/network.tftest.hcl)
      "aws_default_security_group",
      # alb.tf
      "aws_lb",
      "aws_lb_target_group",
      "aws_lb_listener",
      # storage.tf
      "aws_s3_bucket",
      "aws_s3_bucket_versioning",
      "aws_s3_bucket_public_access_block",
      "aws_s3_bucket_ownership_controls",
      "aws_s3_bucket_server_side_encryption_configuration",
      "aws_s3_bucket_policy",
      "aws_ecr_repository",
      # #784, storage.tf: each repository's lifecycle policy, which keeps rollback.sh's digests
      "aws_ecr_lifecycle_policy",
      # ecs.tf and iam.tf
      "aws_ecs_cluster",
      "aws_ecs_task_definition",
      "aws_ecs_service",
      "aws_cloudwatch_log_group",
      "aws_iam_role",
      "aws_iam_role_policy",
      # Continuity (#338, #417), sessions.tf: the session table, planned only under
      # session_store = "dynamodb". P-01 admits this one gated declaration and no other database
      # (change request issue-338-p-01-dynamodb-tripwire, decision 1).
      "aws_dynamodb_table",
      # Continuity (#347, #332 D6), network.tf: the two-task cell's egress, planned only under
      # multi_task. The Elastic IP is the NAT gateway's address, not the task's; the NAT gateway
      # carries what has no gateway endpoint; the two gateway endpoints carry S3 and DynamoDB past
      # it. P-01 admits the one gated NAT gateway (change request #583).
      "aws_eip",
      "aws_nat_gateway",
      "aws_vpc_endpoint",
    ])
    error_message = "The cell module declares a resource type this allowlist does not name, or no longer declares one it does. A new type is a new kind of thing in the cell: no instance, and no NAT gateway or database but the two gated ones (#583, issue-338). The bastion is types already here, gated (#1167), and the platform root's tests count every type (P-01)."
  }

  # The source read above, and in tests/network.tftest.hcl, is the whole module only while it has no
  # JSON-syntax file and calls no child module. Terraform loads *.tf.json beside *.tf
  # (https://developer.hashicorp.com/terraform/language/files), and a module block brings in
  # resources of any type with no resource line here. Either would carry an instance past the
  # allowlist with every run green.
  assert {
    condition     = length(fileset(path.module, "*.tf.json")) == 0
    error_message = "The cell module is written in .tf files only: a .tf.json file declares resources no source-reading assertion in this module sees."
  }

  assert {
    condition = length(regexall(
      "(?m)^module\\s+\"",
      join("\n", [for f in fileset(path.module, "*.tf") : file("${path.module}/${f}")])
    )) == 0
    error_message = "The cell module calls no child module: a module block adds resources this allowlist never reads, so the allowlist would stop being the module's whole resource set."
  }
}

# --- The bucket's name and namespace (change request 1.5a) -------------------------------------
#
# The default is spa-platform-<cell>-<account id>-<region>-an, in S3's account regional namespace,
# which no other account can create a bucket in (README.md -> The bucket's name). Expected names are read
# from the two contract examples, which render the bucket for this file's placeholders: cell poc,
# account 111122223333 and us-east-1, the values the overrides above give the account and Region.

run "the_bucket_defaults_to_the_name_both_contract_examples_render" {
  command = plan

  assert {
    condition = alltrue([
      for rendered in [
        jsondecode(file("../../../contracts/infra-outputs.example.json")).bucket,
        jsondecode(file("../../../contracts/platform-config.example.json")).Registry.Bucket,
        jsondecode(file("../../../contracts/platform-config.example.json")).Assets.Bucket,
      ] : aws_s3_bucket.platform.bucket == rendered
    ])
    error_message = "With bucket_name empty, the bucket is spa-platform-<cell>-<account id>-<region>-an: the name contracts/infra-outputs.example.json and contracts/platform-config.example.json render for cell poc in account 111122223333 and us-east-1."
  }

  # The suffix alone does not opt in: the provider sends the namespace only when the argument is
  # set, and refuses a suffixed name in the global namespace (change request 1.5a, decision 1).
  assert {
    condition     = aws_s3_bucket.platform.bucket_namespace == "account-regional"
    error_message = "The bucket is created in the account regional namespace, set explicitly with bucket_namespace."
  }

  # Every consumer but infra/bootstrap, which applies first and derives the same default, reads this
  # output rather than deriving the name (README.md -> The bucket's name), so it is the configured name,
  # which a plan already knows, not the id the provider sets after an apply.
  assert {
    condition     = output.bucket == jsondecode(file("../../../contracts/infra-outputs.example.json")).bucket
    error_message = "The module's bucket output is the contract's bucket, and is known at plan."
  }
}

# The placeholders above are the contract examples', so the run before this one cannot tell a
# derived part from one written into the module. Every part differs here.
run "the_default_name_follows_the_cell_account_and_region" {
  command = plan

  variables {
    cell = "cell-7"
  }

  override_data {
    target          = data.aws_caller_identity.current
    override_during = plan
    values          = { account_id = "444455556666" }
  }

  override_data {
    target          = data.aws_region.current
    override_during = plan
    values          = { region = "eu-west-1" }
  }

  assert {
    condition     = aws_s3_bucket.platform.bucket == "spa-platform-cell-7-444455556666-eu-west-1-an"
    error_message = "The default name is built from the cell, the account and the Region the provider points at."
  }
}

# Change request 1.5a, decision 4: the 63-character limit is a precondition at plan, not a narrower
# cell bound, because the suffix's length follows the Region. These two sit either side of it in
# ca-central-1, a 12-character Region: a 21-character cell makes a 63-character name, a 22-character
# cell a 64-character one. The suffix counts towards the limit:
# https://docs.aws.amazon.com/AmazonS3/latest/userguide/gpbucketnamespaces.html#namespace-restrictions
run "a_63_character_bucket_name_is_accepted" {
  command = plan

  variables {
    cell = "abcdefghijklmnopqrstu"
  }

  override_data {
    target          = data.aws_region.current
    override_during = plan
    values          = { region = "ca-central-1" }
  }

  assert {
    condition     = aws_s3_bucket.platform.bucket == "spa-platform-abcdefghijklmnopqrstu-111122223333-ca-central-1-an"
    error_message = "A 21-character cell in ca-central-1 makes a 63-character name, which S3 allows."
  }
}

run "a_64_character_bucket_name_is_refused_at_plan" {
  command = plan

  variables {
    cell = "abcdefghijklmnopqrstuv"
  }

  override_data {
    target          = data.aws_region.current
    override_during = plan
    values          = { region = "ca-central-1" }
  }

  expect_failures = [aws_s3_bucket.platform]
}

# "You can create buckets in your account regional namespace in all AWS Regions except Middle East
# (Bahrain) and Middle East (UAE)." Change request 1.5a makes either a deployment prerequisite to
# resolve, never a fall back to a name another account could claim, so both stop the plan.
# https://docs.aws.amazon.com/AmazonS3/latest/userguide/gpbucketnamespaces.html#account-regional-gp-buckets
run "bahrain_is_refused_at_plan_rather_than_given_a_global_name" {
  command = plan

  override_data {
    target          = data.aws_region.current
    override_during = plan
    values          = { region = "me-south-1" }
  }

  expect_failures = [aws_s3_bucket.platform]
}

run "the_uae_is_refused_at_plan_rather_than_given_a_global_name" {
  command = plan

  override_data {
    target          = data.aws_region.current
    override_during = plan
    values          = { region = "me-central-1" }
  }

  expect_failures = [aws_s3_bucket.platform]
}

# P-04's configuration half: "S3 refuses a second write to an existing release key, and refuses the
# delete that would allow one." P-04 itself runs against the applied bucket at G3, because only S3
# can show the policy is enforced; this shows the policy a plan would apply says so, together with
# the wiring run at the end of this file, which checks that this document is the bucket's policy.
# Each statement is rendered on one line so the expected text reads as the rule. The release prefix
# is the one contracts/s3-layout.md lays apps' paths out under; the condition keys are AWS's, cited
# in storage.tf.
run "a_release_key_is_written_once_and_deleted_only_by_the_teardown_principals" {
  command = plan

  variables {
    teardown_principal_arns = [
      "arn:aws:iam::111122223333:role/spa-platform-poc-teardown",
      "arn:aws:iam::111122223333:role/Operator",
    ]
  }

  # The second write: a single-part PutObject under apps/ with no If-None-Match, from anyone.
  assert {
    condition = one([
      for s in data.aws_iam_policy_document.platform_bucket.statement :
      "${s.effect} ${join(",", sort(s.actions))} on ${join(",", sort(s.resources))} to ${join(";", sort([for p in s.principals : "${p.type}:${join(",", sort(p.identifiers))}"]))} when ${join(" & ", sort([for c in s.condition : "${c.test} ${c.variable} ${join(",", c.values)}"]))}"
      if s.sid == "DenyReleaseWriteWithoutIfNoneMatch"
      ]) == join("", [
      "Deny s3:PutObject on ${aws_s3_bucket.platform.arn}/",
      one(distinct([for m in regexall("(?m)^([a-z]+)/\\{appId\\}", file("../../../contracts/s3-layout.md")) : m[0]])),
      "/* to *:* when Bool s3:ObjectCreationOperation true & Null s3:if-none-match true",
    ])
    error_message = "Every principal is denied a write under apps/ that carries no If-None-Match, so a release key is written once (contracts/s3-layout.md, P-04)."
  }

  # The delete that would allow one: denied under apps/ to every principal but the whole list.
  assert {
    condition = one([
      for s in data.aws_iam_policy_document.platform_bucket.statement :
      "${s.effect} ${join(",", sort(s.actions))} on ${join(",", sort(s.resources))} to ${join(";", sort([for p in s.principals : "${p.type}:${join(",", sort(p.identifiers))}"]))} when ${join(" & ", sort([for c in s.condition : "${c.test} ${c.variable} ${join(",", c.values)}"]))}"
      if s.sid == "DenyReleaseDeleteExceptTeardown"
      ]) == join("", [
      "Deny s3:DeleteObject,s3:DeleteObjectVersion on ${aws_s3_bucket.platform.arn}/",
      one(distinct([for m in regexall("(?m)^([a-z]+)/\\{appId\\}", file("../../../contracts/s3-layout.md")) : m[0]])),
      "/* to *:* when ArnNotLike aws:PrincipalArn arn:aws:iam::111122223333:role/spa-platform-poc-teardown,arn:aws:iam::111122223333:role/Operator",
    ])
    error_message = "Every principal but the teardown principals is denied a delete under apps/, so a delete cannot clear the way for a second write (contracts/s3-layout.md, ADR-0014, P-04)."
  }
}

# bucket_name overrides the name and not the namespace: change request 1.5a fixes the namespace
# (decision 1) and keeps the override (decision 2), so an override keeps this account's and Region's
# suffix. The provider would refuse one without it only at apply, and Terraform would still create
# everything in the cell that does not depend on the bucket.
run "a_bucket_name_override_is_created_in_the_namespace_and_every_grant_names_its_arn" {
  command = plan

  variables {
    bucket_name = "spa-platform-renamed-111122223333-us-east-1-an"
  }

  # The file's override gives the bucket an ARN that is not its name's, so a grant assembled from
  # the override's name rather than read from the bucket fails the second assertion.
  assert {
    condition     = aws_s3_bucket.platform.bucket == "spa-platform-renamed-111122223333-us-east-1-an" && aws_s3_bucket.platform.bucket_namespace == "account-regional"
    error_message = "A bucket_name override is the bucket's name, and the bucket stays in the account regional namespace."
  }

  assert {
    condition = alltrue([
      for resource in flatten(concat(
        [for s in data.aws_iam_policy_document.platform_bucket.statement : tolist(s.resources)],
        [for s in data.aws_iam_policy_document.task.statement : tolist(s.resources) if s.sid == "ReadRegistryAndReleases"],
      )) : resource == "arn:aws:s3:::the-arn-aws-returns" || startswith(resource, "arn:aws:s3:::the-arn-aws-returns/")
    ])
    error_message = "Every grant and deny that names the bucket, in its policy and in the task role, names the ARN AWS returns for it, under an override as by default (ADR-0014)."
  }
}

run "a_bucket_name_override_in_the_global_namespace_is_refused_at_plan" {
  command = plan

  variables {
    bucket_name = "spa-platform-poc"
  }

  expect_failures = [aws_s3_bucket.platform]
}

run "a_bucket_name_override_with_another_account_s_suffix_is_refused_at_plan" {
  command = plan

  variables {
    bucket_name = "spa-platform-poc-444455556666-us-east-1-an"
  }

  expect_failures = [aws_s3_bucket.platform]
}

# --- The image repositories' scan and lifecycle (#784) ------------------------------------------
#
# #779's answer 1 (https://github.com/adammedford/spa-platform/issues/779#issuecomment-6767167834):
# every repository scans on push at the basic level. These runs pass one extra repository, so the
# settings are shown to hold of each repository the module creates and not of the gateway's alone. The lifecycle policy keeps what rollback.sh
# may apply and expires the rest; storage.tf's comment above it gives the reasons. The expected
# rules are written out here, not read from the module, so a changed rule fails until this file
# says what the new one is for.

run "every_repository_scans_every_pushed_image" {
  command = plan

  variables {
    extra_repositories = ["sidecar"]
  }

  assert {
    condition = toset(keys(aws_ecr_repository.repository)) == toset(["gateway", "sidecar"]) && alltrue([
      for key, repository in aws_ecr_repository.repository :
      try(one(repository.image_scanning_configuration).scan_on_push, false) == true
    ])
    error_message = "Every repository, the gateway's and the extra one, scans an image when it is pushed (#779, answer 1). With scan_on_push off, an image is scanned only when someone starts a scan by hand, and nothing in deploy.sh does."
  }
}

run "the_lifecycle_policy_keeps_the_rollback_digest_and_expires_the_rest" {
  command = plan

  variables {
    extra_repositories = ["sidecar"]
  }

  assert {
    condition     = toset(keys(aws_ecr_lifecycle_policy.repository)) == toset(["gateway", "sidecar"])
    error_message = "Each repository has its own lifecycle policy: rollback.sh applies the previous task definition's images, the gateway's and each extra container's deployed with it."
  }

  assert {
    condition = alltrue([
      for key in ["gateway", "sidecar"] :
      aws_ecr_lifecycle_policy.repository[key].repository == aws_ecr_repository.repository[key].name
    ])
    error_message = "Each lifecycle policy is attached to its own repository."
  }

  # The tagged rules count and never age: an age rule would expire the running image of a cell that
  # has not been deployed for that long. The reserved prefix's comes first, so that pushes whose apply
  # failed or whose deployment the circuit breaker rolled back cannot expire an image that has been in
  # service (#1994).
  assert {
    condition = alltrue([
      for key in ["gateway", "sidecar"] :
      jsondecode(aws_ecr_lifecycle_policy.repository[key].policy).rules == [
        {
          rulePriority = 1
          description  = "Expire an untagged image a day after its push, once no kept image index references it"
          selection = {
            tagStatus   = "untagged"
            countType   = "sinceImagePushed"
            countUnit   = "days"
            countNumber = 1
          }
          action = { type = "expire" }
        },
        {
          rulePriority = 2
          description  = "Keep the five most recently pushed images that have been in service: the running one, and the one before it, which rollback.sh applies"
          selection = {
            tagStatus      = "tagged"
            tagPatternList = ["served-*"]
            countType      = "imageCountMoreThan"
            countNumber    = 5
          }
          action = { type = "expire" }
        },
        {
          rulePriority = 3
          description  = "Keep the five most recently pushed tagged images, so failed attempts do not accumulate"
          selection = {
            tagStatus      = "tagged"
            tagPatternList = ["*"]
            countType      = "imageCountMoreThan"
            countNumber    = 5
          }
          action = { type = "expire" }
        },
      ]
    ])
    error_message = "The lifecycle policy expires an untagged image a day after its push and keeps the five most recent tagged images (#784), and before that rule the five most recent under the reserved prefix (#1994). A tagged rule by age would expire a quiet cell's running image."
  }

  # The order alone, apart from the literal above: an image that matches a rule's tags is out of
  # reach of every rule with a lower priority, which is a higher number.
  # https://docs.aws.amazon.com/AmazonECR/latest/userguide/LifecyclePolicies.html
  assert {
    condition = alltrue([
      for key in ["gateway", "sidecar"] :
      one([
        for rule in jsondecode(aws_ecr_lifecycle_policy.repository[key].policy).rules : rule.rulePriority
        if try(rule.selection.tagPatternList, []) == ["served-*"]
        ]) < one([
        for rule in jsondecode(aws_ecr_lifecycle_policy.repository[key].policy).rules : rule.rulePriority
        if try(rule.selection.tagPatternList, []) == ["*"]
      ])
    ])
    error_message = "The reserved prefix's rule comes before the rule that counts every tag: after it, five failed deploys expire the image in service (#1994)."
  }

  # The ticket's floor, held apart from the literal above: whatever the count becomes, it keeps the
  # running task definition's image and the previous one's. No rule selects tagStatus any, which would
  # count an index's untagged children, its platform image and its attestation manifest, among the
  # images kept.
  assert {
    condition = alltrue(flatten([
      for key in ["gateway", "sidecar"] : [
        for rule in jsondecode(aws_ecr_lifecycle_policy.repository[key].policy).rules :
        rule.selection.tagStatus != "any"
        && (rule.selection.tagStatus != "tagged" || (rule.selection.countType == "imageCountMoreThan" && rule.selection.countNumber >= 2))
      ]
    ]))
    error_message = "Every rule keeps at least the two most recent tagged images, rollback.sh's running and previous digests, and none selects tagStatus any."
  }
}

# The planned rules worked through, for #1994: what expires after five attempts that pushed an image
# and failed. Each case lists the repository's tagged images youngest first and names those expected to
# expire. The rules are read as AWS documents them
# (https://docs.aws.amazon.com/AmazonECR/latest/userguide/LifecyclePolicies.html): only the first rule
# whose pattern an image's tags match can expire it, that rule counts every image its pattern matches,
# those an earlier rule keeps included, and it expires what is past its count. This is that page
# worked by hand, not ECR's evaluator.
#
# The order within a case is by push time, and the page does not say whether adding a tag moves that.
# The reserved tag is given before the next push, so under either answer the five failed attempts are
# the youngest; what the answer can change is the order among the images that were in service, and the
# second case puts the two that matter last.
run "the_running_image_and_the_one_before_it_outlast_five_failed_attempts" {
  command = plan

  assert {
    condition = alltrue([
      for case in [
        {
          # A, then B, rolled back to A, then C: C runs, A is before it.
          images = [
            ["run-f5"], ["run-f4"], ["run-f3"], ["run-f2"], ["run-f1"],
            ["run-c", "served-c"], ["run-b", "served-b"], ["run-a", "served-a"],
          ]
          expired = []
        },
        {
          # As many images that were in service as the rule keeps, the running one and the one before
          # it the oldest, and an image older still that never was.
          images = [
            ["run-f5"], ["run-f4"], ["run-f3"], ["run-f2"], ["run-f1"],
            ["run-3", "served-3"], ["run-2", "served-2"], ["run-1", "served-1"],
            ["run-running", "served-running"], ["run-before", "served-before"], ["run-f0"],
          ]
          expired = ["run-f0"]
        },
        {
          # The defect: with no reserved tag the same five attempts expire both. This case holds the
          # working-through to an answer in which they do not survive.
          images = [
            ["run-f5"], ["run-f4"], ["run-f3"], ["run-f2"], ["run-f1"], ["run-running"], ["run-before"],
          ]
          expired = ["run-running", "run-before"]
        },
        {
          # The reserved images are bounded too: the sixth expires.
          images = [
            ["run-6", "served-6"], ["run-5", "served-5"], ["run-4", "served-4"],
            ["run-3", "served-3"], ["run-2", "served-2"], ["run-1", "served-1"],
          ]
          expired = ["run-1"]
        },
      ] :
      case.expired == flatten([
        # The tagged rules by priority, each with whether it matches each image. A list of one, to
        # name the value: a test file has no locals.
        for rules in [[
          for priority in sort([
            for rule in jsondecode(aws_ecr_lifecycle_policy.repository["gateway"].policy).rules :
            format("%04d", rule.rulePriority) if rule.selection.tagStatus == "tagged"
          ]) :
          one([
            for rule in jsondecode(aws_ecr_lifecycle_policy.repository["gateway"].policy).rules : {
              count = rule.selection.countNumber
              matches = [
                for tags in case.images : alltrue([
                  for pattern in rule.selection.tagPatternList : anytrue([
                    for tag in tags : length(regexall("^${replace(pattern, "*", ".*")}$", tag)) > 0
                  ])
                ])
              ]
            } if format("%04d", rule.rulePriority) == priority
          ])
        ]] :
        [
          for position, tags in case.images : tags[0]
          if try([
            for rule in rules : length([for match in slice(rule.matches, 0, position) : match if match]) >= rule.count
            if rule.matches[position]
          ][0], false)
        ]
      ])
    ])
    error_message = "After five failed attempts the planned rules expire the running image or the one before it, or keep what they should expire (#1994). With the reserved prefix's rule after the one that counts every tag, or its count below five, one of these cases loses an image."
  }
}

# --- The task's shape ------------------------------------------------------------------------

run "the_task_is_arm64_at_a_quarter_vcpu_and_a_gigabyte" {
  command = plan

  assert {
    condition     = aws_ecs_task_definition.gateway.runtime_platform[0].cpu_architecture == "ARM64"
    error_message = "The task must be ARM64: ARM Fargate is about 20% below x86, which is what the cell's cost model prices."
  }

  assert {
    condition     = aws_ecs_task_definition.gateway.runtime_platform[0].operating_system_family == "LINUX"
    error_message = "The task runs Linux; the images are Linux ARM64 (src/Gateway/Dockerfile)."
  }

  assert {
    condition     = aws_ecs_task_definition.gateway.cpu == "256" && aws_ecs_task_definition.gateway.memory == "1024"
    error_message = "The task is 0.25 vCPU and 1 GB: 256 CPU units and 1024 MiB, which is what the $8.51 a month in the cost model is priced on."
  }

  assert {
    condition     = aws_ecs_task_definition.gateway.network_mode == "awsvpc"
    error_message = "Fargate requires awsvpc, and the target group registers by address because of it (alb.tf)."
  }

  assert {
    condition     = aws_ecs_task_definition.gateway.requires_compatibilities == toset(["FARGATE"])
    error_message = "The task is Fargate only: the cell has no EC2 capacity and no NAT gateway to give it."
  }
}

run "the_service_registers_with_the_load_balancer_s_existing_target_group" {
  command = plan

  assert {
    condition     = one(aws_ecs_service.gateway.load_balancer).target_group_arn == aws_lb_target_group.gateway.arn
    error_message = "The service must register in the target group alb.tf creates, the one the one listener forwards to."
  }

  assert {
    condition = (
      one(aws_ecs_service.gateway.load_balancer).container_name == "gateway"
      && one(aws_ecs_service.gateway.load_balancer).container_port == var.gateway_port
    )
    error_message = "The registered target is the gateway container on the gateway's port, which is the port the target group sends to (alb.tf)."
  }
}

# var.gateway_port is one value in three places: the target group sends to it (alb.tf), the
# container publishes it, and the process has to listen on it. The third did not follow the
# variable -- the image's own ASPNETCORE_HTTP_PORTS=8080 decided it (src/Gateway/Dockerfile) -- so
# at any other value the load balancer sent to a port nothing answered on and the target could
# never turn healthy.
#
# Run with the variable changed, because at its default the three agree by coincidence and the
# assertion could not fail. The root's own test already exercises gateway_port = 9090.
run "the_gateway_process_listens_on_the_port_the_load_balancer_sends_to" {
  command = plan

  variables {
    gateway_port = 9090
  }

  assert {
    condition = (
      one([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e if e.name == "ASPNETCORE_HTTP_PORTS"
      ]).value == tostring(var.gateway_port)
    )
    error_message = "The gateway container must be told to listen on var.gateway_port: its image listens on 8080 unless told otherwise (src/Gateway/Dockerfile), so at any other value the load balancer sends to a port nothing answers on."
  }

  assert {
    condition = (
      one(one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).portMappings).containerPort == var.gateway_port
      && one(aws_ecs_service.gateway.load_balancer).container_port == var.gateway_port
      && aws_lb_target_group.gateway.port == var.gateway_port
    )
    error_message = "The published container port, the registered target port and the target group's port are all var.gateway_port: one value in three places, so none of them can drift from the others."
  }
}

run "the_deployment_circuit_breaker_rolls_a_bad_image_back" {
  command = plan

  assert {
    condition     = aws_ecs_service.gateway.deployment_circuit_breaker[0].enable
    error_message = "The deployment circuit breaker must be enabled, or a bad image retries forever instead of failing."
  }

  assert {
    condition     = aws_ecs_service.gateway.deployment_circuit_breaker[0].rollback
    error_message = "The circuit breaker must roll back, not merely stop: it is a rollback lever beside rollback.sh only if it restores the previous task definition."
  }
}

# Continuity (#347, #332 F1). A roll replaces a task in three steps, in this order: ECS deregisters
# the target and waits out the target group's deregistration delay, then sends SIGTERM, then after
# the container's stopTimeout sends SIGKILL. The two numbers are F1's, 30 and 30, pinned exactly:
# requests drain from the target for 30 s before SIGTERM, a drain that promises no refresh's
# completion, and stopTimeout covers the gateway's 25 s ShutdownTimeout (#363), which F1 sets above
# the refresh holder's 20 s durable-write deadline (#332 F1; P2-3's second amendment, decision 2).
# Mutations that turn this run red: deregistration_delay left to the provider's default, or 300;
# stopTimeout 25 or absent; minimum healthy 50. An extra container's stopTimeout is its caller's: the
# module adds nothing to one (the run on extra containers below).
run "a_roll_drains_a_target_for_30_s_and_stops_the_gateway_within_30_s_with_one_task_always_serving" {
  command = plan

  # A string in the provider's schema (`terraform providers schema -json`, read for #347), so the
  # comparison is to "30": an integer here would error rather than fail.
  assert {
    condition     = aws_lb_target_group.gateway.deregistration_delay == "30"
    error_message = "The target group's deregistration delay is exactly 30 s (#332 F1): the drain before SIGTERM, during which requests in flight drain from the task; it promises no refresh's completion. The provider's default is 300 s, which only slows a roll."
  }

  assert {
    condition = one([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
    ]).stopTimeout == 30
    error_message = "The gateway container's stopTimeout is exactly 30 s (#332 F1): at least the gateway's 25 s ShutdownTimeout (#363), so the process finishes its shutdown before SIGKILL."
  }

  # One task always serves during a roll: the new task is started and healthy before the old one is
  # deregistered. Explicit rather than left to ECS's defaults, which are these two numbers, because
  # F1 rests on them.
  assert {
    condition     = aws_ecs_service.gateway.deployment_minimum_healthy_percent == 100 && aws_ecs_service.gateway.deployment_maximum_percent == 200
    error_message = "Minimum healthy 100% and maximum 200% (#347): a roll starts the replacement before it stops a task, so one task always serves."
  }
}

# #1990. The load balancer's idle timeout is an input. It has to be longer than every entry's
# timeoutSeconds and shorter than the gateway's 130 s keep-alive timeout
# (contracts/runtime-contract.md -> "In front of it"). Read off the load balancer, not the variable.
# The value is one second under the keep-alive timeout the contract states, read from the contract, so
# this run and the refusal at the timeout itself below hold the validation's literal to it.
# Mutations that turn this run red: idle_timeout removed from aws_lb.cell, or given a literal; the
# validation's upper bound lowered; the contract's 130 s raised.
run "the_load_balancer_s_idle_timeout_follows_the_input" {
  command = plan

  variables {
    alb_idle_timeout_seconds = tonumber(one(regexall("([0-9]+) s keep-alive timeout", file("../../../contracts/runtime-contract.md")))[0]) - 1
  }

  assert {
    condition     = aws_lb.cell.idle_timeout == var.alb_idle_timeout_seconds
    error_message = "One second under the contract's keep-alive timeout, the longest the module accepts, is the load balancer's idle timeout (#1990)."
  }
}

# #2031. The contract lets a logout take 40 s (contracts/http-contract.md -> "The bound"). A load
# balancer that gives up sooner cuts it before the gateway has cleared the cookies. The value is one
# second over the bound, read from the contract, so this run and the refusal at the bound below hold
# the validation's literal to it.
# Mutations that turn this run red: the validation's lower bound raised above 41; the contract's
# 40 s lowered.
run "an_idle_timeout_one_second_over_the_logout_bound_is_accepted" {
  command = plan

  variables {
    alb_idle_timeout_seconds = tonumber(one(regexall("= ([0-9]+) s at today's values", file("../../../contracts/http-contract.md")))[0]) + 1
  }

  assert {
    condition     = aws_lb.cell.idle_timeout == var.alb_idle_timeout_seconds
    error_message = "One second over the contract's logout bound, the shortest the module accepts, is the load balancer's idle timeout (#2031)."
  }
}

# 60 s is AWS's default, which every cell had before the input, so a cell that sets nothing does not
# change.
# https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#connection-idle-timeout
# Mutation that turns this run red: the variable's default changed.
run "the_load_balancer_s_idle_timeout_defaults_to_60_s" {
  command = plan

  assert {
    condition     = aws_lb.cell.idle_timeout == 60
    error_message = "With alb_idle_timeout_seconds unset the load balancer's idle timeout is 60 s, what an existing cell has (#1990)."
  }
}

# At the gateway's own 130 s, either side may close an idle connection first, and the load balancer
# can send a request on one the gateway is closing.
# Mutations that turn this run red: the validation's < 130 made <= 130, or removed; the contract's
# 130 s lowered.
run "an_idle_timeout_of_the_gateway_s_keep_alive_is_refused" {
  command = plan

  variables {
    alb_idle_timeout_seconds = tonumber(one(regexall("([0-9]+) s keep-alive timeout", file("../../../contracts/runtime-contract.md")))[0])
  }

  expect_failures = [var.alb_idle_timeout_seconds]
}

# At the logout bound itself the load balancer can give up as the gateway answers.
# Mutations that turn this run red: the validation's > 40 made >= 40, or removed; the contract's
# 40 s raised.
run "an_idle_timeout_of_the_logout_bound_is_refused" {
  command = plan

  variables {
    alb_idle_timeout_seconds = tonumber(one(regexall("= ([0-9]+) s at today's values", file("../../../contracts/http-contract.md")))[0])
  }

  expect_failures = [var.alb_idle_timeout_seconds]
}

# The value #2031 was filed on, which AWS accepts.
# Mutation that turns this run red: the validation letting 30 through beside its lower bound. A bound
# lowered to 30 or below fails the run above first, and terraform then skips this one.
run "an_idle_timeout_of_30_is_refused" {
  command = plan

  variables {
    alb_idle_timeout_seconds = 30
  }

  expect_failures = [var.alb_idle_timeout_seconds]
}

# Mutation that turns this run red: the floor() half of the validation removed.
run "a_fractional_idle_timeout_is_refused" {
  command = plan

  variables {
    alb_idle_timeout_seconds = 60.5
  }

  expect_failures = [var.alb_idle_timeout_seconds]
}

# #787. The shipping task is closed to a session: ECS Exec is off on the gateway's service and the
# gateway's root filesystem is read-only. The tunnel's hop is the bastion's task (#1167), so nothing
# in this task carries a session any more, and an incident uses the logs, /readyz and the bastion's
# network path (#780, answer 2). An extra container's root is its caller's to make read-only, since
# the module adds nothing to one; the platform root's suite holds the mock API's. try() so a
# container with no readonlyRootFilesystem key fails rather than errors, since ECS reads an absent
# key as writable.
# Mutations that turn this run red: readonlyRootFilesystem false or removed on the gateway;
# enable_execute_command true on the gateway's service.
run "ecs_exec_is_off_and_the_gateway_s_root_filesystem_is_read_only" {
  command = plan

  assert {
    condition     = aws_ecs_service.gateway.enable_execute_command == false
    error_message = "ECS Exec is off on the gateway's service (#787): the tunnel's hop is the bastion's task (#1167), and the shipping task carries no session (#780, answer 2)."
  }

  assert {
    condition = try(
      one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).readonlyRootFilesystem == true,
      false
    )
    error_message = "The gateway's root filesystem is read-only, explicitly (#787): it writes to its /tmp volume alone."
  }
}

# #787, #780 answer 3. The one writable path in the task is the gateway's /tmp, a volume of the task's
# own ephemeral storage: declared with a name and nothing else, so it is no host path, no Docker
# volume and no EFS or FSx share, and it lives and dies with the task. "No other": one volume and one
# mount point on the gateway. readOnly is spelled out as the false ECS reads
# back, as #1006 spells out the other values ECS fills in. What this does not hold: that the image's
# user can write there. ECS gives a task volume "0755 and the owner as root" by default
# (https://docs.aws.amazon.com/AmazonECS/latest/developerguide/bind-mounts.html), and a write by
# $APP_UID is seen only on a running task (#787, "Not shown by this ticket").
# Mutations that turn this run red: the volume removed; a second volume; the volume given a host
# path; containerPath /var/tmp; readOnly true; a second mount point on the gateway.
run "the_gateway_s_tmp_is_the_task_s_one_writable_path" {
  command = plan

  assert {
    condition = (
      length(aws_ecs_task_definition.gateway.volume) == 1
      && try(one(aws_ecs_task_definition.gateway.volume).host_path == null || one(aws_ecs_task_definition.gateway.volume).host_path == "", false)
      && length(try(one(aws_ecs_task_definition.gateway.volume).docker_volume_configuration, [])) == 0
      && length(try(one(aws_ecs_task_definition.gateway.volume).efs_volume_configuration, [])) == 0
      && length(try(one(aws_ecs_task_definition.gateway.volume).fsx_windows_file_server_volume_configuration, [])) == 0
    )
    error_message = "The task declares one volume, of its own ephemeral storage: no host path, no Docker volume and no EFS or FSx share (#787)."
  }

  assert {
    condition = try(
      one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).mountPoints == [{
        sourceVolume  = one(aws_ecs_task_definition.gateway.volume).name
        containerPath = "/tmp"
        readOnly      = false
      }],
      false
    )
    error_message = "The gateway mounts the task's one volume at /tmp, writable, and nothing else (#780, answer 3)."
  }
}

# #1380. The sample image's shape. The public sample image a fresh cell's first apply runs,
# nginx-unprivileged, runs as uid 101 and keeps its temp files under /tmp, which on the read-only
# root is the task volume ECS gives "0755 and the owner as root": #787's Docker stand-in showed it
# exit at start on "mkdir() /tmp/proxy_temp ... Permission denied". gateway_writable_root = true,
# which tools/scripts/poc/platform-tfvars.sh writes beside the sample's pin, gives the gateway's
# container the shape it had before #787: a writable root, no /tmp volume and no mount, so /tmp is
# the image's own directory. The capabilities and the init process (#786) and Exec off are not part
# of it. The run on the default inputs above holds the read-only shape; this one holds the switch.
# Mutations that turn this run red: readonlyRootFilesystem left true under the input; the /tmp
# mount kept under it; the volume kept under it; the switch also turning Exec back on.
run "gateway_writable_root_gives_the_sample_image_a_writable_root_and_no_tmp_volume" {
  command = plan

  variables {
    gateway_writable_root = true
  }

  assert {
    condition = try(
      one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).readonlyRootFilesystem == false,
      false
    )
    error_message = "Under gateway_writable_root the gateway's root is writable, explicitly (#1380): the sample image writes under /tmp and its entrypoint edits /etc/nginx/conf.d."
  }

  assert {
    condition = try(
      one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).mountPoints == [],
      false
    )
    error_message = "Under gateway_writable_root the gateway mounts nothing at /tmp (#1380): a root-owned 0755 mount there would shadow the image's own /tmp on the writable root too."
  }

  assert {
    condition     = length(aws_ecs_task_definition.gateway.volume) == 0
    error_message = "Under gateway_writable_root the task declares no volume (#1380): nothing mounts one."
  }

  assert {
    condition     = aws_ecs_service.gateway.enable_execute_command == false
    error_message = "gateway_writable_root changes the root and /tmp alone: Exec stays off on the gateway's service (#787)."
  }

  assert {
    condition = try(
      one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).linuxParameters.capabilities.drop == ["ALL"],
      false
    )
    error_message = "gateway_writable_root changes the root and /tmp alone: the gateway still drops every capability (#786)."
  }

  assert {
    condition = try(
      one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).linuxParameters.initProcessEnabled == true,
      false
    )
    error_message = "gateway_writable_root changes the root and /tmp alone: the gateway still runs under an init process (#786)."
  }
}

# #1380. The writable root is the sample's and never the gateway's: deploy.sh and rollback.sh apply
# the gateway with health_check_path = "/readyz" and gateway_writable_root = false, and a root whose
# terraform.tfvars still says true from the sample's first apply is refused at plan rather than
# shipping the gateway on a writable root, should a run ever leave the switch out.
# Mutation that turns this run red: the validation removed.
run "a_writable_root_with_the_gateway_s_health_check_is_refused" {
  command = plan

  variables {
    gateway_writable_root = true
    health_check_path     = "/readyz"
  }

  expect_failures = [var.gateway_writable_root]
}

# #786. The gateway's container drops every Linux capability Docker grants by default and runs an
# init process as PID 1, which forwards signals to the process and reaps zombies. On the default
# inputs the task is the gateway's container alone, so each assertion over every container holds of
# it; an extra container's hardening is its caller's, and the platform root's suite holds the mock
# API's. try() rather than bare access, so a container with no linuxParameters fails the assertion
# instead of erroring.
# Mutations that turn this run red: linuxParameters removed from the gateway; drop empty, or
# ["NET_RAW"]; initProcessEnabled false or absent; an add list that names anything, even SYS_PTRACE.
# The empty add list is ECS's own value, and the run on ECS-filled values below holds its presence
# (#1006); this one holds only that it names nothing.
run "the_gateway_container_drops_every_capability_and_runs_an_init_process" {
  command = plan

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c.name] == ["gateway"]
    error_message = "The task is the gateway's container alone on the default inputs, so the assertions below hold of it."
  }

  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) :
      try(c.linuxParameters.capabilities.drop == ["ALL"], false)
    ])
    error_message = "The gateway drops ALL capabilities (#786): the process needs none, and it binds a port above 1024, so not even NET_BIND_SERVICE."
  }

  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) :
      length(try(c.linuxParameters.capabilities.add, [])) == 0
    ])
    error_message = "The gateway adds no capability back (#786): Fargate allows only SYS_PTRACE, and the process does not need it."
  }

  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) :
      try(c.linuxParameters.initProcessEnabled == true, false)
    ])
    error_message = "The gateway runs an init process (#786), which forwards SIGTERM to the process and reaps zombies."
  }
}

# #1006. Each container spells out the values ECS fills in when they are left out, so the definition
# the provider compares against the one ECS reads back after an apply is the same, and a re-plan
# replaces nothing. Before this, every plan after an apply of the platform root replaced the task
# definition and rolled the service (the 2026-11-04 sitting, #242). capabilities.add is the one the
# provider's comparison does not normalize; the other four it does, and they are held anyway because
# the sitting's diff named them and a later provider may stop. On the default inputs the task is the
# gateway's container alone; an extra container's values are its caller's, and the platform root's
# suite holds the mock API's. try() so a container missing a value fails rather than errors.
# Mutations that turn this run red: add removed from the shared linuxParameters; hostPort removed,
# or 8080 while gateway_port is 9090; mountPoints, systemControls or volumesFrom removed from the
# gateway; systemControls or volumesFrom given an entry.
run "the_gateway_container_spells_out_the_values_ecs_fills_in" {
  command = plan

  variables {
    gateway_port = 9090
  }

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c.name] == ["gateway"]
    error_message = "The task is the gateway's container alone on the default inputs, so the assertions below hold of it."
  }

  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) :
      try(c.linuxParameters.capabilities.add == [], false)
    ])
    error_message = "The gateway's linuxParameters.capabilities.add is the empty list ECS reads back (#1006): the provider does not normalize it, so leaving it out replaces the task definition on every plan after an apply."
  }

  assert {
    condition = try(
      one(one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).portMappings).hostPort == var.gateway_port,
      false
    )
    error_message = "The gateway's port mapping spells out hostPort as var.gateway_port, the containerPort ECS fills it with under awsvpc (#1006)."
  }

  # mountPoints is spelled out; its one entry, the /tmp volume (#787), is held by the run on the
  # task's one writable path above.
  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) :
      try(can(tolist(c.mountPoints)) && c.systemControls == [] && c.volumesFrom == [], false)
    ])
    error_message = "The gateway spells out mountPoints, and systemControls and volumesFrom as the empty lists ECS reads back (#1006)."
  }
}

run "the_log_group_carries_the_contract_s_name_and_an_explicit_retention" {
  command = plan

  assert {
    condition     = aws_cloudwatch_log_group.gateway.name == jsondecode(file("../../../contracts/infra-outputs.example.json")).logGroup
    error_message = "The log group's name must be the contract's logGroup for this cell (contracts/infra-outputs.example.json): the deployed tests read a run's gateway log from it."
  }

  assert {
    condition     = aws_cloudwatch_log_group.gateway.retention_in_days > 0
    error_message = "The log group needs an explicit retention, or logs accumulate for ever without a decision having been taken."
  }

  # The gateway logs to the one group the contract has a field for, under its own stream prefix; a
  # root's extra container may log there too, told apart by its own.
  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : (
        c.logConfiguration.logDriver == "awslogs"
        && c.logConfiguration.options["awslogs-group"] == aws_cloudwatch_log_group.gateway.name
        && c.logConfiguration.options["awslogs-stream-prefix"] == c.name
      )
    ])
    error_message = "Every container logs to this cell's one log group with its own stream prefix, because contracts/infra-outputs.schema.json has one logGroup field."
  }
}

run "the_task_takes_a_public_address_in_this_cell_s_public_subnets" {
  command = plan

  # The no-NAT design (network.tf): without a public address the task cannot pull an image, reach
  # Cognito, S3, Parameter Store or logs, and a NAT gateway costs more than the rest of the cell.
  assert {
    condition     = aws_ecs_service.gateway.network_configuration[0].assign_public_ip
    error_message = "The task needs a public address: the cell has no NAT gateway, so this is the only route out."
  }

  assert {
    condition     = aws_ecs_service.gateway.network_configuration[0].subnets == toset([for s in aws_subnet.public : s.id])
    error_message = "The task sits in this cell's own public subnets and no others."
  }

  assert {
    condition     = aws_ecs_service.gateway.network_configuration[0].security_groups == toset([aws_security_group.task.id])
    error_message = "The task carries the task security group of network.tf and nothing else: that group is what accepts the gateway's port from the ALB security group alone (test P-06)."
  }
}

# --- The task environment --------------------------------------------------------------------

# Derived from contracts/platform-config.schema.json rather than listed here, so a section or a
# setting added to the contract fails this run until the module supplies it.
run "the_task_environment_carries_every_setting_the_configuration_contract_requires" {
  command = plan

  assert {
    condition = alltrue([
      for section in jsondecode(file("../../../contracts/platform-config.schema.json")).required :
      anytrue([
        for key in keys({
          for e in one([
            for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
          ]).environment : e.name => e.value
        }) : startswith(key, "${section}__")
      ])
    ])
    error_message = "The gateway's environment is missing a section contracts/platform-config.schema.json marks required."
  }

  # The leaves of the closed sections. An array setting arrives as Section__Name__0, so a key that
  # equals the name or begins with it followed by __ both count.
  assert {
    condition = alltrue(flatten([
      for section, spec in jsondecode(file("../../../contracts/platform-config.schema.json")).properties :
      [
        for required_leaf in try(spec.required, []) :
        anytrue([
          for key in keys({
            for e in one([
              for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
            ]).environment : e.name => e.value
          }) : key == "${section}__${required_leaf}" || startswith(key, "${section}__${required_leaf}__")
        ])
      ] if section != "Issuers"
    ]))
    error_message = "The gateway's environment is missing a setting one of the contract's closed sections marks required."
  }

  # Issuers is a map in the contract, so its required leaves sit under each issuer's own name.
  assert {
    condition = alltrue(flatten([
      for issuer_name in keys(var.issuers) : [
        for required_leaf in jsondecode(file("../../../contracts/platform-config.schema.json")).properties.Issuers.additionalProperties.required :
        contains(keys({
          for e in one([
            for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
          ]).environment : e.name => e.value
        }), "Issuers__${issuer_name}__${required_leaf}")
      ]
    ]))
    error_message = "Each issuer must carry every setting contracts/platform-config.schema.json requires of an issuer: Authority, Profile and BrowserOrigin."
  }
}

run "the_environment_is_the_contract_s_double_underscore_form_and_its_integers_render_as_decimals" {
  command = plan

  # "a colon becomes a double underscore (Policy:AllowedUpstreams:0 is Policy__AllowedUpstreams__0)
  # and every value arrives as a string that the binder converts" -- contracts/platform-config.schema.json.
  assert {
    condition = alltrue([
      for e in one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).environment : !strcontains(e.name, ":") && can(regex("^[A-Za-z0-9_-]+$", e.name))
    ])
    error_message = "An environment key must carry no colon: the contract's nested keys arrive in the double-underscore form, and the only other character a section or an issuer name contributes is the hyphen contracts/platform-config.example.json already shows in cognito-poc."
  }

  # That every value is a string needs no assertion: the provider refuses a container definition
  # whose environment holds a number outright ("cannot unmarshal number into Go struct field
  # KeyValuePair.Environment.Value of type string"), so an assertion on it could not fail and would
  # report confidence it had not earned.
  #
  # What can go wrong, and what this checks, is the rendering. The contract's integer settings have
  # to arrive as the decimal form the binder converts back: "15s" or "1.5e+01" are strings the
  # provider accepts and the gateway cannot read. The settings are found by their type in the
  # schema, so an integer setting added to the contract is covered without an edit here.
  assert {
    condition = alltrue(flatten([
      for section, spec in jsondecode(file("../../../contracts/platform-config.schema.json")).properties : [
        for leaf, leaf_spec in try(spec.properties, {}) :
        [
          for e in one([
            for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
          ]).environment : can(regex("^(0|[1-9][0-9]*)$", e.value)) if e.name == "${section}__${leaf}"
        ]
        if try(leaf_spec.type, "") == "integer"
      ] if section != "Issuers"
    ]))
    error_message = "A setting contracts/platform-config.schema.json types as an integer must arrive as its plain decimal form: the binder converts \"15\", not \"15s\" and not \"1.5e+01\"."
  }

  assert {
    condition = (
      one([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e if e.name == "Policy__AllowedUpstreams__0"
      ]).value == var.allowed_upstreams[0]
    )
    error_message = "An array setting is indexed in the key, which is the form the schema's own example gives: Policy__AllowedUpstreams__0."
  }
}

# Run with every sourced value changed at once. The default-input run cannot tell a value read from
# the module's own bucket and variables from one typed into the environment twice.
run "the_registry_and_cell_settings_come_from_the_module_s_own_bucket_and_variables" {
  command = plan

  variables {
    cell                  = "other"
    bucket_name           = "spa-platform-somewhere-else-111122223333-us-east-1-an"
    registry_key          = "registry/other.json"
    registry_poll_seconds = 7
  }

  assert {
    condition = alltrue([
      for key, expected in {
        "Platform__Cell"        = var.cell
        "Registry__Bucket"      = aws_s3_bucket.platform.bucket
        "Registry__Key"         = var.registry_key
        "Registry__PollSeconds" = tostring(var.registry_poll_seconds)
        "Assets__Bucket"        = aws_s3_bucket.platform.bucket
        } : one([
          for e in one([
            for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
          ]).environment : e if e.name == key
      ]).value == expected
    ])
    error_message = "The bucket, the registry key, the poll interval and the cell name must come from the module's own bucket and variables, not be restated in the environment."
  }

  # Both buckets are the one bucket in Phase 1, which is what the contract's Assets:Bucket says.
  assert {
    condition = (
      one([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e if e.name == "Assets__Bucket"
      ]).value == "spa-platform-somewhere-else-111122223333-us-east-1-an"
    )
    error_message = "Releases and the registry live in the one bucket this module creates (contracts/s3-layout.md)."
  }
}

run "the_trusted_networks_are_the_load_balancer_s_own_subnets_and_nothing_wider" {
  command = plan

  variables {
    vpc_cidr = "10.31.0.0/20"
  }

  # Read off the load balancer rather than restated: the contract's own words for this field are
  # "The ALB subnets, in CIDR form" (contracts/platform-config.schema.json), so the expected value
  # is the CIDR of each subnet aws_lb.cell actually sits in. Moving the load balancer moves this.
  assert {
    condition = (
      toset([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.value if startswith(e.name, "ForwardedHeaders__TrustedNetworks__")
      ])
      == toset([for s in aws_subnet.public : s.cidr_block if contains(aws_lb.cell.subnets, s.id)])
    )
    error_message = "ForwardedHeaders:TrustedNetworks is the CIDR of each subnet the load balancer sits in: UsePlatformForwardedHeaders trusts X-Forwarded-For from the load balancer alone (contracts/pipeline.md, UsePlatformForwardedHeaders; N-09)."
  }

  # The anti-widening half. The cell's whole VPC range passes the first assertion's shape only by
  # accident and admits every unallocated address in the cell, which is not the load balancer.
  assert {
    condition = !contains(
      [
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.value if startswith(e.name, "ForwardedHeaders__TrustedNetworks__")
      ],
      var.vpc_cidr
    )
    error_message = "The cell's whole VPC range is not a trusted network: only two subnets of it are allocated, so the range would trust addresses no load balancer holds."
  }

  # One entry per subnet, indexed from zero, which is the array form the contract's own example
  # gives for a list setting.
  assert {
    condition = (
      length([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.value if startswith(e.name, "ForwardedHeaders__TrustedNetworks__")
      ]) == length(aws_lb.cell.subnets)
    )
    error_message = "Every subnet the load balancer sits in contributes one TrustedNetworks entry; a dropped one would stop UsePlatformForwardedHeaders trusting that availability zone's node."
  }
}

# --- The task role, which is the security object of record ------------------------------------

run "the_task_role_reads_this_cell_s_bucket_prefixes_and_no_others" {
  command = plan

  # The prefixes are read out of the contract's own layout block, so widening one by a segment or
  # dropping one fails here. contracts/s3-layout.md -> registry/registry.json and
  # apps/{appId}/releases/{release}/**.
  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadRegistryAndReleases"]).resources
      == toset([
        for prefix in distinct([
          for m in regexall("(?m)^([a-z]+)/", file("../../../contracts/s3-layout.md")) : m[0]
        ]) : "${aws_s3_bucket.platform.arn}/${prefix}/*"
      ])
    )
    error_message = "The task role reads exactly the prefixes contracts/s3-layout.md lays out, under this cell's bucket: registry/* and apps/*, and nothing else."
  }

  # "The gateway cannot write. The task role reads this cell's bucket prefixes; it has no write to
  # the registry (P-03)." -- contracts/s3-layout.md.
  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadRegistryAndReleases"]).actions
      == toset(["s3:GetObject"])
    )
    error_message = "The gateway reads objects and nothing more: a write, a delete or a list here would contradict contracts/s3-layout.md and test P-03."
  }

  # The bucket itself is not in the grant, so no ListBucket can be reached even if an action were
  # added: contracts/s3-layout.md gives the gateway a conditional GET and a GET, never a listing.
  assert {
    condition = !contains(
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadRegistryAndReleases"]).resources,
      aws_s3_bucket.platform.arn
    )
    error_message = "The bucket's own ARN is not granted: the gateway never lists the bucket, it GETs keys under prefixes the registry names, and a missing one answers 403 under this GetObject-only grant, which S3ObjectStore reads as a refused read, not as a missing key."
  }
}

run "the_task_role_reads_this_cell_s_client_secret_path_and_no_wider_path" {
  command = plan

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadClientSecrets"]).resources
      == toset(["arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc/apps/*"])
    )
    error_message = "The task role reads this cell's app parameter path only (contracts/infra-outputs.example.json -> clients[].secretParameter, ADR-0003)."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadClientSecrets"]).actions
      == toset(["ssm:GetParameter"])
    )
    error_message = "Reading a client secret is GetParameter by name and version (ADR-0003), the one read contracts/runtime-contract.md names. A batched read, a write or a listing is not the gateway's."
  }

  # The anti-widening half, and the reason this run exists at all: the granted prefix admits this
  # cell's own parameters and refuses another cell's. A grant of /spa-platform/* or /* passes the
  # first assertion's shape by accident and fails here.
  assert {
    condition = (
      startswith(
        jsondecode(file("../../../contracts/infra-outputs.example.json")).clients.app1.secretParameter,
        trimsuffix(replace(
          one(one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadClientSecrets"]).resources),
          "/^arn:[^:]*:ssm:[^:]*:[^:]*:parameter/", ""
        ), "*")
      )
    )
    error_message = "The granted parameter path must admit this cell's own client secret (contracts/infra-outputs.example.json -> clients.app1.secretParameter)."
  }

  assert {
    condition = !startswith(
      "/spa-platform/another-cell/apps/app1/client-secret",
      trimsuffix(replace(
        one(one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadClientSecrets"]).resources),
        "/^arn:[^:]*:ssm:[^:]*:[^:]*:parameter/", ""
      ), "*")
    )
    error_message = "The granted parameter path must refuse another cell's client secret: a grant widened to /spa-platform/* reaches every cell in the account."
  }
}

# #787. The gateway's task role holds no ssmmessages action: with ECS Exec off on its service, no
# session reaches its task, and the four an ECS Exec session needs are the bastion's role's whole
# grant (#1167, the decision's reading of P-03:
# https://github.com/adammedford/spa-platform/issues/1167#issuecomment-6775499665). Read by the
# action's prefix in every statement rather than by a sid, so the grant cannot come back under
# another statement's name; the run under dynamodb below holds it with the continuity grants too.
# Mutations that turn this run red: the SessionManagerMessages statement restored;
# ssmmessages:OpenDataChannel added to ReadClientSecrets.
run "the_task_role_holds_no_ssmmessages_permission" {
  command = plan

  assert {
    condition = !anytrue([
      for s in data.aws_iam_policy_document.task.statement :
      anytrue([for action in s.actions : startswith(lower(action), "ssmmessages:")])
    ])
    error_message = "The gateway's task role grants no ssmmessages action (#787): ECS Exec is off on its service, and the bastion's role holds the four a session needs (#1167)."
  }
}

# The assertion that makes the grants above worth having: a statement the test does not recognise
# fails, so a widened grant cannot pass by being unmentioned.
run "the_task_role_holds_no_unrecognised_statement" {
  command = plan

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task.statement : s.sid])
      == toset(["ReadRegistryAndReleases", "ReadClientSecrets"])
    )
    error_message = "The task role holds exactly two grants, the bucket prefixes and the client-secret path the gateway reads (its ssmmessages grant went with ECS Exec, #787), each with a sid this test recognises. A third is a widening and belongs in a change request."
  }

  # A sid this test knows is no defence if the statement under it reaches further than its name
  # says. These four close the ways a recognised statement can still be widened.
  assert {
    condition     = alltrue([for s in data.aws_iam_policy_document.task.statement : s.effect == "Allow"])
    error_message = "Every statement in the task role is an Allow. A Deny here would be a second policy language on top of a role that is meant to be readable once."
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      !anytrue([for action in s.actions : strcontains(action, "*")])
    ])
    error_message = "No action in the task role carries a wildcard: s3:* or ssm:Get* passes a sid check and grants far more than the grant's name."
  }

  assert {
    condition = (
      length([for s in data.aws_iam_policy_document.task.statement : s.sid if contains(s.resources, "*")]) == 0
    )
    error_message = "No grant is on \"*\": every grant names this cell's own resources. The ssmmessages grant, whose actions take no resource, was the one exception, and #787 removed it."
  }

  assert {
    # Unset is null rather than empty here, so each is read for the value it has when the statement
    # does not use it.
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      length(coalesce(s.not_actions, toset([]))) == 0 && length(coalesce(s.not_resources, toset([]))) == 0
    ])
    error_message = "No statement is written as NotAction or NotResource: both grant everything except what they name, which is the opposite of a reviewable role."
  }

  # The document is its statement blocks only while it merges no other document in. Both of these
  # are "merged together into the exported document", whose statements then override or add to
  # these (https://registry.terraform.io/providers/hashicorp/aws/6.68.0/docs/data-sources/iam_policy_document),
  # and the mock provider never renders that document, so nothing above reads what they add: an
  # override_policy_documents entry granting s3:PutObject on registry/* passed all 43 runs. Both
  # are optional with no default, so unset is null. The deprecated source_json and override_json
  # need nothing here: the provider refuses either unless it is empty (validation.StringIsEmpty,
  # https://github.com/hashicorp/terraform-provider-aws/blob/v6.68.0/internal/service/iam/policy_document_data_source.go).
  assert {
    condition = (
      data.aws_iam_policy_document.task.source_policy_documents == null
      && data.aws_iam_policy_document.task.override_policy_documents == null
    )
    error_message = "The task role's document merges in no other policy document: source_policy_documents and override_policy_documents each add or override statements that no assertion here reads."
  }

  # Everything above reads data.aws_iam_policy_document.task, so it is a closed account of the
  # role's grants only while that document is the whole of what the role holds. Three declarations
  # add a grant without passing through it, and each was watched leaving all 25 runs green before
  # these assertions existed (see the ticket's Review section): a second aws_iam_role_policy on the
  # same role, aws_iam_role's own inline_policy block, and managed_policy_arns -- which is one line
  # and arn:aws:iam::aws:policy/AdministratorAccess.
  #
  # Read from the module's source rather than from a value, because the two role attributes are
  # Optional+Computed in provider v6: correctly unset, they read as unknown at plan time, so an
  # assertion on their value could not pass cleanly. This is the technique the resource-type
  # allowlist and the no-default check already use for the same reason. A separate
  # aws_iam_role_policy_attachment needs nothing here: the resource-type allowlist does not name
  # that type.
  #
  # A name is whatever sits between the quotes, since Terraform accepts capitals and hyphens in one
  # (tests/network.tftest.hcl cites the rule): with a pattern of lower case and underscores, a third
  # policy on the task role named "Extra-Grant" passed all 43 runs.
  assert {
    condition = toset([
      for m in regexall(
        "(?m)^resource \"aws_iam_role_policy\" \"([^\"]+)\"",
        join("\n", [for f in fileset(path.module, "*.tf") : file("${path.module}/${f}")])
      ) : m[0]
    ]) == toset(["task", "task_execution", "bastion_task"])
    error_message = "Each role carries exactly one inline policy, and they are the documents this file reads: the task role's and the execution role's above, and the bastion role's, which its own run reads (#1167). A fourth aws_iam_role_policy widens a role without changing any of them, so every assertion here would still pass."
  }

  assert {
    condition = length(regexall(
      "(?m)^\\s*(managed_policy_arns\\s*=|inline_policy\\s*\\{)",
      join("\n", [for f in fileset(path.module, "*.tf") : file("${path.module}/${f}")])
    )) == 0
    error_message = "No role here attaches a managed policy or declares an inline_policy block: either adds a grant that data.aws_iam_policy_document.task never sees, and AdministratorAccess is one line of managed_policy_arns."
  }

  # And each of the two policies is on its own role, so the agent's grants cannot also land on the
  # workload's role under a name this file already recognises.
  assert {
    condition = (
      aws_iam_role_policy.task.role == aws_iam_role.task.id
      && aws_iam_role_policy.task_execution.role == aws_iam_role.task_execution.id
    )
    error_message = "The task policy is on the task role and the execution policy on the execution role: attaching either to the other role would make the two-role split cosmetic."
  }


}

# P-03: "Read on this cell's bucket prefixes and client-secret parameter path, the four ssmmessages
# permissions, and nothing else. No write to the registry." Since #787 the
# four are the bastion role's and not the gateway's, the decision's reading of P-03 on #1167
# (https://github.com/adammedford/spa-platform/issues/1167#issuecomment-6775499665): the gateway's
# role holds the two reads and no ssmmessages action. The runs above hold the task role's own policy
# to exactly that, but a principal's permissions in its own account
# are the union of what its own policy allows and what a resource policy allows it: "If an action is
# allowed by an identity-based policy, a resource-based policy, or both, then AWS allows the action."
# (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html, under
# "Evaluating identity-based policies with resource-based policies").
#
# So the role's own policy is its whole grant only while no resource policy in the cell allows
# anything. The bucket policy is the one resource policy the cell declares: the resource-type
# allowlist above admits no repository, key or parameter policy, and the platform root declares no
# resource of its own (its tests, P-01). An Allow here naming the task role, or every principal,
# would give the gateway a write to the registry with every run above still green.
run "the_bucket_policy_allows_nothing_so_the_task_role_s_own_policy_is_its_whole_grant" {
  command = plan

  # A statement that leaves effect unset is an Allow: "Defaults to Allow"
  # (https://registry.terraform.io/providers/hashicorp/aws/6.68.0/docs/data-sources/iam_policy_document).
  # Under the mock provider it reads as null, so it fails this as well.
  assert {
    condition = (
      length(data.aws_iam_policy_document.platform_bucket.statement) > 0
      && alltrue([for s in data.aws_iam_policy_document.platform_bucket.statement : s.effect == "Deny"])
    )
    error_message = "Every statement in the bucket policy is a Deny. An Allow grants whoever it names more than their own policy says, and the task role's own policy is P-03's whole account of what the gateway may do."
  }

  assert {
    condition = toset([for s in data.aws_iam_policy_document.platform_bucket.statement : s.sid]) == toset([
      "DenyInsecureTransport",
      "DenyOutdatedTlsVersions",
      "DenyReleaseWriteWithoutIfNoneMatch",
      "DenyReleaseDeleteExceptTeardown",
    ])
    error_message = "The bucket policy holds the four refusals storage.tf documents and no other statement: TLS only, TLS 1.2 or later, a release written once, and deleted only by the teardown principals (contracts/s3-layout.md, P-04)."
  }

  # The statements above are the policy only while the document merges no other document in: an
  # Allow of s3:PutObject on registry/* to the task role, passed in through source_policy_documents,
  # left all 43 runs green before this assertion, because the mock provider never renders the merged
  # policy. The task role's closure above says why unset is null, and why the deprecated JSON forms
  # need nothing.
  assert {
    condition = (
      data.aws_iam_policy_document.platform_bucket.source_policy_documents == null
      && data.aws_iam_policy_document.platform_bucket.override_policy_documents == null
    )
    error_message = "The bucket policy merges in no other policy document: source_policy_documents and override_policy_documents each add statements, an Allow among them, that neither assertion above reads."
  }
}

run "the_execution_role_is_separate_and_holds_only_image_pull_and_log_writes" {
  command = plan

  assert {
    condition     = aws_iam_role.task_execution.name != aws_iam_role.task.name
    error_message = "Pulling an image and running the workload are distinct grants, so they are distinct roles."
  }

  assert {
    condition = (
      aws_ecs_task_definition.gateway.execution_role_arn == aws_iam_role.task_execution.arn
      && aws_ecs_task_definition.gateway.task_role_arn == aws_iam_role.task.arn
      && aws_ecs_task_definition.gateway.execution_role_arn != aws_ecs_task_definition.gateway.task_role_arn
    )
    error_message = "The task definition must carry both roles, in their own places: the agent pulls and logs with the execution role, the process reaches AWS with the task role."
  }

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task_execution.statement : s.sid])
      == toset(["EcrAuthorization", "PullCellImages", "WriteTaskLogs"])
    )
    error_message = "The execution role holds exactly image pull and log writes. Anything the workload itself needs belongs in the task role."
  }

  # The workload's own role must not be able to pull or push an image, and the agent's must not be
  # able to read a secret. Crossing either way would make the split cosmetic.
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      !anytrue([for action in s.actions : startswith(action, "ecr:") || startswith(action, "logs:")])
    ])
    error_message = "The task role holds no ecr: or logs: action: those are the execution role's, and the task's own logging goes through the agent."
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task_execution.statement :
      !anytrue([for action in s.actions : startswith(action, "ssm:") || startswith(action, "ssmmessages:")])
    ])
    error_message = "The execution role reaches no parameter and no messaging channel: a client secret is the workload's to read, not the agent's."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task_execution.statement : s if s.sid == "WriteTaskLogs"]).resources
      == toset(["${aws_cloudwatch_log_group.gateway.arn}:*"])
    )
    error_message = "Log writes are scoped to this cell's own log group, not to every group in the account."
  }

  # The pull is scoped to this cell's own repositories, which is what the managed
  # AmazonECSTaskExecutionRolePolicy does not do: it grants its ECR actions on "*". On the default
  # inputs that is the gateway's alone; the run on extra repositories below holds an extra one.
  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task_execution.statement : s if s.sid == "PullCellImages"]).resources
      == toset([for repository in aws_ecr_repository.repository : repository.arn])
    )
    error_message = "The image pull names every repository this cell creates and no others."
  }

  # CreateLogGroup is not among them: Terraform creates the group, so the agent only adds streams.
  assert {
    condition = !anytrue(flatten([
      for s in data.aws_iam_policy_document.task_execution.statement : [for action in s.actions : action == "logs:CreateLogGroup"]
    ]))
    error_message = "The execution role must not be able to create a log group: ecs.tf creates the one group contracts/infra-outputs.schema.json has a field for."
  }

  # The same anti-widening shape the task role gets. GetAuthorizationToken is the one action here
  # that takes no resource-level condition, so it is the one grant allowed on "*".
  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task_execution.statement : s.sid if contains(s.resources, "*")])
      == toset(["EcrAuthorization"])
    )
    error_message = "Only the ECR authorization grant is on \"*\"; the pull and the log writes name this cell's own resources."
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task_execution.statement :
      !anytrue([for action in s.actions : strcontains(action, "*")])
    ])
    error_message = "No action in the execution role carries a wildcard."
  }

  # The statements above are the execution role's grant only while its document merges no other
  # document in, the same closure the task role's run holds: the mock provider never renders the
  # merged policy, so an entry in either list would add or override statements no assertion here
  # reads (#59's review; #239). The task role's closure says why unset is null, and why the
  # deprecated JSON forms need nothing.
  assert {
    condition = (
      data.aws_iam_policy_document.task_execution.source_policy_documents == null
      && data.aws_iam_policy_document.task_execution.override_policy_documents == null
    )
    error_message = "The execution role's document merges in no other policy document: source_policy_documents and override_policy_documents each add or override statements that no assertion here reads."
  }
}

run "both_roles_are_assumable_only_by_ecs_tasks_in_this_account" {
  command = plan

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.ecs_tasks_trust.statement : (
        s.actions == toset(["sts:AssumeRole"])
        && alltrue([for p in s.principals : p.type == "Service" && p.identifiers == toset(["ecs-tasks.amazonaws.com"])])
      )
    ])
    error_message = "Only the ECS tasks service may assume these roles."
  }

  # CODING_STANDARDS.md: names alone do not hold a trust boundary. A mutation replacing the
  # SourceAccount value with "*" passed all 26 runs before this assertion; now it fails this run.
  # AWS specifies both the operator and the account/region-scoped values:
  # https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html
  assert {
    condition = length(data.aws_iam_policy_document.ecs_tasks_trust.statement) == 1 && alltrue([
      for s in data.aws_iam_policy_document.ecs_tasks_trust.statement : (
        s.effect == "Allow"
        && length(s.principals) == 1
        && length(s.condition) == 2
        && alltrue([
          for c in s.condition : (
            c.variable == "aws:SourceAccount"
            ? c.test == "StringEquals" && toset(c.values) == toset([data.aws_caller_identity.current.account_id])
            : c.variable == "aws:SourceArn" && c.test == "ArnLike" && toset(c.values) == toset([
              "arn:${data.aws_partition.current.partition}:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:*",
            ])
          )
        ])
      )
    ])
    error_message = "ECS trust must use the documented operators and this account's exact account/region bounds, with no additional statement or principal."
  }

  # The confused-deputy conditions AWS documents for a service role: without them, ECS in any
  # account could be asked to assume this role.
  # https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html
  assert {
    condition = (
      toset(flatten([
        for s in data.aws_iam_policy_document.ecs_tasks_trust.statement : [for c in s.condition : c.variable]
      ])) == toset(["aws:SourceAccount", "aws:SourceArn"])
    )
    error_message = "The trust policy must hold aws:SourceAccount and aws:SourceArn, or ECS in another account can be made to assume this role on that account's behalf."
  }

  # The single statement above is the trust only while the document merges no other document in:
  # an override_policy_documents entry letting any principal assume both roles left every run green
  # before this assertion, because the mock provider never renders the merged policy (#59's review;
  # #239). The task role's closure says why unset is null, and why the deprecated JSON forms need
  # nothing.
  assert {
    condition = (
      data.aws_iam_policy_document.ecs_tasks_trust.source_policy_documents == null
      && data.aws_iam_policy_document.ecs_tasks_trust.override_policy_documents == null
    )
    error_message = "The roles' trust document merges in no other policy document: source_policy_documents and override_policy_documents each add or override statements, a wider principal among them, that no assertion here reads."
  }
}

# --- Extra containers and repositories (#1342) --------------------------------------------------
#
# The module holds no fixture knowledge. A root adds a sidecar through two inputs: extra_containers,
# appended to the task after the gateway's container exactly as written, and extra_repositories,
# created beside the gateway's repository with its settings. These runs hold the two inputs with a
# made-up sidecar; the platform root's suite holds the mock API it adds through them.

# Mutations that turn this run red: a default of either input that names anything; the gateway
# repository dropped from the set; the extra_containers description no longer saying it holds the
# task's role.
run "with_no_extra_input_the_task_holds_the_gateway_alone_and_the_module_creates_its_repository_alone" {
  command = plan

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c.name] == ["gateway"]
    error_message = "With extra_containers at its default the task holds the gateway's container alone."
  }

  assert {
    condition = (
      toset(keys(aws_ecr_repository.repository)) == toset(["gateway"])
      && toset(keys(aws_ecr_lifecycle_policy.repository)) == toset(["gateway"])
      && toset(keys(output.ecr_repositories)) == toset(["gateway"])
    )
    error_message = "With extra_repositories at its default the module creates the gateway repository alone, with its lifecycle policy, and outputs it alone."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task_execution.statement : s if s.sid == "PullCellImages"]).resources
      == toset(["arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/gateway"])
    )
    error_message = "On the default inputs the execution role pulls from the gateway repository alone."
  }

  # The description is the warning an adopter reads before adding a container, so its one claim
  # that matters is held: the task role is the task's, and a sidecar holds it.
  assert {
    condition = strcontains(
      replace(one(regexall("(?ms)^variable \"extra_containers\" \\{.*?^\\}", file("${path.module}/variables.tf"))), "/\\s+/", " "),
      "An extra container holds the task's role.",
    )
    error_message = "The extra_containers description says that an extra container holds the task's role: the role is the task's, so a sidecar can do whatever the gateway's role allows."
  }
}

# Mutations that turn this run red: the extra containers put before the gateway's, or dropped;
# a key added to an extra container (a stopTimeout, a linuxParameters, a log configuration); the
# gateway's own definition changed by the presence of an extra one; the extra repository left out of
# the set, of the lifecycle policies, of the output or of PullCellImages.
run "an_extra_container_and_repository_join_after_the_gateway_s_and_the_execution_role_pulls_from_it" {
  command = plan

  variables {
    extra_containers = [
      {
        name                   = "sidecar"
        image                  = "111122223333.dkr.ecr.us-east-1.amazonaws.com/spa-poc/sidecar@sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
        essential              = true
        readonlyRootFilesystem = true
        environment            = [{ name = "SIDECAR_PORT", value = "5080" }]
      },
    ]
    extra_repositories = ["sidecar"]
  }

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c.name] == ["gateway", "sidecar"]
    error_message = "An extra container is in the task after the gateway's."
  }

  # Exactly as given: the module adds nothing to an extra container, so its hardening and its
  # stopTimeout are its caller's.
  assert {
    condition     = jsonencode(jsondecode(aws_ecs_task_definition.gateway.container_definitions)[1]) == jsonencode(var.extra_containers[0])
    error_message = "The extra container is the definition the root wrote, with nothing added and nothing taken away."
  }

  # And the gateway's own definition is the one the default inputs plan, byte for byte (the digest
  # of under_memory_the_plan_is_phase_1_s_byte_for_byte below).
  assert {
    condition     = sha256(jsonencode([jsondecode(aws_ecs_task_definition.gateway.container_definitions)[0]])) == "9a07d99ae0a334c752920b8f77a9ce986a8c802df720c35bba6efac9db64be98"
    error_message = "An extra container leaves the gateway's container definition as the default inputs plan it."
  }

  assert {
    condition = (
      toset(keys(aws_ecr_repository.repository)) == toset(["gateway", "sidecar"])
      && aws_ecr_repository.repository["sidecar"].name == "spa-poc/sidecar"
      && toset(keys(aws_ecr_lifecycle_policy.repository)) == toset(["gateway", "sidecar"])
      && toset(keys(output.ecr_repositories)) == toset(["gateway", "sidecar"])
    )
    error_message = "An extra repository is created as spa-{cell}/{name}, with its own lifecycle policy, and the ecr_repositories output names it by its name."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task_execution.statement : s if s.sid == "PullCellImages"]).resources
      == toset([
        "arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/gateway",
        "arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/sidecar",
      ])
    )
    error_message = "The execution role's PullCellImages names the ARN of each repository the module creates, the extra one among them, so the agent can pull the extra container's image."
  }
}

# The target group registers the gateway's container by name, and ECS refuses two containers of one
# name only at apply, after the roles and the bucket were created.
run "an_extra_container_named_gateway_is_refused" {
  command = plan

  variables {
    extra_containers = [{ name = "gateway", image = "public.ecr.aws/nginx/nginx@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }]
  }

  expect_failures = [var.extra_containers]
}

run "two_extra_containers_with_one_name_are_refused" {
  command = plan

  variables {
    extra_containers = [
      { name = "sidecar", image = "public.ecr.aws/nginx/nginx@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
      { name = "sidecar", image = "public.ecr.aws/nginx/nginx@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
    ]
  }

  expect_failures = [var.extra_containers]
}

run "an_extra_container_with_no_name_is_refused" {
  command = plan

  variables {
    extra_containers = [{ image = "public.ecr.aws/nginx/nginx@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }]
  }

  expect_failures = [var.extra_containers]
}

run "an_extra_repository_named_gateway_is_refused" {
  command = plan

  variables {
    extra_repositories = ["gateway"]
  }

  expect_failures = [var.extra_repositories]
}

run "an_extra_repository_name_with_a_slash_or_a_capital_is_refused" {
  command = plan

  variables {
    extra_repositories = ["side/car", "Sidecar"]
  }

  expect_failures = [var.extra_repositories]
}

# --- The citation rule (#1342) --------------------------------------------------------------------
#
# The module is what an adopter copies, so it cites what an adopter has: contracts/, the ADRs, its
# own files and public documentation. Nothing in it names a path of this repository's fixtures, its
# environment roots or its plan export, or a task id: a sentence that rests on the plan says what it
# rests on in its own words. Ticket numbers, ADR ids and test ids stay, and so does a change
# request's id, which names a file of contracts/changes/. The patterns are written so that this
# file does not match them: a character class or a group stands where a path's slash or a word's
# space would. A task id is matched across a comment's line break, and in a run's name, where
# underscores stand for its spaces and its dot.
#
# Mutations that turn this run red: the task id ecs.tf once opened with, put back; a description
# citing the cost page of the plan export by its path; a row id in a suite's message; a cited P2 id
# with no change request file, such as the hardening row's; a run named for the row whose rules it
# counts (network.tftest.hcl once held one).
run "no_file_of_the_module_names_a_fixture_an_environment_root_a_plan_path_or_a_task_id" {
  command = plan

  assert {
    condition = flatten([
      for f in concat(
        [for f in fileset(path.module, "*.tf") : "${path.module}/${f}"],
        [for f in fileset(path.module, "*.md") : "${path.module}/${f}"],
        [for f in fileset(path.module, "tests/*.tftest.hcl") : "${path.module}/${f}"],
        ) : [
        for m in regexall("(?i)docs[/]plan[/]|fixtures[/]|infra[/]envs[/]|(?:\\b|_)(?:task|row)s?(?:\\s|#|_)+(?:P2-)?[0-9]+[._][0-9]+[a-z]?(?:\\b|_)|(?:\\b|_)plan[ _]rows?(?:\\b|_)|\\bticket[ ]+0[0-9]\\b|\\bworkstream[ ]+[0-9]", file(f)) : "${f}: ${m}"
      ]
    ]) == []
    error_message = "A file of the module names a path of the fixtures, the environment roots or the plan export, or a task id: ${join("; ", flatten([for f in concat([for f in fileset(path.module, "*.tf") : "${path.module}/${f}"], [for f in fileset(path.module, "*.md") : "${path.module}/${f}"], [for f in fileset(path.module, "tests/*.tftest.hcl") : "${path.module}/${f}"]) : [for m in regexall("(?i)docs[/]plan[/]|fixtures[/]|infra[/]envs[/]|(?:\\b|_)(?:task|row)s?(?:\\s|#|_)+(?:P2-)?[0-9]+[._][0-9]+[a-z]?(?:\\b|_)|(?:\\b|_)plan[ _]rows?(?:\\b|_)|\\bticket[ ]+0[0-9]\\b|\\bworkstream[ ]+[0-9]", file(f)) : "${f}: ${m}"]]))}. Cite contracts/, an ADR or public documentation, or say what the sentence rests on in its own words."
  }

  # A P2 id is a change request's only when contracts/changes/ holds its file; otherwise it is a
  # Phase 2 row's, which is a task id.
  assert {
    condition = length(setsubtract(
      toset(flatten([
        for f in concat(
          [for f in fileset(path.module, "*.tf") : "${path.module}/${f}"],
          [for f in fileset(path.module, "*.md") : "${path.module}/${f}"],
          [for f in fileset(path.module, "tests/*.tftest.hcl") : "${path.module}/${f}"],
        ) : [for m in regexall("\\bP2-([0-9]+)\\b", file(f)) : m[0]]
      ])),
      toset([for f in fileset("${path.module}/../../../contracts/changes", "*.md") : regex("^[pP]2-([0-9]+)-", f)[0] if can(regex("^[pP]2-([0-9]+)-", f))]),
    )) == 0
    error_message = "A file of the module cites a P2 id that names no change request in contracts/changes/, so it is a Phase 2 row's id, a task id. Say what the sentence rests on in its own words."
  }
}

run "the_gateway_image_is_the_variable_it_was_given_with_no_tag_naming_default" {
  command = plan

  variables {
    gateway_image = "111122223333.dkr.ecr.us-east-1.amazonaws.com/spa-poc/gateway@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
  }

  assert {
    condition = (
      one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).image == var.gateway_image
    )
    error_message = "The gateway's image is the variable it was given: deploy.sh passes a digest and every other apply passes the digest already in state, which is what keeps a routine apply from moving a running image."
  }

  # Read out of the declaration, because no assertion on a value can show the absence of a default.
  # The gateway's image has no default at all. The match is on the argument at the block's own
  # indent, not on the word.
  assert {
    condition = (
      length(regexall(
        "(?ms)^variable \"gateway_image\" \\{.*?^\\}",
        file("${path.module}/variables.tf")
      )) == 1
      && length(regexall(
        "(?m)^  default\\s*=",
        one(regexall("(?ms)^variable \"gateway_image\" \\{.*?^\\}", file("${path.module}/variables.tf")))
      )) == 0
    )
    error_message = "gateway_image must declare no default: a default that names a tag would let an apply move a running image, which is a deployment's decision and never Terraform's."
  }
}

# #470: each image is <repository>@sha256:<64 lowercase hex> or the plan stops. The empty digest is
# what a rewrite of terraform.tfvars wrote on 2026-10-27 when ECR Public answered its lookup with a
# 429 (#242); the tag is the sample image's own name before it is pinned; the short digest is the
# 8-character form the contract's example abbreviates to, which its gatewayImage pattern admits.
run "a_gateway_image_with_an_empty_digest_is_refused" {
  command = plan

  variables {
    gateway_image = "public.ecr.aws/nginx/nginx-unprivileged@"
  }

  expect_failures = [var.gateway_image]
}

run "a_gateway_image_named_by_tag_is_refused" {
  command = plan

  variables {
    gateway_image = "public.ecr.aws/nginx/nginx-unprivileged:stable-alpine"
  }

  expect_failures = [var.gateway_image]
}

run "a_gateway_image_with_a_short_digest_is_refused" {
  command = plan

  variables {
    gateway_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123abcd"
  }

  expect_failures = [var.gateway_image]
}

# A full digest with no repository in front of it: the 64-hex rule alone would pass it, so this is
# the run that holds the repository half, the contract's gatewayImage pattern, in place.
run "a_gateway_image_with_no_repository_is_refused" {
  command = plan

  variables {
    gateway_image = "@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
  }

  expect_failures = [var.gateway_image]
}

# And the full form passes, in the registry the cell's sample image comes from.
run "a_full_digest_reference_passes_for_the_gateway_image" {
  command = plan

  variables {
    gateway_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
  }

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c.image] == [var.gateway_image]
    error_message = "A full digest reference passes the plan, and the gateway's container runs the reference it was given."
  }
}

# --- Outputs and names -----------------------------------------------------------------------

run "the_new_outputs_match_the_infrastructure_outputs_contract" {
  command = plan

  assert {
    condition = alltrue([
      for field, expected in {
        ecsCluster = output.ecs_cluster
        ecsService = output.ecs_service
        logGroup   = output.log_group
      } : jsondecode(file("../../../contracts/infra-outputs.example.json"))[field] == expected
    ])
    error_message = "ecs_cluster, ecs_service and log_group must be the values contracts/infra-outputs.example.json shows for this cell: the outputs document is assembled from them."
  }

  assert {
    condition = alltrue([
      for value in [output.ecs_cluster, output.ecs_service] :
      can(regex(jsondecode(file("../../../contracts/infra-outputs.schema.json"))["$defs"].awsName.pattern, value))
    ])
    error_message = "ecs_cluster and ecs_service must satisfy the contract's awsName pattern."
  }

  assert {
    condition = can(regex(
      jsondecode(file("../../../contracts/infra-outputs.schema.json")).properties.logGroup.pattern,
      output.log_group
    ))
    error_message = "log_group must satisfy the contract's logGroup pattern: an absolute path of the characters CloudWatch allows."
  }

  # The digest a deployment passes comes back out unchanged, so deploy.sh can assert the running
  # image against what it applied. The contract's gatewayImage pattern is the check.
  assert {
    condition = can(regex(
      jsondecode(file("../../../contracts/infra-outputs.schema.json")).properties.gatewayImage.pattern,
      output.gateway_image
    ))
    error_message = "gateway_image must come back out in the contract's gatewayImage form, pinned by digest."
  }
}

run "every_new_resource_names_itself_so_the_root_s_default_tags_reach_it" {
  command = plan

  # The module sets no provider and so no tags: the calling root applies Platform, Cell and
  # ManagedBy through default_tags (contracts/resource-tags.md), and those reach every taggable
  # resource whether or not it declares a tags argument. What this run proves is that each new
  # resource is of a type that takes tags and says which resource it is, so teardown's tag query
  # and P-05 find it by name as well as by tag. The resource-type allowlist above is what forces a
  # newly added type past this assertion rather than around it.
  #
  # aws_iam_role_policy takes no tags and is not listed: it is an inline policy on a tagged role,
  # which is the child-of-a-tagged-parent rule in contracts/resource-tags.md.
  assert {
    condition = alltrue([
      aws_ecs_cluster.cell.tags["Name"] == "spa-${var.cell}",
      aws_cloudwatch_log_group.gateway.tags["Name"] == aws_cloudwatch_log_group.gateway.name,
      aws_ecs_task_definition.gateway.tags["Name"] == aws_ecs_task_definition.gateway.family,
      aws_ecs_service.gateway.tags["Name"] == "spa-platform-${var.cell}-${aws_ecs_service.gateway.name}",
      aws_iam_role.task_execution.tags["Name"] == aws_iam_role.task_execution.name,
      aws_iam_role.task.tags["Name"] == aws_iam_role.task.name,
    ])
    error_message = "Every new resource names itself in a Name tag, which merges with the three tags the root applies through default_tags (contracts/resource-tags.md)."
  }
}

run "the_longest_cell_name_keeps_every_new_name_legal" {
  command = plan

  variables {
    cell = "abcdefghijklmnopqrstuv"
  }

  # The cell name's own validation allows 22 characters, and the load balancer's and target group's
  # names did not fit at that length (alb.tf). These are the compute's.
  assert {
    condition     = length(aws_ecs_cluster.cell.name) <= 255 && can(regex("^[A-Za-z0-9][A-Za-z0-9_-]*$", aws_ecs_cluster.cell.name))
    error_message = "The cluster's name must stay within what ECS accepts and what the contract's awsName allows at the cell name's maximum length."
  }

  assert {
    condition     = length(aws_ecs_service.gateway.name) <= 255 && can(regex("^[A-Za-z0-9][A-Za-z0-9_-]*$", aws_ecs_service.gateway.name))
    error_message = "The service's name must stay within what ECS accepts at the cell name's maximum length."
  }

  assert {
    condition = (
      length(aws_iam_role.task.name) <= 64
      && length(aws_iam_role.task_execution.name) <= 64
    )
    error_message = "An IAM role name is capped at 64 characters, and both role names carry spa-platform-{cell}."
  }

  assert {
    condition     = length(aws_cloudwatch_log_group.gateway.name) <= 512
    error_message = "A log group name is capped at 512 characters."
  }

  # Both roles stay inside the name the CI plan role is allowed to read
  # (infra/bootstrap/ci-role.tf -> ReadPlatformRoles grants role/spa-platform-{cell}-*).
  assert {
    condition = alltrue([
      for name in [aws_iam_role.task.name, aws_iam_role.task_execution.name] :
      startswith(name, "spa-platform-${var.cell}-")
    ])
    error_message = "Both role names begin with spa-platform-{cell}-, which is the prefix infra/bootstrap/ci-role.tf lets a plan read."
  }
}

run "an_empty_issuer_map_is_refused" {
  command = plan

  variables {
    issuers = {}
  }

  # contracts/platform-config.schema.json gives Issuers minProperties 1: a gateway with no issuer
  # can authenticate nobody, and the configuration binder would see the section missing entirely.
  expect_failures = [var.issuers]
}

# A mock-only apply resolves document values deferred by the resource dependencies. Terraform's
# mock provider stores fake resources only in its in-memory test state; no AWS API is called.
# https://developer.hashicorp.com/terraform/language/tests/mocking
run "the_attached_grants_and_trust_are_the_checked_documents" {
  command = apply

  override_resource {
    target = aws_lb.cell
    values = { arn = "arn:aws:elasticloadbalancing:us-east-1:111122223333:loadbalancer/app/spa-poc/0123456789abcdef" }
  }

  override_resource {
    target          = aws_s3_bucket.platform
    override_during = apply
    values          = { arn = "arn:aws:s3:::the-arn-aws-returns" }
  }
  override_resource {
    target          = aws_lb_target_group.gateway
    override_during = apply
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:111122223333:targetgroup/spa-poc/0123456789abcdef" }
  }
  override_resource {
    target          = aws_subnet.public["us-east-1a"]
    override_during = apply
    values          = { id = "subnet-0a" }
  }
  override_resource {
    target          = aws_subnet.public["us-east-1b"]
    override_during = apply
    values          = { id = "subnet-0b" }
  }
  override_resource {
    target          = aws_security_group.task
    override_during = apply
    values          = { id = "sg-task" }
  }
  override_resource {
    target          = aws_cloudwatch_log_group.gateway
    override_during = apply
    values          = { arn = "arn:aws:logs:us-east-1:111122223333:log-group:/spa-platform/poc/gateway" }
  }
  override_resource {
    target          = aws_ecr_repository.repository["gateway"]
    override_during = apply
    values          = { arn = "arn:aws:ecr:us-east-1:111122223333:repository/spa-poc/gateway" }
  }
  override_resource {
    target          = aws_iam_role.task
    override_during = apply
    values          = { arn = "arn:aws:iam::111122223333:role/spa-platform-poc-task" }
  }
  override_resource {
    target          = aws_iam_role.task_execution
    override_during = apply
    values          = { arn = "arn:aws:iam::111122223333:role/spa-platform-poc-task-execution" }
  }

  # Distinct provider sentinels above make the document selected by each attachment observable.
  assert {
    condition = (
      aws_iam_role_policy.task.policy == data.aws_iam_policy_document.task.json
      && aws_iam_role_policy.task_execution.policy == data.aws_iam_policy_document.task_execution.json
      && aws_iam_role.task.assume_role_policy == data.aws_iam_policy_document.ecs_tasks_trust.json
      && aws_iam_role.task_execution.assume_role_policy == data.aws_iam_policy_document.ecs_tasks_trust.json
    )
    error_message = "Both grants and both trust attachments must select their checked policy document."
  }

  # P-04's configuration half reads this document's statements; this checks that it is the policy
  # the bucket is given.
  assert {
    condition     = aws_s3_bucket_policy.platform.policy == data.aws_iam_policy_document.platform_bucket.json
    error_message = "The platform bucket's policy must select its checked policy document, the one P-04's configuration half reads."
  }

}

# --- Continuity (#338): the durable store's grants and the shared ring, behind inputs that default to
# Phase 1 -----------------------------------------------------------------------------------------
#
# P2-2 decision 16: Session:Store = dynamodb with no DataProtection section fails the gateway's start,
# because a durable session protected under a per-task ring is one no other task can read. The cell
# refuses the same pairing at plan, so the cell never deploys a gateway that would refuse to start.
run "dynamodb_with_no_ring_prefix_is_refused_at_plan" {
  command = plan

  variables {
    session_store = "dynamodb"
  }

  expect_failures = [var.session_store]
}

# The refusal names both inputs, so the operator reading it learns which one to set. terraform test
# cannot read a validation's message, so the message is read from the source: the session_store
# variable's block, which holds the one validation that names the ring prefix.
run "the_dynamodb_refusal_names_both_inputs" {
  command = plan

  assert {
    condition = anytrue([
      for m in regexall("(?s)error_message\\s*=\\s*\"((?:[^\"\\\\]|\\\\.)*)\"", one(regexall("(?ms)^variable \"session_store\" \\{.*?^\\}", file("${path.module}/variables.tf")))) :
      strcontains(m[0], "session_store") && strcontains(m[0], "data_protection_parameter_prefix")
    ])
    error_message = "The refusal of session_store = \"dynamodb\" with no ring prefix names both session_store and data_protection_parameter_prefix."
  }
}

run "dynamodb_with_the_cell_s_ring_prefix_plans" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }
}

# The session table under dynamodb (#338; change request issue-338-p-01-dynamodb-tripwire, decision
# 2): one table, keyed on pk, with the appId index the store's RemoveAppAsync queries, time to live
# on expiresAt and on-demand billing. Expected values come from change request P2-1's item 5 and
# Decision 7, which name the key, the index and the TTL attribute the store writes. Encryption is
# DynamoDB's default (#332 D6), so no server_side_encryption block is set; and there is no subject
# index, which is G7's (ADR-0028).
#
# Mutations that turn this run red: hash_key = "appId"; the index renamed "app"; its key_schema on
# pk; its projection ALL; the ttl block's attribute "expires", or enabled = false; billing_mode =
# "PROVISIONED"; a server_side_encryption block naming a key. The table's count made 0 fails the
# plan of the run before this one, since the grant then reads a table that is not there.
run "under_dynamodb_the_session_table_is_keyed_on_pk_indexed_on_appid_expired_on_expiresat_and_on_demand" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  # The table is read through one instance's attributes, never as the whole resource. The provider
  # marks the index's deprecated hash_key and range_key, and when an assertion fails, Terraform 1.16
  # panics printing the value of any reference in it that holds the mark ("value has marks, so it
  # cannot be serialized as JSON"). Every reference here but the index's own set carries no mark, so
  # a failure reads as its message. The index has no unmarked path, so its assertion, when it fails,
  # fails as that panic, after the line naming this run as failed; the exit is non-zero either way.
  # Terraform 1.11.0, the floor tools/check.sh and CI run, does not panic: it prints the message.
  assert {
    condition     = can(aws_dynamodb_table.sessions[0].name) && !can(aws_dynamodb_table.sessions[1].name)
    error_message = "Under dynamodb the cell plans exactly one session table."
  }

  assert {
    condition = (
      aws_dynamodb_table.sessions[0].name == "spa-platform-poc-sessions"
      && aws_dynamodb_table.sessions[0].hash_key == "pk"
      && aws_dynamodb_table.sessions[0].range_key == null
      && toset([for a in aws_dynamodb_table.sessions[0].attribute : { name = a.name, type = a.type }])
      == toset([{ name = "pk", type = "S" }, { name = "appId", type = "S" }])
    )
    error_message = "The session table is spa-platform-{cell}-sessions, hashed on pk (S) with no range key, and declares pk and appId as strings and nothing else (change request P2-1)."
  }

  assert {
    condition = (
      [
        for g in aws_dynamodb_table.sessions[0].global_secondary_index : {
          name       = g.name
          projection = g.projection_type
          key_schema = [for k in g.key_schema : { attribute_name = k.attribute_name, key_type = k.key_type }]
        }
      ] == [{ name = "appId", projection = "KEYS_ONLY", key_schema = [{ attribute_name = "appId", key_type = "HASH" }] }]
    )
    error_message = "The session table has one global secondary index, appId, hashed on appId and projecting keys only: the subject index is G7's (ADR-0028)."
  }

  assert {
    condition     = length(aws_dynamodb_table.sessions[0].local_secondary_index) == 0
    error_message = "The session table has no local secondary index."
  }

  assert {
    condition = (
      [for t in aws_dynamodb_table.sessions[0].ttl : { attribute_name = t.attribute_name, enabled = t.enabled }]
      == [{ attribute_name = "expiresAt", enabled = true }]
    )
    error_message = "The session table expires items on expiresAt, the attribute the store writes (change request P2-1)."
  }

  assert {
    condition     = aws_dynamodb_table.sessions[0].billing_mode == "PAY_PER_REQUEST"
    error_message = "The session table bills on demand, so an idle cell pays for no provisioned capacity."
  }

  assert {
    condition     = length([for e in aws_dynamodb_table.sessions[0].server_side_encryption : e.enabled]) == 0
    error_message = "The session table keeps DynamoDB's default encryption: no customer-managed key at G6 (#332 D6)."
  }
}

# Another cell's prefix, and a wider one, are refused: the grant and teardown both follow the cell's
# own convention (P2-2 decision 8).
run "another_cell_s_ring_prefix_is_refused" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/other/data-protection/"
  }

  expect_failures = [var.data_protection_parameter_prefix]
}

run "a_ring_prefix_wider_than_the_cell_s_is_refused" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/"
  }

  expect_failures = [var.data_protection_parameter_prefix]
}

run "a_kms_key_with_no_ring_is_refused" {
  command = plan

  variables {
    data_protection_kms_key_id = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
  }

  expect_failures = [var.data_protection_kms_key_id]
}

# An alias names a key, but an IAM statement whose resource is an alias ARN authorises no
# cryptographic operation on the key it names (#1665), so a grant built from an alias would plan
# and then be refused at the gateway's first ring write. The input takes a key id or a key ARN, and
# the refusal says so at plan.
run "a_kms_alias_is_refused" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "alias/spa-platform-poc"
  }

  expect_failures = [var.data_protection_kms_key_id]
}

run "a_kms_alias_arn_is_refused" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "arn:aws:kms:us-east-1:111122223333:alias/spa-platform-poc"
  }

  expect_failures = [var.data_protection_kms_key_id]
}

# contracts/runtime-contract.md -> "Identity": with DataProtection:KmsKeyId naming a customer managed
# key, the role also needs kms:Encrypt and kms:Decrypt on that key (#1665). The grant names the key's
# own ARN, written out here for this file's account and Region, and nothing else; the closures of
# the Phase 1 run hold with the new statement in the document they read.
#
# Mutations that turn this run red: the KmsKeyRing statement's condition made false; a third kms
# action (kms:GenerateDataKey); the resource widened to key/*; kms:ViaService replaced by another
# condition key; the statement's effect made Deny; kms:Decrypt added to ReadWriteKeyRing. The input
# admitting an alias again fails a_kms_alias_is_refused or a_kms_alias_arn_is_refused above instead.
run "with_a_kms_key_the_task_role_encrypts_and_decrypts_under_that_key_alone" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
  }

  # Known at plan, so the closures below can read every statement's resources.
  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task.statement : s.sid])
      == toset(["ReadRegistryAndReleases", "ReadClientSecrets", "ReadWriteSessions", "ReadWriteKeyRing", "TagKeyRingOnCreate", "KmsKeyRing"])
    )
    error_message = "With a key id the task role holds the dynamodb cell's five grants and one more, KmsKeyRing, the key's encrypt and decrypt (#1665)."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "KmsKeyRing"]).actions
      == toset(["kms:Encrypt", "kms:Decrypt"])
    )
    error_message = "The key grant is kms:Encrypt and kms:Decrypt, what a standard-tier SecureString write and read need (contracts/runtime-contract.md -> \"Identity\"), and no other KMS action."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "KmsKeyRing"]).resources
      == toset(["arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"])
    )
    error_message = "The key grant names the one key data_protection_kms_key_id names, by its key ARN, and no other resource."
  }

  # The gateway reaches the key only through Parameter Store, so the grant holds only for calls
  # Systems Manager makes on the role's behalf in this Region.
  assert {
    condition = (
      toset([
        for c in one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "KmsKeyRing"]).condition :
        { test = c.test, variable = c.variable, values = toset(c.values) }
      ])
      == toset([
        { test = "StringEquals", variable = "kms:ViaService", values = toset(["ssm.us-east-1.amazonaws.com"]) },
      ])
    )
    error_message = "The key grant holds only for calls Systems Manager makes in this Region (kms:ViaService = ssm.<region>.amazonaws.com)."
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      alltrue([for action in s.actions : !startswith(lower(action), "kms:")]) if s.sid != "KmsKeyRing"
    ])
    error_message = "Only the key grant carries a KMS action."
  }

  # The closures of the Phase 1 run, over the document that now holds the key grant: every grant an
  # Allow, no wildcard action, no grant on "*", no ssmmessages action (#787), and no NotAction or
  # NotResource.
  assert {
    condition = (
      alltrue([for s in data.aws_iam_policy_document.task.statement : s.effect == "Allow"])
      && alltrue([for s in data.aws_iam_policy_document.task.statement : !anytrue([for action in s.actions : strcontains(action, "*")])])
      && length([for s in data.aws_iam_policy_document.task.statement : s.sid if contains(s.resources, "*")]) == 0
      && !anytrue([for s in data.aws_iam_policy_document.task.statement : anytrue([for action in s.actions : startswith(lower(action), "ssmmessages:")])])
      && alltrue([
        for s in data.aws_iam_policy_document.task.statement :
        length(coalesce(s.not_actions, toset([]))) == 0 && length(coalesce(s.not_resources, toset([]))) == 0
      ])
    )
    error_message = "The key grant keeps the task role's closures: Allow only, no wildcard action, nothing on \"*\", no ssmmessages action (#787), no NotAction or NotResource."
  }
}

# A bare key id resolves in the caller's own account and Region, so the grant is the ARN of that key
# there.
#
# Mutation that turns this run red: the resource left as the bare key id.
run "a_bare_kms_key_id_is_granted_as_this_account_s_key_arn" {
  command = plan

  variables {
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "1234abcd-12ab-34cd-56ef-1234567890ab"
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "KmsKeyRing"]).resources
      == toset(["arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"])
    )
    error_message = "A bare key id is granted as this account's key ARN in this Region, the key Parameter Store resolves it to."
  }
}

# With the ring set and no key id, the ring uses the account's aws/ssm key, whose own policy admits
# the call through Systems Manager, and the role names no KMS action at all.
#
# Mutation that turns this run red: the KmsKeyRing statement's condition made the ring's rather than
# the key id's.
run "with_a_ring_and_no_kms_key_the_task_role_names_no_kms_action" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      alltrue([for action in s.actions : !startswith(lower(action), "kms:")])
    ])
    error_message = "With no data_protection_kms_key_id the task role names no kms: action: the aws/ssm key needs none."
  }
}

# The task role under the durable store and the ring: exactly the grants #338 names, and the three of
# Phase 1 unchanged beside them. The expected ARNs are written out for this file's account, Region
# and cell, so a grant assembled from anything wider fails.
#
# Mutations that turn this run red: a sixth DynamoDB action (dynamodb:Scan) or one of the five
# dropped; the index named index/* rather than index/appId; the grant built from the table's name
# rather than read from the table; a fourth ssm action on the ring (ssm:GetParameter); the ring's own
# path dropped from its resources; the tag grant's ManagedBy value changed, its aws:TagKeys condition
# dropped, or a fourth tag key added; ssm:DeleteParameter added to the ring grant; a ring statement
# with effect Deny or an action wildcard.
run "under_dynamodb_the_task_role_holds_exactly_the_table_and_ring_grants" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  # The table's ARN, deliberately not the one its name would give, as the bucket's is above: the
  # grant reads the table it is on (change request issue-338-p-01-dynamodb-tripwire, decision 2), so
  # a grant assembled from the name fails the resource assertion below.
  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task.statement : s.sid])
      == toset(["ReadRegistryAndReleases", "ReadClientSecrets", "ReadWriteSessions", "ReadWriteKeyRing", "TagKeyRingOnCreate"])
    )
    error_message = "Under dynamodb the task role holds Phase 1's two grants (#787 removed the third) and three more: the session table, the key ring, and the ring's tags on create (#338)."
  }

  # The five the store sends (change request P2-1, item 5's operations table and Decision 7), and
  # nothing else of DynamoDB: no Scan, no UpdateItem, no table administration.
  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteSessions"]).actions
      == toset(["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchWriteItem"])
    )
    error_message = "The session grant is GetItem, PutItem, DeleteItem, Query and BatchWriteItem, the operations the DynamoDB store sends (P2-1), and no other DynamoDB action."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteSessions"]).resources
      == toset([
        "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns",
        "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns/index/appId",
      ])
    )
    error_message = "The session grant names the session table's own ARN and its appId index, and nothing wider: no other table, no index wildcard, and not an ARN built from the table's name."
  }

  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      alltrue([for action in s.actions : !startswith(action, "dynamodb:")]) if s.sid != "ReadWriteSessions"
    ])
    error_message = "Only the session grant carries a DynamoDB action."
  }

  # P2-2 decision 12: PutParameter and GetParametersByPath, the second authorised against the path's
  # own ARN as well as its children.
  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteKeyRing"]).actions
      == toset(["ssm:PutParameter", "ssm:GetParametersByPath"])
    )
    error_message = "The ring grant is PutParameter and GetParametersByPath (P2-2 decision 12), and no read by name, no history and no delete."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteKeyRing"]).resources
      == toset([
        "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc/data-protection",
        "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc/data-protection/*",
      ])
    )
    error_message = "The ring grant names the prefix's own ARN and its children, under this cell (P2-2 decisions 8 and 12)."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "TagKeyRingOnCreate"]).actions
      == toset(["ssm:AddTagsToResource"])
      && one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "TagKeyRingOnCreate"]).resources
      == toset(["arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc/data-protection/*"])
    )
    error_message = "The tag grant is AddTagsToResource on the ring's parameters alone (#274)."
  }

  # #274: StringEquals on each of the three tags' values, because ForAllValues on aws:TagKeys alone
  # passes a call that carries no tags at all; and aws:TagKeys, so that no fourth tag rides along.
  # The platform tag's value is read from contracts/resource-tags.md; ManagedBy = gateway is #274's.
  assert {
    condition = (
      toset([
        for c in one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "TagKeyRingOnCreate"]).condition :
        { test = c.test, variable = c.variable, values = toset(c.values) }
      ])
      == toset([
        { test = "StringEquals", variable = "aws:RequestTag/Platform", values = toset([regex("\\| `Platform` \\| `([^`]+)` \\| Every resource", file("../../../contracts/resource-tags.md"))[0]]) },
        { test = "StringEquals", variable = "aws:RequestTag/Cell", values = toset(["poc"]) },
        { test = "StringEquals", variable = "aws:RequestTag/ManagedBy", values = toset(["gateway"]) },
        { test = "ForAllValues:StringEquals", variable = "aws:TagKeys", values = toset(["Platform", "Cell", "ManagedBy"]) },
      ])
    )
    error_message = "The tag grant is conditioned on exactly Platform = spa-platform, Cell = the cell and ManagedBy = gateway, by aws:RequestTag for each and aws:TagKeys for the set (#274)."
  }

  # P2-2 decision 12: nothing in the platform deletes a key, so no statement grants a delete.
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.task.statement :
      !contains(s.actions, "ssm:DeleteParameter") && !contains(s.actions, "ssm:DeleteParameters")
    ])
    error_message = "No statement grants ssm:DeleteParameter or ssm:DeleteParameters: a role that cannot delete a key cannot lose the ring by accident (P2-2 decision 12)."
  }

  # The closures of the Phase 1 run hold here too: every grant an Allow, no wildcard action, no grant
  # on "*", no ssmmessages action (#787), and no NotAction or NotResource.
  assert {
    condition = (
      alltrue([for s in data.aws_iam_policy_document.task.statement : s.effect == "Allow"])
      && alltrue([for s in data.aws_iam_policy_document.task.statement : !anytrue([for action in s.actions : strcontains(action, "*")])])
      && length([for s in data.aws_iam_policy_document.task.statement : s.sid if contains(s.resources, "*")]) == 0
      && !anytrue([for s in data.aws_iam_policy_document.task.statement : anytrue([for action in s.actions : startswith(lower(action), "ssmmessages:")])])
      && alltrue([
        for s in data.aws_iam_policy_document.task.statement :
        length(coalesce(s.not_actions, toset([]))) == 0 && length(coalesce(s.not_resources, toset([]))) == 0
      ])
    )
    error_message = "The new grants keep the task role's closures: Allow only, no wildcard action, nothing on \"*\", no ssmmessages action (#787), no NotAction or NotResource."
  }
}

# The grants tie (P-03, #1352). contracts/runtime-contract.md -> "Identity" names every AWS action the
# gateway image calls, in one table per setting that turns a group on. The cell is one way of meeting
# that contract, so with every optional input that adds a task-role statement set, and the two that
# could add one later (the ring's KMS key and the two-task cell), the role's actions are exactly the
# contract's. A new call in the image then reaches this module only through a change request to the
# contract. The actions are read out of the contract's tables at test time, never copied here.
#
# Actions only: the resources each statement names are held by the runs above, and that the
# contract names nothing the image does not call is a review of src/. The contract's prose names
# kms:Encrypt and kms:Decrypt for a customer managed key, outside its tables (#1347's accepted
# draft, item 16 on #1335), and the module grants both under data_protection_kms_key_id (iam.tf ->
# KmsKeyRing, #1665). So with the key set the expected set is the tables' rows and the kms actions
# that one sentence names, read out of the contract as the rows are. Every statement is compared:
# the SessionManagerMessages statement the tie once had to leave out went with #787, and the
# bastion's role, which holds the tunnel's grant, is not the gateway's.
#
# Mutations that turn this run red: a row dropped from one of the contract's Identity tables
# (dynamodb:BatchWriteItem); an action added to a task-role statement in iam.tf
# (ssm:GetParameters on ReadClientSecrets); the KmsKeyRing statement dropped from iam.tf; a third
# kms action added to it (kms:GenerateDataKey).
run "with_every_optional_input_the_task_role_s_actions_are_the_runtime_contract_s" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
    multi_task                       = true
  }

  assert {
    condition = (
      toset(flatten([for s in data.aws_iam_policy_document.task.statement : s.actions]))
      == setunion(
        toset([
          for m in regexall(
            "(?m)^\\| `([a-z0-9-]+:[A-Za-z]+)` \\|",
            regex("(?s)\n## Identity\n(.*?)\n## ", file("../../../contracts/runtime-contract.md"))[0]
          ) : m[0]
        ]),
        # The sentence after the ring's table: "With `DataProtection:KmsKeyId` naming a customer
        # managed key, the role also needs `kms:Encrypt` and `kms:Decrypt` on that key".
        toset(var.data_protection_kms_key_id == "" ? [] : [
          for m in regexall(
            "`(kms:[A-Za-z]+)`",
            regex(
              "(?s)With `DataProtection:KmsKeyId` naming a customer managed key,\\s+the role also needs (.*?) on that key",
              regex("(?s)\n## Identity\n(.*?)\n## ", file("../../../contracts/runtime-contract.md"))[0]
            )[0]
          ) : m[0]
        ])
      )
    )
    error_message = "The task role's actions are exactly the ones contracts/runtime-contract.md -> \"Identity\" names in its tables and, with the key set, its sentence on a customer managed key, no more and no fewer. The role grants ${jsonencode(sort(flatten([for s in data.aws_iam_policy_document.task.statement : s.actions])))}; contracts/runtime-contract.md names ${jsonencode(sort(concat([for m in regexall("(?m)^\\| `([a-z0-9-]+:[A-Za-z]+)` \\|", regex("(?s)\n## Identity\n(.*?)\n## ", file("../../../contracts/runtime-contract.md"))[0]) : m[0]], [for m in regexall("`(kms:[A-Za-z]+)`", regex("(?s)With `DataProtection:KmsKeyId` naming a customer managed key,\\s+the role also needs (.*?) on that key", regex("(?s)\n## Identity\n(.*?)\n## ", file("../../../contracts/runtime-contract.md"))[0])[0]) : m[0]])))}, the last two from the sentence on a customer managed key. A call the image adds is a change request to contracts/runtime-contract.md before it is a grant here."
  }
}

# Mutations that turn this run red: any one of the four keys dropped from ecs.tf's
# platform_configuration, or renamed (Session__Table); Session__TableName set to a name other than
# the table's; the key id read from the prefix variable.
run "under_dynamodb_the_task_environment_names_the_table_the_ring_and_its_key" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
    data_protection_kms_key_id       = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
  }

  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = alltrue([
      for key, expected in {
        "Session__Store"                  = "dynamodb"
        "Session__TableName"              = "spa-platform-poc-sessions"
        "DataProtection__ParameterPrefix" = "/spa-platform/poc/data-protection/"
        "DataProtection__KmsKeyId"        = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
        } : one([
          for e in one([
            for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
          ]).environment : e if e.name == key
      ]).value == expected
    ])
    error_message = "Under dynamodb the gateway's environment carries Session__Store, Session__TableName, DataProtection__ParameterPrefix and DataProtection__KmsKeyId from the inputs (#338)."
  }

  # The table the environment names is the one the module creates and the task role may reach: the
  # name the gateway is given is the table's, and the grant is on that table's ARN.
  assert {
    condition = (
      one([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e if e.name == "Session__TableName"
      ]).value == aws_dynamodb_table.sessions[0].name
      && contains(
        one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteSessions"]).resources,
        aws_dynamodb_table.sessions[0].arn
      )
    )
    error_message = "Session__TableName names the session table the module creates, and the task role's session grant is on that table's ARN."
  }
}

# With no key id the account's aws/ssm key holds, and the gateway reads an absent key, never an empty
# one: the package would read an empty string as no key (P2-2 decision 15).
run "with_no_kms_key_the_environment_carries_no_key_id" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = !contains([
      for e in one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).environment : e.name
    ], "DataProtection__KmsKeyId")
    error_message = "DataProtection__KmsKeyId is set only when data_protection_kms_key_id is."
  }
}

# Phase 1, on the default inputs: no table grant, no ring grant and no new environment variable. The
# environment's key set is written out as Phase 1's literal, so any key this ticket's inputs add on
# the default fails here, and so does any key they remove. The next run holds the table's absence and
# the two objects byte for byte.
#
# Mutations that turn this run red: the ring statements' condition made true; Session__TableName or
# DataProtection__ParameterPrefix set unconditionally in ecs.tf. Two others never reach it: the
# ReadWriteSessions statement's for_each made [1] (the grant then reads a table that is not there)
# and session_store's default changed to dynamodb (its validation then refuses the default inputs)
# each fail the plan of this file's first run, and every run after it is skipped.
run "under_memory_the_cell_is_phase_1_s_unchanged" {
  command = plan

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task.statement : s.sid])
      == toset(["ReadRegistryAndReleases", "ReadClientSecrets"])
    )
    error_message = "On the default inputs the task role holds Phase 1's two grants, since #787 removed the third: no table grant and no ring grant."
  }

  assert {
    condition = (
      toset([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.name
      ])
      == toset([
        "ASPNETCORE_HTTP_PORTS",
        "Assets__Bucket",
        "ForwardedHeaders__TrustedNetworks__0",
        "ForwardedHeaders__TrustedNetworks__1",
        "Issuers__cognito-poc__Authority",
        "Issuers__cognito-poc__BrowserOrigin",
        "Issuers__cognito-poc__Profile",
        "Platform__Cell",
        "Policy__AllowedHostSuffixes__0",
        "Policy__AllowedUpstreams__0",
        "Policy__AllowedUpstreams__1",
        "Registry__Bucket",
        "Registry__Key",
        "Registry__PollSeconds",
        "Session__MaxSessions",
        "Session__Store",
      ])
    )
    error_message = "On the default inputs the gateway's environment is Phase 1's, key for key: no Session__TableName and no DataProtection__ setting."
  }

  assert {
    condition = one([
      for e in one([
        for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
      ]).environment : e if e.name == "Session__Store"
    ]).value == "memory"
    error_message = "On the default inputs Session__Store is memory."
  }
}

# Under memory the plan is Phase 1's byte for byte (#417). The continuity inputs reach three things:
# the session table, the task role's statements and the gateway container's definition. On the
# default inputs, which are memory with no ring, the first plans no instance, and the other two are
# pinned by SHA-256 to the values the module planned before #338 added the inputs (cb8dafd) and
# still planned at 83c3055, where #417 forked: both commits give the same two digests. The statements
# are hashed as configured rather than as rendered JSON, because the mock provider renders no policy
# (see the mock_data block at the top). Every other resource is untouched by the inputs, and the
# runs above already hold each of them.
#
# A digest is a literal, so a Phase 1 change that is meant to alter either object fails here too.
# That is the point: the author then says, in the same change, that the Phase 1 plan moved. The
# failing assertion prints the new digest as its "actual" value. It has moved five times. First #347 put
# stopTimeout = 30 on the gateway container, whichever the inputs, because F1's shutdown relations
# hold of a one-task cell as of a two-task one (the run on the roll above). 30 is Fargate's default,
# so a task behaves as before, but the definition's bytes changed, the next apply registers a new
# revision and rolls the service once. Then #786 gave the container linuxParameters, dropping every
# capability and running an init process, whichever the inputs (the run on its capabilities above);
# that too registers a new revision and rolls the service once. Then #1006 spelled out the values ECS
# fills in, capabilities.add, hostPort and the empty mountPoints, systemControls and volumesFrom (the
# run on ECS-filled values above), which ends the replacement #786 caused on every plan after an
# apply; the first apply after it registers one more revision and rolls the service once. Then #787
# made the roots read-only and gave the gateway its /tmp mount point (the runs on the read-only root
# and on the one writable path above), and took the SessionManagerMessages statement off the task
# role, which moved the statements' digest for the first time; that apply registers one more revision
# and rolls the service once. Then #1352 took ssm:GetParameters off ReadClientSecrets, since the
# gateway never sends it and contracts/runtime-contract.md does not name it, which moved the
# statements' digest a second time; the role's policy changes in place and the task definition does
# not. The digests below are the definition with all four, and the statements with the tunnel's grant
# and the batched read gone.
#
# Mutations that turn this run red: the table's count made 1 (the table then exists under memory);
# any environment value on the default changed, or one added or removed (Session__MaxSessions to
# 20000; Session__TableName set unconditionally); a statement's action, resource or order changed
# (ReadClientSecrets gaining ssm:GetParameterHistory); the ring's statements made unconditional.
run "under_memory_the_plan_is_phase_1_s_byte_for_byte" {
  command = plan

  assert {
    condition     = var.session_store == "memory" && var.data_protection_parameter_prefix == "" && var.data_protection_kms_key_id == ""
    error_message = "The default inputs are Phase 1's: session_store memory, no ring prefix and no key id."
  }

  assert {
    condition     = !can(aws_dynamodb_table.sessions[0].name)
    error_message = "Under memory the cell plans no session table, and so no appId index."
  }

  assert {
    condition     = sha256(aws_ecs_task_definition.gateway.container_definitions) == "9a07d99ae0a334c752920b8f77a9ce986a8c802df720c35bba6efac9db64be98"
    error_message = "Under memory the gateway's container definition is the one Phase 1 planned before #338 plus #347's stopTimeout, #786's linuxParameters, #1006's ECS-filled values and #787's read-only roots and /tmp mount point, byte for byte."
  }

  assert {
    condition     = sha256(jsonencode(data.aws_iam_policy_document.task.statement)) == "f48db557671471ddf81523fc6d961d976a93bf292b10b78cbe67be723719f7ab"
    error_message = "Under memory the task role's statements are the ones Phase 1 planned before #338 less the ssmmessages grant #787 removed and the ssm:GetParameters #1352 removed, byte for byte."
  }
}

# The ring is independent of the store, as in the gateway (P2-2 decision 16): a memory cell may share a
# ring, and then carries the ring's grants and settings but no table.
run "a_ring_under_memory_carries_the_ring_and_no_table" {
  command = plan

  variables {
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = (
      toset([for s in data.aws_iam_policy_document.task.statement : s.sid])
      == toset(["ReadRegistryAndReleases", "ReadClientSecrets", "ReadWriteKeyRing", "TagKeyRingOnCreate"])
    )
    error_message = "A ring with the memory store grants the ring and not the table."
  }

  assert {
    condition = (
      contains([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.name
      ], "DataProtection__ParameterPrefix")
      && !contains([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.name
      ], "Session__TableName")
    )
    error_message = "A ring with the memory store sets DataProtection__ParameterPrefix and no Session__TableName."
  }
}

# --- Fragments (#961): the two optional policy values --------------------------------------------
#
# On the default inputs neither key is set, which under_memory_the_cell_is_phase_1_s_unchanged and
# under_memory_the_plan_is_phase_1_s_byte_for_byte above hold with their literals unedited. These
# runs hold the other side: set, each arrives under its contract name as its decimal string, and
# below 1 each is refused at plan.

# Each key counts only when the contract's Policy section names its leaf, so a schema that drops or
# renames either key fails this run until the module follows. terraform test refuses an assertion
# that reads the schema alone ("Invalid assert expression: The condition expression must refer to
# at least one object from elsewhere in the configuration", Terraform 1.11.0), so the schema is read
# in the same filter that finds the key in the gateway's environment.
#
# Mutations that turn this run red: FragmentsPerShell or MergeBudget deleted from
# contracts/platform-config.schema.json -> Policy.properties; either key dropped from ecs.tf's
# platform_configuration, or renamed (Policy__MergeBudgets); either value read from the other input.
run "set_the_fragment_inputs_arrive_as_the_contract_s_policy_keys_with_their_decimal_strings" {
  command = plan

  variables {
    fragments_per_shell = 4
    merge_budget        = 7
  }

  assert {
    condition = alltrue([
      for leaf, expected in { FragmentsPerShell = "4", MergeBudget = "7" } :
      one([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.value if e.name == "Policy__${leaf}" && contains(keys(jsondecode(file("../../../contracts/platform-config.schema.json")).properties.Policy.properties), leaf)
      ]) == expected
    ])
    error_message = "Set, fragments_per_shell = 4 arrives as Policy__FragmentsPerShell = \"4\" and merge_budget = 7 as Policy__MergeBudget = \"7\", each under a key the contract's Policy section names."
  }
}

# Mutations that turn this run red: fragments_per_shell's validation made >= 0, or removed.
run "a_fragments_per_shell_of_0_is_refused" {
  command = plan

  variables {
    fragments_per_shell = 0
  }

  expect_failures = [var.fragments_per_shell]
}

# Mutations that turn this run red: merge_budget's validation made >= 0, or removed.
run "a_merge_budget_of_0_is_refused" {
  command = plan

  variables {
    merge_budget = 0
  }

  expect_failures = [var.merge_budget]
}

# The schema types both as integers, and the binder cannot read "2.5" as one.
#
# Mutations that turn this run red: the floor() half of either input's validation removed.
run "a_fractional_fragments_per_shell_is_refused" {
  command = plan

  variables {
    fragments_per_shell = 2.5
  }

  expect_failures = [var.fragments_per_shell]
}

run "a_fractional_merge_budget_is_refused" {
  command = plan

  variables {
    merge_budget = 2.5
  }

  expect_failures = [var.merge_budget]
}

# --- Continuity (#347, #332 D6): the two-task shape, behind multi_task --------------------------
#
# One switch sets the whole shape (#347 Q4), so these runs hold both of its sides: on the default
# inputs the cell is Phase 1's one public task with none of the private half, and under the switch it
# is two tasks over two private subnets in two zones with no public address, one NAT gateway with its
# Elastic IP in the first zone's public subnet, a private route table per zone routing out through
# it, and the S3 and DynamoDB gateway endpoints on both tables. The expected subnets are worked by
# hand from vpc_cidr 10.20.0.0/16: /24s at cidrsubnet indices 2 and 3 (#347 Q11), after the public
# subnets' 0 and 1.

# Mutations that turn this run red: any gated declaration's count or for_each left unconditional;
# desired_count 2 unconditionally; assign_public_ip = false unconditionally; rebalancing set on the
# defaults.
run "on_the_default_inputs_the_cell_is_one_public_task_with_no_private_half" {
  command = plan

  assert {
    condition = (
      length(aws_subnet.private) == 0 && length(aws_eip.nat) == 0 && length(aws_nat_gateway.egress) == 0
      && length(aws_route_table.private) == 0 && length(aws_route.private_egress) == 0
      && length(aws_route_table_association.private) == 0 && length(aws_vpc_endpoint.gateway) == 0
    )
    error_message = "On the default inputs the cell plans no private subnet, Elastic IP, NAT gateway, private route table, route, association or gateway endpoint (#347): Phase 1's network is unchanged."
  }

  assert {
    condition     = aws_ecs_service.gateway.desired_count == 1 && aws_ecs_service.gateway.network_configuration[0].assign_public_ip && aws_ecs_service.gateway.availability_zone_rebalancing != "ENABLED"
    error_message = "On the default inputs the service runs one task with a public address and leaves rebalancing to ECS (#347): Phase 1's compute is unchanged."
  }
}

# Mutations that turn this run red: the private subnets at indices 0 and 1, or in one zone, or with
# map_public_ip_on_launch true; a NAT gateway per zone, or in a private subnet; a route to the
# internet gateway; an association left off; an endpoint on one table, or of the Interface type, or a
# third endpoint; the NAT gateway given no allocation_id; desired_count 1; the service left in the public subnets, or with a public address;
# rebalancing off; the task's egress opened beyond 443.
run "under_multi_task_two_tasks_sit_in_two_private_subnets_in_two_zones_behind_one_nat_gateway_and_two_gateway_endpoints" {
  command = plan

  variables {
    multi_task                       = true
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = (
      { for zone, s in aws_subnet.private : zone => s.cidr_block }
      == { "us-east-1a" = "10.20.2.0/24", "us-east-1b" = "10.20.3.0/24" }
      && alltrue([for zone, s in aws_subnet.private : s.availability_zone == zone && !s.map_public_ip_on_launch])
    )
    error_message = "Under multi_task the cell has two private subnets, 10.20.2.0/24 in us-east-1a and 10.20.3.0/24 in us-east-1b, neither giving a public address on launch (#347 Q11)."
  }

  assert {
    condition = (
      length(aws_eip.nat) == 1 && aws_eip.nat[0].domain == "vpc"
      && length(aws_nat_gateway.egress) == 1
      && aws_nat_gateway.egress[0].subnet_id == "subnet-0a"
      && aws_nat_gateway.egress[0].allocation_id == "eipalloc-0"
    )
    error_message = "Under multi_task the cell has one NAT gateway, with its own Elastic IP, in the first zone's public subnet (#347 Q2): zone failure is out of G6's scope (#332 F15)."
  }

  assert {
    condition = (
      length(aws_route_table.private) == 2
      && { for zone, r in aws_route.private_egress : zone => [r.route_table_id, r.destination_cidr_block, r.nat_gateway_id] }
      == { "us-east-1a" = ["rtb-1a", "0.0.0.0/0", "nat-0"], "us-east-1b" = ["rtb-1b", "0.0.0.0/0", "nat-0"] }
      && { for zone, a in aws_route_table_association.private : zone => [a.subnet_id, a.route_table_id] }
      == { "us-east-1a" = ["subnet-1a", "rtb-1a"], "us-east-1b" = ["subnet-1b", "rtb-1b"] }
    )
    error_message = "Under multi_task each private subnet has its own route table, whose default route is the one NAT gateway (#347 Q11): a second NAT gateway, or a regional one, is then a new gateway and a route change."
  }

  assert {
    condition = (
      { for name, e in aws_vpc_endpoint.gateway : name => [e.service_name, e.vpc_endpoint_type, e.route_table_ids] }
      == {
        "s3"       = ["com.amazonaws.us-east-1.s3", "Gateway", toset(["rtb-1a", "rtb-1b"])]
        "dynamodb" = ["com.amazonaws.us-east-1.dynamodb", "Gateway", toset(["rtb-1a", "rtb-1b"])]
      }
    )
    error_message = "Under multi_task the S3 and DynamoDB gateway endpoints sit on both private route tables (#347 Q15), and there is no other endpoint."
  }

  assert {
    condition = (
      aws_ecs_service.gateway.desired_count == 2
      && aws_ecs_service.gateway.network_configuration[0].subnets == toset(["subnet-1a", "subnet-1b"])
      && !aws_ecs_service.gateway.network_configuration[0].assign_public_ip
      && aws_ecs_service.gateway.availability_zone_rebalancing == "ENABLED"
    )
    error_message = "Under multi_task the service runs two tasks over the two private subnets with no public address, with availability-zone rebalancing on (#347 Q14)."
  }

  assert {
    condition     = aws_lb.cell.subnets == toset(["subnet-0a", "subnet-0b"])
    error_message = "Under multi_task the load balancer stays in the public subnets."
  }

  assert {
    condition = (
      aws_vpc_security_group_egress_rule.task_https_out.from_port == 443
      && aws_vpc_security_group_egress_rule.task_https_out.to_port == 443
      && aws_vpc_security_group_egress_rule.task_https_out.ip_protocol == "tcp"
    )
    error_message = "Under multi_task the task's egress stays 443 alone: the NAT gateway changes the route out, not what the task may send."
  }
}

# Q13: the gateway trusts X-Forwarded-For from the load balancer's subnets alone, so no private
# subnet, where the tasks now sit, is a trusted network. Mutations that turn this run red: the trusted
# networks built from every subnet, or from the service's subnets.
run "under_multi_task_no_private_subnet_is_a_trusted_network" {
  command = plan

  variables {
    multi_task                       = true
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = (
      toset([
        for e in one([
          for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"
        ]).environment : e.value if startswith(e.name, "ForwardedHeaders__TrustedNetworks__")
      ])
      == toset(["10.20.0.0/24", "10.20.1.0/24"])
    )
    error_message = "Under multi_task ForwardedHeaders:TrustedNetworks is still the two public subnets the load balancer sits in, and names no private subnet (#347 Q13)."
  }
}

# Turning the switch on updates the service in place, and Terraform orders that update only after what
# the service refers to or depends on. It refers to the private subnets and not to their way out, so
# the wait is the service's own depends_on (#1992). A plan shows no dependency, so it is read from the
# source: comments in all three of Terraform's forms are stripped, and the list is taken from the
# gateway service's block alone.
# Containment, not equality: the service may wait for more.
#
# Mutations that turn this run red: any one of the five taken out of the list; one commented out in it
# with #, // or /* */; the list moved to aws_ecs_service.bastion.
run "the_gateway_service_waits_for_its_private_route_its_endpoints_and_both_roles_policies" {
  command = plan

  assert {
    condition = length(setsubtract(
      [
        "aws_route.private_egress",
        "aws_route_table_association.private",
        "aws_vpc_endpoint.gateway",
        "aws_iam_role_policy.task_execution",
        "aws_iam_role_policy.task",
      ],
      flatten([
        for block in regexall("(?ms)^resource\\s+\"aws_ecs_service\"\\s+\"gateway\"\\s*\\{.*?^\\}", file("${path.module}/ecs.tf")) : [
          for list in regexall("(?ms)^  depends_on\\s*=\\s*\\[(.*?)\\]", replace(block, "/(?s:/\\*.*?\\*/)|(?m:(?:#|//).*$)/", "")) :
          regexall("[a-z0-9_]+\\.[a-z0-9_]+", list[0])
        ]
      ])
    )) == 0
    error_message = "aws_ecs_service.gateway's depends_on names the private route, its table associations, the gateway endpoints and both roles' policies, so turning multi_task on moves the tasks after their way out exists (#1992)."
  }
}

# Two tasks on the memory store hold two session sets, so the switch needs the durable store (#347
# Q12). Both of multi_task's validations sit on the one variable, so this run keeps vpc_cidr at /16,
# which the other passes. Mutations that turn this run red: the store validation removed, or its
# condition made !var.multi_task || var.session_store != "nope".
run "multi_task_without_dynamodb_is_refused_at_plan" {
  command = plan

  variables {
    multi_task = true
  }

  expect_failures = [var.multi_task]
}

# Four /24 subnets under the switch need /22 (#583): a /23 holds Phase 1's two and is refused with the
# switch on, the durable store set so that only the range can be what fails. Mutations that turn this
# run red: the range validation removed, or its floor made <= 23.
run "multi_task_with_a_23_is_refused_at_plan" {
  command = plan

  variables {
    vpc_cidr                         = "10.20.0.0/23"
    multi_task                       = true
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  expect_failures = [var.multi_task]
}

# The refusal names both inputs, read from the source as the session_store refusal's is above.
run "the_multi_task_refusal_names_both_inputs" {
  command = plan

  assert {
    condition = anytrue([
      for m in regexall("(?s)error_message\\s*=\\s*\"((?:[^\"\\\\]|\\\\.)*)\"", one(regexall("(?ms)^variable \"multi_task\" \\{.*?^\\}", file("${path.module}/variables.tf")))) :
      strcontains(m[0], "multi_task") && strcontains(m[0], "session_store")
    ])
    error_message = "The refusal of multi_task = true without the durable store names both multi_task and session_store (#347 Q12)."
  }
}

# --- The bastion, the tunnel's hop (#1167, #1168) ---------------------------------------------------
#
# Four declarations behind the bastion input, off by default: aws_ecs_service.bastion,
# aws_ecs_task_definition.bastion, aws_iam_role.bastion_task and aws_iam_role_policy.bastion_task.
# The platform root's P-01 runs count them; these hold what each is. The image below is the sample
# image's form, a digest reference; the digest is a placeholder.

run "on_the_default_inputs_the_module_declares_no_bastion" {
  command = plan

  assert {
    condition = (
      length(aws_ecs_service.bastion) == 0
      && length(aws_ecs_task_definition.bastion) == 0
      && length(aws_iam_role.bastion_task) == 0
      && length(aws_iam_role_policy.bastion_task) == 0
    )
    error_message = "With bastion at its default, false, the module plans none of the bastion's four resources: Phase 1's cell has no bastion (#1167)."
  }

  assert {
    condition     = output.ecs_bastion_service == null
    error_message = "With no bastion the ecs_bastion_service output is null, which Terraform leaves out of terraform output -json, so the outputs document has no ecsBastionService (#1167)."
  }
}

# P-03's form for the bastion's role (#1167, the decision's reading of P-03): its whole grant is the
# four ssmmessages actions. The policy is written out in the resource (iam.tf), so this reads the
# JSON the role is given, whole: a fifth action, a second statement, a resource narrower or wider
# than "*", a Deny, a NotAction or a condition each changes the document and fails here. Mutations
# that turn this run red: ssm:GetParameter added to the actions; a second statement granting
# s3:GetObject; the policy attached to the gateway's task role.
run "the_bastion_task_role_holds_the_four_ssmmessages_permissions_and_nothing_else" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }

  assert {
    condition = jsondecode(aws_iam_role_policy.bastion_task[0].policy) == {
      Version = "2012-10-17"
      Statement = [{
        Sid    = "SessionManagerMessages"
        Effect = "Allow"
        Action = [
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ]
        Resource = "*"
      }]
    }
    error_message = "The bastion task role's one policy holds one statement, an Allow of the four ssmmessages actions on \"*\", and nothing else (#1167): the four an ECS Exec session needs of a task's role."
  }

  assert {
    condition     = aws_iam_role_policy.bastion_task[0].role == aws_iam_role.bastion_task[0].id
    error_message = "The bastion's policy is on the bastion's role: on the gateway's task role it would widen P-03's role and leave the bastion's with no grant."
  }
}

# The bastion's task never runs as the gateway's task role, which reads the registry and the client
# secrets, and needs no execution role: the image is public and the container writes no log. Mutation
# that turns this run red: task_role_arn = aws_iam_role.task.arn; execution_role_arn set to the
# execution role.
run "the_bastion_task_names_its_own_role_never_the_gateway_s" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }

  assert {
    condition = (
      aws_ecs_task_definition.bastion[0].task_role_arn == aws_iam_role.bastion_task[0].arn
      && aws_ecs_task_definition.bastion[0].task_role_arn != aws_iam_role.task.arn
    )
    error_message = "The bastion's task definition carries the bastion's own task role and never the gateway's, which reads this cell's bucket prefixes and client secrets (#1167)."
  }

  assert {
    condition     = aws_ecs_task_definition.bastion[0].execution_role_arn == null
    error_message = "The bastion's task definition names no execution role: it pulls a public image and writes no log, so the agent needs no grant (#1168). If it ever needs one, it names the cell's existing execution role."
  }
}

# The bastion's role trusts what the cell's two roles trust: the shared document, which the run
# both_roles_are_assumable_only_by_ecs_tasks_in_this_account holds to ECS tasks in this account and
# Region. The document's JSON is a sentinel (override_data above), so a role given any other trust
# fails here. Mutations that turn this run red: a trust document of its own naming ec2.amazonaws.com;
# one naming ECS tasks with no account condition.
run "the_bastion_role_is_assumable_only_by_ecs_tasks_in_this_account" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }

  assert {
    condition     = aws_iam_role.bastion_task[0].assume_role_policy == data.aws_iam_policy_document.ecs_tasks_trust.json
    error_message = "The bastion's role trusts ECS tasks in this account through the trust document the cell's two roles share, and nothing else (#1167)."
  }
}

# The service: one task, Exec on, in the gateway's cluster and network, in no target group.
# Mutations that turn this run red, one each: a load_balancer block on the target group;
# enable_execute_command false; desired_count 2, or var.multi_task ? 2 : 1 under the next run; the
# security group made the ALB's; the subnets made the public ones under multi_task.
run "the_bastion_service_runs_one_exec_task_in_the_task_group_and_no_load_balancer" {
  command = plan

  # The bastion task definition's ARN, known at plan, so the service can be checked to run it.
  override_resource {
    target          = aws_ecs_task_definition.bastion[0]
    override_during = plan
    values          = { arn = "arn:aws:ecs:us-east-1:111122223333:task-definition/spa-platform-poc_bastion:1" }
  }

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }

  assert {
    condition     = length(aws_ecs_service.bastion[0].load_balancer) == 0
    error_message = "The bastion's service has no load balancer block: the bastion is in no target group, and the load balancer sends nothing to it (#1167)."
  }

  assert {
    condition     = aws_ecs_service.bastion[0].enable_execute_command
    error_message = "ECS Exec is on for the bastion's service: tunnel.sh's port forward is an ECS Exec session on its task (#1167)."
  }

  assert {
    condition     = aws_ecs_service.bastion[0].desired_count == 1
    error_message = "The bastion's service runs exactly one task: the input on and applied is one running bastion task, and nothing starts or stops it but an apply (#1167, sub-question 2.2)."
  }

  assert {
    condition     = aws_ecs_service.bastion[0].network_configuration[0].security_groups == toset([aws_security_group.task.id])
    error_message = "The bastion's task is in the task security group alone: no rule changes, and the load balancer's group admits 443 from that group, which is the bastion's path to it (#1167, sub-question 3.2)."
  }

  assert {
    condition = (
      aws_ecs_service.bastion[0].network_configuration[0].subnets == aws_ecs_service.gateway.network_configuration[0].subnets
      && aws_ecs_service.bastion[0].network_configuration[0].assign_public_ip == aws_ecs_service.gateway.network_configuration[0].assign_public_ip
      && aws_ecs_service.bastion[0].network_configuration[0].subnets == toset([for s in aws_subnet.public : s.id])
      && aws_ecs_service.bastion[0].network_configuration[0].assign_public_ip
    )
    error_message = "On Phase 1's shape the bastion's task sits where the gateway's does, in the public subnets with a public address, its only route out to Session Manager (#1167)."
  }

  assert {
    condition = (
      aws_ecs_service.bastion[0].cluster == aws_ecs_cluster.cell.id
      && aws_ecs_service.bastion[0].task_definition == aws_ecs_task_definition.bastion[0].arn
      && aws_ecs_service.bastion[0].launch_type == "FARGATE"
    )
    error_message = "The bastion's service runs the bastion's task definition on Fargate in the gateway's cluster, the cluster the outputs document names (#1167)."
  }

  assert {
    condition     = output.ecs_bastion_service == aws_ecs_service.bastion[0].name && can(regex(jsondecode(file("../../../contracts/infra-outputs.schema.json"))["$defs"].awsName.pattern, output.ecs_bastion_service))
    error_message = "ecs_bastion_service is the bastion service's name, in the contract's awsName form, for the outputs document's ecsBastionService (#1167)."
  }
}

run "under_multi_task_the_bastion_runs_where_the_gateway_s_tasks_run" {
  command = plan

  variables {
    bastion                          = true
    bastion_image                    = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    multi_task                       = true
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  assert {
    condition = (
      aws_ecs_service.bastion[0].network_configuration[0].subnets == toset([for s in aws_subnet.private : s.id])
      && !aws_ecs_service.bastion[0].network_configuration[0].assign_public_ip
      && aws_ecs_service.bastion[0].network_configuration[0].security_groups == toset([aws_security_group.task.id])
      && aws_ecs_service.bastion[0].desired_count == 1
    )
    error_message = "Under multi_task the bastion's one task sits where the gateway's two do, in the private subnets with no public address and in the task security group, and goes out through the NAT gateway (#1167)."
  }
}

# The bastion's service has the gateway service's gap in the same subnets, so it carries its own wait
# (#2037): the three network resources, and its one role's policy where the gateway has two. It is read
# from the source as the gateway's is, in
# the_gateway_service_waits_for_its_private_route_its_endpoints_and_both_roles_policies, whose comment
# says how. The list is a literal with no condition on multi_task, so one read covers both its values.
#
# Mutations that turn this run red: any one of the four taken out of the list; one commented out in it
# with #, // or /* */; the list left on aws_ecs_service.gateway alone.
run "the_bastion_service_waits_for_its_private_route_its_endpoints_and_its_role_s_policy" {
  command = plan

  assert {
    condition = length(setsubtract(
      [
        "aws_route.private_egress",
        "aws_route_table_association.private",
        "aws_vpc_endpoint.gateway",
        "aws_iam_role_policy.bastion_task",
      ],
      flatten([
        for block in regexall("(?ms)^resource\\s+\"aws_ecs_service\"\\s+\"bastion\"\\s*\\{.*?^\\}", file("${path.module}/ecs.tf")) : [
          for list in regexall("(?ms)^  depends_on\\s*=\\s*\\[(.*?)\\]", replace(block, "/(?s:/\\*.*?\\*/)|(?m:(?:#|//).*$)/", "")) :
          regexall("[a-z0-9_]+\\.[a-z0-9_]+", list[0])
        ]
      ])
    )) == 0
    error_message = "aws_ecs_service.bastion's depends_on names the private route, its table associations, the gateway endpoints and the bastion role's policy, so its task starts after its way out and its permissions exist (#2037)."
  }
}

# The task and its one container. Mutations that turn this run red, one each:
# readonlyRootFilesystem true; the image a constant rather than var.bastion_image; a second
# container; linuxParameters left out; capabilities.add left out; mountPoints left out.
run "the_bastion_container_runs_the_image_given_with_a_writable_root_and_the_gateway_s_hardening" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
  }

  assert {
    condition     = [for c in jsondecode(aws_ecs_task_definition.bastion[0].container_definitions) : c.name] == ["bastion"]
    error_message = "The bastion's task has one container, bastion, the name tools/scripts/cell-common.sh's BASTION_CONTAINER gives tunnel.sh (#1167)."
  }

  assert {
    condition     = one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).image == var.bastion_image
    error_message = "The bastion's container runs bastion_image as given, by digest, so a routine apply never moves it."
  }

  # ECS Exec does not support a read-only root: "making the root file system read-only using the
  # readonlyRootFilesystem task definition parameter, or any other method, isn't supported"
  # (https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ecs-exec.html). try() so an absent
  # value fails rather than errors.
  assert {
    condition     = try(one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).readonlyRootFilesystem == false, false)
    error_message = "The bastion's root filesystem is writable, explicitly: ECS Exec does not support a read-only one, and the session is the bastion's whole purpose (#1167)."
  }

  # The gateway's own linuxParameters (#786) and ECS's filled-in values (#1006), so the definition
  # ECS reads back is the configured one and a re-plan never replaces it under a live tunnel.
  assert {
    condition = try(
      one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).linuxParameters
      == one([for c in jsondecode(aws_ecs_task_definition.gateway.container_definitions) : c if c.name == "gateway"]).linuxParameters,
      false
    )
    error_message = "The bastion's container drops every capability, adds none back and runs an init process, the gateway's one value (#786), with capabilities.add spelled out (#1006)."
  }

  assert {
    condition = try(
      one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).mountPoints == []
      && one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).systemControls == []
      && one(jsondecode(aws_ecs_task_definition.bastion[0].container_definitions)).volumesFrom == [],
      false
    )
    error_message = "The bastion's container spells out mountPoints, systemControls and volumesFrom as the empty lists ECS reads back (#1006)."
  }

  assert {
    condition = (
      aws_ecs_task_definition.bastion[0].runtime_platform[0].cpu_architecture == "ARM64"
      && aws_ecs_task_definition.bastion[0].requires_compatibilities == toset(["FARGATE"])
      && aws_ecs_task_definition.bastion[0].network_mode == "awsvpc"
      && aws_ecs_task_definition.bastion[0].family != aws_ecs_task_definition.gateway.family
    )
    error_message = "The bastion's task is ARM64 Fargate in awsvpc, as the gateway's is, in a family of its own, which teardown.sh deletes by its exact name (#1168)."
  }
}

# bastion_image is held to gateway_image's rule. A bastion with no image is refused at plan, before
# the role and its policy would be created by an apply that ECS then refuses.
run "a_bastion_with_no_image_is_refused" {
  command = plan

  variables {
    bastion = true
  }

  expect_failures = [var.bastion_image]
}

run "a_bastion_image_named_by_tag_is_refused" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged:stable-alpine"
  }

  expect_failures = [var.bastion_image]
}

run "a_bastion_image_with_a_short_digest_is_refused" {
  command = plan

  variables {
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123abcd"
  }

  expect_failures = [var.bastion_image]
}

# The bastion's names, at the cell name's longest. The family and the role carry an underscore, which
# no cell name holds, so no other cell's names can equal them (ecs.tf); the role still begins
# spa-platform-{cell}-, the prefix the CI plan role may read (infra/bootstrap/ci-role.tf). Mutation
# that turns this run red: the family named "${local.name_prefix}-bastion".
run "the_bastion_s_names_are_legal_and_no_other_cell_s" {
  command = plan

  variables {
    cell          = "abcdefghijklmnopqrstuv"
    bastion       = true
    bastion_image = "public.ecr.aws/nginx/nginx-unprivileged@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }

  assert {
    condition = (
      length(aws_iam_role.bastion_task[0].name) <= 64
      && startswith(aws_iam_role.bastion_task[0].name, "spa-platform-${var.cell}-")
      && length(aws_ecs_task_definition.bastion[0].family) <= 255
      && can(regex("^[A-Za-z0-9_-]+$", aws_ecs_task_definition.bastion[0].family))
    )
    error_message = "The bastion's role name fits IAM's 64 characters and begins spa-platform-{cell}-; its family fits ECS's rule."
  }

  # A name no cell can produce: every name the cell's rule admits is lowercase letters, digits and
  # hyphens, so each bastion name holds a character outside that, read from the rule itself.
  assert {
    condition = alltrue([
      for name in [aws_ecs_task_definition.bastion[0].family, aws_iam_role.bastion_task[0].name] :
      strcontains(name, "_") && !can(regex("^spa-platform-[a-z0-9][a-z0-9-]{1,20}[a-z0-9]$", name))
    ])
    error_message = "The bastion's family and role hold an underscore, which no cell name does, so neither is any other cell's family or role (#1168)."
  }

  assert {
    condition = alltrue([
      aws_ecs_task_definition.bastion[0].tags["Name"] == aws_ecs_task_definition.bastion[0].family,
      aws_ecs_service.bastion[0].tags["Name"] == "spa-platform-${var.cell}-${aws_ecs_service.bastion[0].name}",
      aws_iam_role.bastion_task[0].tags["Name"] == aws_iam_role.bastion_task[0].name,
    ])
    error_message = "Each bastion resource names itself in a Name tag, which merges with the three tags the root applies (contracts/resource-tags.md)."
  }
}

# Each of the four carries exactly count = var.bastion ? 1 : 0 (#1167, item 2), read from the source:
# the platform root's run under the switch counts the service, its task definition and the policy at
# their planned instances, but the role only at one or none (its comment says why), so a role made
# ? 2 : 0 is caught here. Mutations that turn this run red: any of the four with ? 2 : 0, or with
# local.bastion; one of them with no count line.
run "the_bastion_s_four_declarations_each_carry_exactly_the_bastion_switch" {
  command = plan

  assert {
    condition = alltrue([
      for address in ["aws_ecs_service.bastion", "aws_ecs_task_definition.bastion", "aws_iam_role.bastion_task", "aws_iam_role_policy.bastion_task"] :
      length([
        for m in regexall("(?ms)^resource\\s+\"([^\"]+)\"\\s+\"([^\"]+)\"\\s*\\{(.*?)^\\}", join("\n", [for f in fileset(path.module, "*.tf") : file("${path.module}/${f}")])) :
        m if "${m[0]}.${m[1]}" == address && length(regexall("(?m)^  count\\s*=\\s*var\\.bastion \\? 1 : 0$", m[2])) == 1
      ]) == 1
    ])
    error_message = "Each of the bastion's four declarations carries exactly count = var.bastion ? 1 : 0: one instance under the switch and none without it (#1167)."
  }
}

# --- P-03 under a second cell name (#1788) -----------------------------------------------------
#
# P-03 says the task role reads "this cell's" bucket prefixes and client-secret path, and every run
# above plans the module under one name, poc. Under that one name a grant that typed poc where it
# should read var.cell passes every literal above: with the client-secret path's cell name and the
# ring tag's Cell value hard-coded to poc, the whole suite stayed green (#1247, E2), and a second
# cell built from this module would read the first cell's client secrets. The decision on #1247
# (https://github.com/adammedford/spa-platform/issues/1247#issuecomment-6930202055, Q1 to Q3) makes
# these runs P-03, extended, with no new id: "Planned under two cell names, every grant the task role
# builds from the cell's name names that cell and matches no other; every other grant of the task
# and execution roles is read from a resource the module declares."
#
# The task role's grants are of two kinds. A by-name grant is built from var.cell: the client-secret
# path, the ring path and its children (from an input whose validation holds it to the cell's own
# prefix), and the ring tag's Cell value. A by-reference grant is read from a resource the module
# declares: the bucket (ReadRegistryAndReleases), and the session table and its index
# (ReadWriteSessions). The by-reference grants are held by the runs above, each equal to its
# resource's overridden ARN, and are left as they are. The glob property below is not run over them:
# their ARNs here are the file's fixed mock strings, whatever the cell's name, so it would test the
# mock and not the module (#1247, E4). So the property's subject is every task-role statement but
# those two, and a new statement is in it until it is named here as read from a resource. The ring's
# key (KmsKeyRing) is not planned here: the cell key and its runs are another ticket's (#1247, Q4).
#
# The second name is poc-b, the adversarial neighbour of poc: a hyphen-suffixed form of it, so the
# runs show the gateway's role does not lean on the rule that no cell name is a hyphen-prefix of
# another (#1247, contradiction 9). The module is planned once per name and no run compares two
# plans: a run cannot read another run's policy, and both would hold the same mock ARNs (Q3). No run
# iterates over a list of cells.
#
# A by-name ARN of a cell, below, is one the module's own conventions build for that cell's name
# (contracts/infra-outputs.example.json -> clients[].secretParameter, P2-2 decision 8): an app's
# client secret, a fragment's, the ring's path and a key on the ring. A grant read as IAM reads it
# turns * into any run of characters and ? into one; every other character is itself, so the
# pattern's regular-expression characters are escaped before the two wildcards are rewritten. Each
# grant is read as a pattern once, against the by-name ARNs of the cell's own name and of each
# neighbour, and the set of names it matches must be exactly the cell's own: so the one reading of
# the pattern that shows it matches nothing of a neighbour's also shows it matches the cell's own,
# and a pattern that matched nothing at all would fail.

# The exact strings under poc-b, with the session table and the ring on.
#
# Mutations that turn this run red: in iam.tf the client-secret path's ${var.cell} written as poc
# (1 assertion fails); key_ring_tags' Cell = var.cell written as "poc" (1 fails); key_ring_path_arn
# built from "/spa-platform/poc/data-protection" in place of the input (1 fails).
run "under_a_hyphen_suffixed_second_cell_name_every_grant_built_from_the_name_names_that_cell" {
  command = plan

  variables {
    cell                             = "poc-b"
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc-b/data-protection/"
  }

  # Known at plan, as the runs under dynamodb above have it, so every statement's resources are.
  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadClientSecrets"]).resources
      == toset(["arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc-b/apps/*"])
    )
    error_message = "Under cell poc-b the task role reads poc-b's client-secret path and no other cell's (P-03 under a second cell name)."
  }

  assert {
    condition = (
      one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "ReadWriteKeyRing"]).resources
      == toset([
        "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc-b/data-protection",
        "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc-b/data-protection/*",
      ])
      && one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "TagKeyRingOnCreate"]).resources
      == toset(["arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/poc-b/data-protection/*"])
    )
    error_message = "Under cell poc-b the ring grant names poc-b's ring path and its children, and the tag grant poc-b's ring parameters (P2-2 decisions 8 and 12)."
  }

  assert {
    condition = (
      [
        for c in one([for s in data.aws_iam_policy_document.task.statement : s if s.sid == "TagKeyRingOnCreate"]).condition :
        toset(c.values) if c.variable == "aws:RequestTag/Cell"
      ] == [toset(["poc-b"])]
    )
    error_message = "Under cell poc-b the tag grant admits Cell = poc-b and nothing else: a ring parameter tagged as another cell's is refused (#274)."
  }
}

# The glob property under poc-b, against names that add a hyphen suffix (poc-b-2), add a character
# (poc-b2), drop the suffix (poc) or a character (po), and an unrelated name.
#
# Mutations that turn this run red: in iam.tf the client-secret path's ${var.cell} written as poc
# (it matches poc's ARNs and not poc-b's); the path widened to /spa-platform/${var.cell}*/apps/*
# (poc-b-2 and poc-b2 match); in this run the pattern's * left as * in place of .* (the ring's
# children match nothing, poc-b's own included); the filter's exclusions dropped (the bucket's
# and the table's mock ARNs match no cell). Each fails the run's one assertion.
run "under_the_second_cell_name_no_grant_built_from_the_name_matches_a_neighbouring_cell_s_arn" {
  command = plan

  variables {
    cell                             = "poc-b"
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc-b/data-protection/"
  }

  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = (
      length(flatten([
        for s in data.aws_iam_policy_document.task.statement : tolist(s.resources)
        if !contains(["ReadRegistryAndReleases", "ReadWriteSessions"], s.sid)
      ])) > 0
      && alltrue([
        for r in flatten([
          for s in data.aws_iam_policy_document.task.statement : tolist(s.resources)
          if !contains(["ReadRegistryAndReleases", "ReadWriteSessions"], s.sid)
          ]) : toset([
          for c in flatten([
            for n in ["poc-b", "poc", "poc-b-2", "poc-b2", "po", "another-cell"] : [
              for arn in [
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/apps/app1/client-secret",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/apps/app1/fragments/orders-widget/client-secret",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/data-protection",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/data-protection/key-1",
              ] : { cell = n, arn = arn }
            ]
          ]) : c.cell
          if length(regexall("^${replace(replace(replace(r, "/[.+()\\[\\]{}^$|\\\\]/", "\\$0"), "*", ".*"), "?", ".")}$", c.arn)) > 0
        ]) == toset(["poc-b"])
      ])
    )
    error_message = "Under cell poc-b every task-role grant built from the cell's name, read as an IAM pattern, matches a by-name ARN of poc-b and none of poc, poc-b-2, poc-b2, po or another-cell (P-03 under a second cell name)."
  }
}

# The glob property under poc, against names that add a hyphen suffix (poc-b), add a character
# (poc2) or drop one (po), and an unrelated name.
#
# Mutations that turn this run red: the client-secret path widened to /spa-platform/${var.cell}*/apps/*
# (poc-b and poc2 match); the ring path's trimsuffix replaced by the prefix and a trailing *
# (its children's grant then reads .../data-protection/*/*, which matches no ARN of poc's own); in
# this run the pattern's * left as * in place of .*. Each fails the run's one assertion.
run "under_the_first_cell_name_no_grant_built_from_the_name_matches_a_neighbouring_cell_s_arn" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc/data-protection/"
  }

  override_resource {
    target          = aws_dynamodb_table.sessions[0]
    override_during = plan
    values          = { arn = "arn:aws:dynamodb:us-east-1:111122223333:table/the-arn-aws-returns" }
  }

  assert {
    condition = (
      length(flatten([
        for s in data.aws_iam_policy_document.task.statement : tolist(s.resources)
        if !contains(["ReadRegistryAndReleases", "ReadWriteSessions"], s.sid)
      ])) > 0
      && alltrue([
        for r in flatten([
          for s in data.aws_iam_policy_document.task.statement : tolist(s.resources)
          if !contains(["ReadRegistryAndReleases", "ReadWriteSessions"], s.sid)
          ]) : toset([
          for c in flatten([
            for n in ["poc", "poc-b", "poc2", "po", "another-cell"] : [
              for arn in [
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/apps/app1/client-secret",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/apps/app1/fragments/orders-widget/client-secret",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/data-protection",
                "arn:aws:ssm:us-east-1:111122223333:parameter/spa-platform/${n}/data-protection/key-1",
              ] : { cell = n, arn = arn }
            ]
          ]) : c.cell
          if length(regexall("^${replace(replace(replace(r, "/[.+()\\[\\]{}^$|\\\\]/", "\\$0"), "*", ".*"), "?", ".")}$", c.arn)) > 0
        ]) == toset(["poc"])
      ])
    )
    error_message = "Under cell poc every task-role grant built from the cell's name, read as an IAM pattern, matches a by-name ARN of poc and none of poc-b, poc2, po or another-cell (P-03 under a second cell name)."
  }
}

# The ring's grants are built from data_protection_parameter_prefix, which the runs above give as
# the cell's own; only the input's validation ties it to the name. The refusal of another cell's
# prefix, earlier in this file, names "other", which a validation reading the prefix as starting with
# /spa-platform/<cell> also refuses. Under poc, the hyphen-suffixed neighbour's prefix is the one
# such a validation would admit, and the ring grant would then read poc-b's keys (#1788, the review).
#
# Mutation that turns this run red: the validation's equality written as
# startswith(var.data_protection_parameter_prefix, "/spa-platform/${var.cell}") in variables.tf
# (the run then plans, and expect_failures fails it).
run "under_the_first_cell_name_the_hyphen_suffixed_neighbour_s_ring_prefix_is_refused" {
  command = plan

  variables {
    session_store                    = "dynamodb"
    data_protection_parameter_prefix = "/spa-platform/poc-b/data-protection/"
  }

  expect_failures = [var.data_protection_parameter_prefix]
}
