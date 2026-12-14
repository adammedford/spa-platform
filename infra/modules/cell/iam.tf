# The cell's two roles, and under the bastion input a third, the bastion task's (#1167),
# at the end of this file.
#
# Two, never one. The execution role is the ECS agent's: it pulls the image and opens the log
# stream. The task role is the workload's, and it is the security object of record for the whole
# cell — the one object here where a careless grant is easy to write and hard to notice. It holds
# this cell's bucket prefixes and this cell's client-secret parameter path, which are the two things
# the gateway reads (contracts/s3-layout.md, ADR-0003). Nothing else: a third grant, the four
# ssmmessages permissions the tunnel once needed, went with ECS Exec on the gateway's service (#787)
# and is the bastion's role's whole grant (#1167). The role is the task's, so an extra container
# (variables.tf -> extra_containers) holds every grant here too.
#
# Every statement below is asserted at plan time in tests/module.tftest.hcl, including one
# assertion that fails on a statement the test does not recognise, so a widened grant breaks a test
# instead of waiting for a reviewer to notice. Those runs, with the one that holds the bucket policy
# to refusals only, are P-03, which ADR-0016 makes an assertion on the configuration
# against a mock provider rather than on an applied plan.

data "aws_partition" "current" {}
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

locals {
  # The two top-level prefixes contracts/s3-layout.md lays out: the registry object and every
  # release. Stated here and read out of the contract by the test, so the two have to agree.
  task_readable_prefixes = ["registry", "apps"]

  # The path a client secret is written to, one segment per app
  # (contracts/infra-outputs.example.json -> clients[].secretParameter).
  # Scoped to this cell: another cell's secret is outside it.
  client_secret_parameter_arn = join("", [
    "arn:${data.aws_partition.current.partition}:ssm:",
    "${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}",
    ":parameter/spa-platform/${var.cell}/apps/*",
  ])

  # Continuity (#338). The session table (sessions.tf) and its appId index, behind
  # session_store = "dynamodb". The table's count and the grant below both read this one condition,
  # so the grant exists exactly when the table does.
  session_store_is_dynamodb = var.session_store == "dynamodb"
  session_table_name        = "${local.name_prefix}-sessions"
  session_table_index_name  = "appId"

  # The key ring, behind data_protection_parameter_prefix (P2-2 decisions 8 and 12). The variable's
  # validation holds the prefix to /spa-platform/{cell}/data-protection/, so these ARNs are this
  # cell's ring and no other's. The prefix's own ARN carries no trailing slash: GetParametersByPath
  # is authorised against the path itself as well as its children (P2-2 decision 12).
  key_ring_enabled = var.data_protection_parameter_prefix != ""
  key_ring_path_arn = join("", [
    "arn:${data.aws_partition.current.partition}:ssm:",
    "${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}",
    ":parameter${trimsuffix(var.data_protection_parameter_prefix, "/")}",
  ])

  # The ring's customer-managed key as an ARN, or null for the account's aws/ssm key (#1665). The
  # input is a key ARN or a key id (variables.tf); a key id is the key of that id in this account
  # and Region, which is where Parameter Store resolves it.
  key_ring_kms_key_arn = (
    var.data_protection_kms_key_id == "" ? null :
    startswith(var.data_protection_kms_key_id, "arn:") ? var.data_protection_kms_key_id :
    join("", [
      "arn:${data.aws_partition.current.partition}:kms:",
      "${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}",
      ":key/${var.data_protection_kms_key_id}",
    ])
  )

  # The tags the gateway puts on each ring parameter it creates (#274): the platform's two, and
  # ManagedBy = gateway, since Terraform does not manage them (contracts/resource-tags.md).
  key_ring_tags = {
    Platform  = "spa-platform"
    Cell      = var.cell
    ManagedBy = "gateway"
  }
}

# --- Who may assume them ----------------------------------------------------------------------

# Shared by both roles: only the ECS tasks service, and only on this account's behalf.
#
# The two conditions are the confused-deputy guard AWS documents for a service role. Without them
# the trust policy says "ECS may assume this role" with no account named, and ECS acting for another
# account satisfies it:
# https://docs.aws.amazon.com/IAM/latest/UserGuide/confused-deputy.html
# https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html
data "aws_iam_policy_document" "ecs_tasks_trust" {
  statement {
    sid     = "EcsTasksAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    # ArnLike with a trailing wildcard, because the task ARN is not known until the task runs: the
    # condition names this account's ECS in this region and nothing further.
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values = [
        "arn:${data.aws_partition.current.partition}:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:*",
      ]
    }
  }
}

# --- The execution role: pull an image, open a log stream -------------------------------------

resource "aws_iam_role" "task_execution" {
  name               = "${local.name_prefix}-task-execution"
  description        = "The ECS agent's role for cell ${var.cell}: pulls the task's images and opens its log streams."
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust.json

  tags = { Name = "${local.name_prefix}-task-execution" }
}

