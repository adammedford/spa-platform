variable "region" {
  description = "The region this cell lives in. The same region as the state bucket."
  type        = string
  default     = "us-east-1"
}

variable "cell" {
  description = <<-EOT
    The cell name, which is part of every resource name (ADR-0012). It is the same
    value as Platform:Cell in platform configuration and `cell` in the
    infrastructure outputs.
  EOT
  type        = string
  default     = "poc"

  # The same rule as infra/bootstrap and modules/cell, character for character (change request
  # 1.5, ADR-0014 item 7), checked here so a bad name fails at this root's own input. 3 is the
  # frozen appId minimum the cell is published as (contracts/infra-outputs.schema.json -> cell); 22
  # keeps spa-<cell> within the load balancer's 32-character name limit (tests/root.tftest.hcl). No
  # edge hyphen (ADR-0014 item 7); a trailing one would also end spa-<cell> in modules/cell, which
  # AWS refuses in a load balancer's, target group's or repository's name (cited there).
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,20}[a-z0-9]$", var.cell))
    error_message = "cell must be 3 to 22 lowercase letters, digits or hyphens, and must not start or end with a hyphen."
  }
}

variable "vpc_cidr" {
  description = <<-EOT
    The cell's address range. ForwardedHeaders:TrustedNetworks in platform
    configuration names the two public subnets the load balancer sits in, not
    this whole range, so the gateway trusts the load balancer's X-Forwarded-For
    and nothing else's. The module validates the shape.
  EOT
  type        = string
  default     = "10.20.0.0/16"
}

variable "additional_teardown_principal_arns" {
  description = <<-EOT
    Principals allowed to delete objects under apps/ in addition to the teardown role, which this
    root looks up by its derived name, spa-platform-<cell>-teardown (change request 1.5, ADR-0014).
    Everyone else is denied, and that is what makes a release prefix write-once
    (contracts/s3-layout.md, test P-04).

    Additional, never instead: the list is appended to the role, so it cannot lock out the one
    principal that can empty the bucket. Each entry is an IAM user or role ARN, never the
    arn:aws:sts::...:assumed-role/... session ARN `aws sts get-caller-identity` prints, which
    aws:PrincipalArn never carries and the bucket policy's condition would therefore never match.
  EOT
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for arn in var.additional_teardown_principal_arns :
      can(regex("^arn:aws(-[a-z]+)*:iam::[0-9]{12}:(user|role)/[A-Za-z0-9+=,.@_/-]+$", arn))
    ])
    error_message = "additional_teardown_principal_arns takes IAM user or role ARNs. Not the account root, and not an arn:aws:sts::...:assumed-role/... session ARN."
  }

  # No cell's teardown role, read by the role's name after any path (#1788; the decision on #1247,
  # Q5). This cell's own arrives by lookup in main.tf, so listing it would only repeat the lookup;
  # another cell's would let that cell's operator delete this cell's releases.
  validation {
    condition = alltrue([
      for arn in var.additional_teardown_principal_arns :
      !can(regex(":role/(?:[^/]+/)*spa-platform-.+-teardown$", arn))
    ])
    error_message = "additional_teardown_principal_arns names no spa-platform-<cell>-teardown role: this cell's own is looked up by its derived name, and another cell's has no business deleting this cell's releases."
  }
}

variable "certificate_domain" {
  description = <<-EOT
    The domain of the wildcard certificate tools/scripts/poc/certs.sh imported, without
    the wildcard. The listener presents *.{certificate_domain}, found in ACM by that
    name and this cell's Cell tag. Run `certs.sh issue` and `certs.sh import` before
    the first apply of this root, or the lookup fails the plan.
  EOT
  type        = string
  default     = "spa-poc.test"
}

variable "health_check_path" {
  description = <<-EOT
    The load balancer's health-check path, which follows the image: / for the
    public sample image the service starts on, and /readyz once the gateway runs.
  EOT
  type        = string
  default     = "/"
}