# Written out rather than the AmazonECSTaskExecutionRolePolicy managed policy, which grants its ECR
# and logs actions on "*". Here the pull is scoped to this cell's own repositories and the log
# writes to this cell's one log group, which is the same reason infra/bootstrap/ci-role.tf writes
# its own policy instead of attaching ReadOnlyAccess.
data "aws_iam_policy_document" "task_execution" {
  # GetAuthorizationToken takes no resource-level condition: it returns a token for the caller's
  # own registry, so there is nothing to scope it to.
  # https://docs.aws.amazon.com/AmazonECR/latest/userguide/security_iam_service-with-iam.html
  statement {
    sid       = "EcrAuthorization"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "PullCellImages"
    effect = "Allow"

    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]

    resources = [for repository in aws_ecr_repository.repository : repository.arn]
  }

  # CreateLogGroup is absent: Terraform creates the group (ecs.tf), so the agent only ever needs to
  # add a stream to it. Granting the create as well would let the agent write outside the one group
  # contracts/infra-outputs.schema.json has a field for.
  statement {
    sid    = "WriteTaskLogs"
    effect = "Allow"

    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]

    resources = ["${aws_cloudwatch_log_group.gateway.arn}:*"]
  }
}

resource "aws_iam_role_policy" "task_execution" {
  name   = "${local.name_prefix}-task-execution"
  role   = aws_iam_role.task_execution.id
  policy = data.aws_iam_policy_document.task_execution.json
}

# --- The task role: what the gateway process itself may reach ---------------------------------

resource "aws_iam_role" "task" {
  name               = "${local.name_prefix}-task"
  description        = "The gateway process's role for cell ${var.cell}: reads this cell's releases, registry and client secrets, and nothing else."
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust.json

  tags = { Name = "${local.name_prefix}-task" }
}

data "aws_iam_policy_document" "task" {
  # "The gateway cannot write. The task role reads this cell's bucket prefixes; it has no write to
  # the registry (P-03)." -- contracts/s3-layout.md. GetObject alone, and the bucket's own ARN is
  # not among the resources, so no listing is reachable even if an action were added: the gateway
  # does a conditional GET on the registry and GETs keys under prefixes the registry names. Without
  # s3:ListBucket, S3 answers a GET on a missing key with 403, not 404 NoSuchKey
  # (https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html, "Permissions"), and
  # S3ObjectStore reads that 403 as a refused read, not as a missing key
  # (contracts/changes/issue-381-object-read-refusal.md).
  statement {
    sid       = "ReadRegistryAndReleases"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = [for prefix in local.task_readable_prefixes : "${aws_s3_bucket.platform.arn}/${prefix}/*"]
  }

  # A registry entry's clientSecretRef names a parameter and a version, and the gateway resolves it
  # when it builds a snapshot (ADR-0003). GetParameter, the one read the gateway sends, and the one
  # contracts/runtime-contract.md -> "Identity" names: no batched read, no write, no history and no
  # listing.
  #
  # The parameters are SecureString under the AWS-managed key aws/ssm, which is what the
  # parameter's writer chooses when it names no key. No kms:Decrypt is granted here, because the AWS-managed key's own
  # policy admits this account's principals when the call arrives through Systems Manager:
  # https://docs.aws.amazon.com/systems-manager/latest/userguide/ps-restrict-decryption.html
  # A customer-managed replacement key requires a reviewed, explicit kms:Decrypt grant for that
  # key; the AWS-managed-key assumption does not extend to customer-managed keys. The key ring's
  # parameters below are SecureStrings the gateway writes as well as reads, so the customer-managed
  # key data_protection_kms_key_id sets is granted its encrypt side beside kms:Decrypt, in
  # KmsKeyRing below (P2-2 decision 12, #1665). That grant is the ring's key alone, not these
  # parameters'.
  statement {
    sid    = "ReadClientSecrets"
    effect = "Allow"

    actions = ["ssm:GetParameter"]

    resources = [local.client_secret_parameter_arn]
  }

  # No ssmmessages statement (#787). The four an ECS Exec session needs were here while this task was
  # the tunnel's hop; Exec is off on the gateway's service now, and the four are the bastion role's
  # whole grant, below (#1167). They were the one statement on "*", and the tests now hold that no
  # statement is, and that no statement under any sid names an ssmmessages action.

  # Continuity (#338). The four statements below exist only behind their inputs, so a Phase 1 cell
  # holds the two grants above and nothing else.
  #
  # The DynamoDB store's five operations (change request P2-1, item 5 and Decision 7): GetItem, a
  # consistent read; PutItem, create, replace and the lease's acquire, each conditional; DeleteItem,
  # remove and the lease's release; Query on the appId index and BatchWriteItem, RemoveAppAsync's
  # purge. No Scan, no UpdateItem and nothing of the table's administration. The index is named
  # rather than index/*, so the subject index G7 adds (ADR-0028) needs its own reviewed line. The
  # ARN is the table's own, as the bucket's is above (ADR-0014), so the grant is on the table this
  # module creates and not on whatever a name resolves to.
  dynamic "statement" {
    for_each = local.session_store_is_dynamodb ? [1] : []

    content {
      sid    = "ReadWriteSessions"
      effect = "Allow"

      actions = [
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:DeleteItem",
        "dynamodb:Query",
        "dynamodb:BatchWriteItem",
      ]

      resources = [
        aws_dynamodb_table.sessions[0].arn,
        "${aws_dynamodb_table.sessions[0].arn}/index/${local.session_table_index_name}",
      ]
    }
  }

  # The key ring (P2-2 decision 12). PutParameter writes a new key and GetParametersByPath reads the
  # ring, and deliberately no ssm:DeleteParameter: nothing in the platform deletes a key, and a role
  # that cannot delete one cannot lose the ring by accident. Without it an explicit deletion through
  # IKeyManager fails and serving does not. teardown.sh deletes the ring as the operator.
  dynamic "statement" {
    for_each = local.key_ring_enabled ? [1] : []

    content {
      sid    = "ReadWriteKeyRing"
      effect = "Allow"

      actions = [
        "ssm:PutParameter",
        "ssm:GetParametersByPath",
      ]

      resources = [
        local.key_ring_path_arn,
        "${local.key_ring_path_arn}/*",
      ]
    }
  }

  # A PutParameter carrying Tags is authorised as ssm:AddTagsToResource as well (#274), and the
  # gateway tags each ring parameter it creates. The Service Authorization Reference gives the
  # operation both actions, each taking aws:RequestTag/${TagKey} and aws:TagKeys:
  # https://docs.aws.amazon.com/service-authorization/latest/reference/list_ssm.html#list_ssm-operation-PutParameter
  # StringEquals on each tag's value refuses a call that carries none of them, which ForAllValues on
  # aws:TagKeys alone would pass; aws:TagKeys refuses a fourth tag. So the role can tag a ring
  # parameter with the platform's tags and nothing else.
  dynamic "statement" {
    for_each = local.key_ring_enabled ? [1] : []

    content {
      sid       = "TagKeyRingOnCreate"
      effect    = "Allow"
      actions   = ["ssm:AddTagsToResource"]
      resources = ["${local.key_ring_path_arn}/*"]

      dynamic "condition" {
        for_each = local.key_ring_tags

        content {
          test     = "StringEquals"
          variable = "aws:RequestTag/${condition.key}"
          values   = [condition.value]
        }
      }

      condition {
        test     = "ForAllValues:StringEquals"
        variable = "aws:TagKeys"
        values   = keys(local.key_ring_tags)
      }
    }
  }

  # The ring's customer-managed key, behind data_protection_kms_key_id (#1665). Systems Manager
  # encrypts a standard-tier SecureString with kms:Encrypt on PutParameter and decrypts it with
  # kms:Decrypt on a read WithDecryption, in the caller's name, so the role needs both on the key
  # (contracts/runtime-contract.md -> "Identity"); a standard parameter takes no data key, so no
  # GenerateDataKey:
  # https://docs.aws.amazon.com/kms/latest/developerguide/services-parameter-store.html#parameter-policy-kms-encryption
  # The resource is the key's ARN, which variables.tf holds the input to: an IAM statement names a
  # KMS key by its key ARN, never a key id, alias name or alias ARN:
  # https://docs.aws.amazon.com/kms/latest/developerguide/cmks-in-iam-policies.html
  # kms:ViaService confines the grant to calls Parameter Store makes in this Region, the one way the
  # gateway reaches the key:
  # https://docs.aws.amazon.com/kms/latest/developerguide/conditions-kms.html#conditions-kms-via-service
  # The key's own policy has to admit the role too; that policy is the key owner's, not this module's.
  dynamic "statement" {
    for_each = local.key_ring_kms_key_arn != null ? [1] : []

    content {
      sid       = "KmsKeyRing"
      effect    = "Allow"
      actions   = ["kms:Encrypt", "kms:Decrypt"]
      resources = [local.key_ring_kms_key_arn]

      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
      }
    }
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "${local.name_prefix}-task"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# --- The bastion's task role: the tunnel's four permissions and nothing else (#1167) ------------
#
# Behind the bastion input, as the bastion's service and task definition are (ecs.tf). The trust is
# the document the cell's two roles share, ECS tasks in this account and Region and nothing else.
# The grant is the four ssmmessages actions, the whole of what an ECS Exec session needs of a task's
# role (https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html, "ECS Exec
# permissions"): no bucket, no parameter and no other service. Since #787 this is the only role in
# the cell that holds them: the gateway's task role gave them up with ECS Exec on its service.
#
# The document is written out in the policy itself rather than as a policy document data source, so
# the bastion adds no declaration but its four (#1167, item 2), and so tests/module.tftest.hcl reads
# the very JSON the role is given: the mock provider renders no data source's document.

resource "aws_iam_role" "bastion_task" {
  count = var.bastion ? 1 : 0

  name               = "${local.name_prefix}-bastion_task"
  description        = "The bastion task's role for cell ${var.cell}: the four ssmmessages permissions an ECS Exec session needs, and nothing else."
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_trust.json

  tags = { Name = "${local.name_prefix}-bastion_task" }
}

resource "aws_iam_role_policy" "bastion_task" {
  count = var.bastion ? 1 : 0

  name = "${local.name_prefix}-bastion_task"
  role = aws_iam_role.bastion_task[0].id
  policy = jsonencode({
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
  })
}