variable "alb_idle_timeout_seconds" {
  description = <<-EOT
    The load balancer's idle timeout, in seconds, passed unchanged to the cell. It bounds every
    registry entry's timeoutSeconds: each has to be shorter than this. The cell module refuses a
    value that is not a whole number from 41 to 129: longer than the 40 s a logout may take, and
    below the gateway's 130 s keep-alive timeout (infra/modules/cell/variables.tf).
  EOT
  type        = number
  default     = 60
}

variable "gateway_writable_root" {
  description = <<-EOT
    true only while the gateway's container runs the public sample image, which writes under
    /tmp as uid 101 and so cannot start on the read-only root's root-owned /tmp volume (#1380).
    tools/scripts/poc/platform-tfvars.sh writes true beside the sample's pin, and deploy.sh and
    rollback.sh apply the gateway with false. The module refuses true beside any health check
    but the sample's / (infra/modules/cell/variables.tf).
  EOT
  type        = bool
  default     = false
}

# --- Task 1.4a -------------------------------------------------------------------------------

variable "state_bucket" {
  description = <<-EOT
    The Terraform state bucket, where the apps root's state is read from for the mock API's client
    allowlists. Leave empty for spa-platform-<cell>-tfstate-<account id>, the bootstrap's default
    name (infra/bootstrap/main.tf).
  EOT
  type        = string
  default     = ""
}

variable "gateway_image" {
  description = <<-EOT
    The gateway container's image. No default, and no default that names a tag: deploy.sh builds and
    pushes by digest and then asserts the running digest, and every other apply passes the digest
    already in state (docs/plan/05-infrastructure-and-cost.md -> What stays out of Terraform).

    The first apply of this root passes the public sample image, because the gateway image does not
    exist yet, and health_check_path follows the image.
  EOT
  type        = string
}

variable "mock_api_image" {
  description = <<-EOT
    The mock API container's image, or empty for a task with the gateway alone. Empty until task 5.3
    has built it, which is after the first apply of this root. Set, this root writes the mock API's
    container definition and passes it to the module as its one extra container (main.tf).

    Like gateway_image, no default that names a tag.
  EOT
  type        = string
  default     = ""

  # gateway_image's rule in the module, when there is an image at all (#470): the contract's
  # gatewayImage pattern for the repository half, read rather than copied, and the full 64 hex
  # characters of a SHA-256 digest.
  validation {
    condition = var.mock_api_image == "" || (
      can(regex(jsondecode(file("${path.module}/../../../../contracts/infra-outputs.schema.json")).properties.gatewayImage.pattern, var.mock_api_image))
      && can(regex("@sha256:[0-9a-f]{64}$", var.mock_api_image))
    )
    error_message = "mock_api_image is empty, or a digest reference, <repository>@sha256:<64 lowercase hex>. A tag, an empty digest or a short one is refused."
  }

  # Assumption A4 is one issuer per environment, and the mock API validates against one issuer
  # (fixtures/MockApi/Program.cs). Without this the root would silently hand it the alphabetically
  # first of several, and its listeners would refuse every token from the others. A validation and
  # not a resource's precondition: this root declares no resource of its own.
  validation {
    condition     = var.mock_api_image == "" || length(var.issuers) == 1
    error_message = "The mock API validates against one issuer (fixtures/MockApi/Program.cs, assumption A4), and issuers names ${length(var.issuers)}. Supply one issuer, or leave mock_api_image empty."
  }

  # fixtures/MockApi/Program.cs throws on a missing client id, so the alternative to failing the
  # plan here is a container that crash-loops after the apply reported success. The ids are the
  # apps root's (main.tf), so an apps root state with no clients output refuses the image.
  validation {
    condition     = var.mock_api_image == "" || (local.mock_api_clients.app1 != "" && local.mock_api_clients.app2 != "")
    error_message = "A mock API image needs the client ids of apps 1 and 2 from the apps root's state: fixtures/MockApi/Program.cs refuses to start without either. Apply the apps root first, or leave mock_api_image empty."
  }
}

variable "issuers" {
  description = <<-EOT
    The issuers a registry entry may name, keyed by the name an entry uses in oauth.issuer. Each
    value comes from the identity root's outputs: `authority` is its `issuer`, and `browser_origin`
    is https:// plus its `cognito_domain` (contracts/infra-outputs.schema.json). Assumption A4 is one
    issuer per environment.

    No default: the values carry the account's own pool id, so there is nothing sensible to guess.
  EOT
  type = map(object({
    authority      = string
    profile        = string
    browser_origin = string
  }))
}

variable "allowed_host_suffixes" {
  description = <<-EOT
    The suffixes a registry host may end with. The default is the one
    contracts/platform-config.example.json shows: a host is reached through the tunnel, so it
    carries the local port (docs/plan/05-infrastructure-and-cost.md -> Workstation access).
  EOT
  type        = list(string)
  default     = [".spa-poc.test:8443"]
}

variable "allowed_upstreams" {
  description = <<-EOT
    The upstream origins a registry entry may name. The default is the pair the mock API listens on
    inside the task, which is also what fixtures/apps/*.json name as their upstreams
    (contracts/platform-config.example.json).
  EOT
  type        = list(string)
  default     = ["http://127.0.0.1:5080", "http://127.0.0.1:5081"]
}

variable "fragments_per_shell" {
  description = <<-EOT
    The most fragments one registry entry may list, passed unchanged to the cell, or null to leave
    the key out and take the gateway's placeholder (contracts/platform-config.schema.json ->
    Policy.FragmentsPerShell). The cell module refuses a value that is not a whole number of at
    least 1. Sitting E sets 6 for O1's run only and sets it back after (#1011, #1648); merge_budget
    is not passed, since no row of E sets it on the cell.
  EOT
  type        = number
  default     = null
}

# --- Continuity (#347 Q7): the inputs #338 and #347 gave the cell, passed through ----------------
#
# Each defaults to Phase 1's value, so a terraform.tfvars that names none of them plans the one-task
# cell G3 ran. The G6 sitting (#348) sets them in its untracked terraform.tfvars; the values are in
# terraform.tfvars.example. The module holds each value's rule, refuses dynamodb with no prefix and
# refuses multi_task without dynamodb.

variable "multi_task" {
  description = <<-EOT
    The two-task cell of #332 D6 (true) or Phase 1's one public task (false): two tasks in two
    private subnets behind one NAT gateway and the S3 and DynamoDB gateway endpoints. The module's
    rule: true needs session_store = "dynamodb". Turning it off in place is not supported: tear the
    cell down, then apply with false (the module's README says why).
  EOT
  type        = bool
  default     = false
}

variable "session_store" {
  description = <<-EOT
    Where sessions live: memory in Phase 1, dynamodb from G6 (ADR-0004, ADR-0012; #332 D6). The
    module's rule: dynamodb needs data_protection_parameter_prefix.
  EOT
  type        = string
  default     = "memory"
}

variable "data_protection_parameter_prefix" {
  description = <<-EOT
    The Parameter Store prefix of the cell's shared data-protection key ring, or empty for none, which
    is Phase 1. Set, it is exactly /spa-platform/{cell}/data-protection/ (P2-2 decision 8); the module
    refuses any other value.
  EOT
  type        = string
  default     = ""
}

variable "data_protection_kms_key_id" {
  description = <<-EOT
    The KMS key the ring's parameters are encrypted under, or empty for the account's aws/ssm key,
    which is G6's value (#332 D6: no customer-managed key).
  EOT
  type        = string
  default     = ""
}

# --- #1167: the bastion, the tunnel's hop, passed through ---------------------------------------
#
# Off by default, which is Phase 1's plan: no bastion, and so no hop for tools/scripts/tunnel.sh.
# The module holds bastion_image to gateway_image's rule and refuses bastion = true without it.

variable "bastion" {
  description = <<-EOT
    The tunnel's hop (#1167): true declares the cell's bastion service, one task with ECS Exec on
    that tools/scripts/tunnel.sh forwards through. False, the default, declares none, and the tunnel
    refuses. The module's rule: true needs bastion_image.
  EOT
  type        = bool
  default     = false
}

variable "bastion_image" {
  description = <<-EOT
    The bastion's image by digest: the sample image,
    public.ecr.aws/nginx/nginx-unprivileged@sha256:<digest>. Empty, the default, while bastion is
    false. The module's rule: a digest reference, never a tag.
  EOT
  type        = string
  default     = ""
}
