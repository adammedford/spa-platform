# Runtime contract

- **Freezes at:** On landing, after G6's tag. A change to it is a change request, as for every file
  in `contracts/README.md`'s list.
- **Read by:** whoever runs the gateway image: the team that writes its role, its network and what
  sits in front of it; and `spactl`, which waits on `/readyz`.
- **Source:** ADR-0003, ADR-0004, ADR-0010, ADR-0024, ADR-0025, ADR-0039

What the gateway image needs from where it runs. It states what the image needs, not how a cell
supplies it, and it is exhaustive: a setting the image reads, an AWS action it calls, an address
it opens a connection to or a path it writes that is not here is a fault in this file, and adding
one is a change request.

What the gateway does with a missing or malformed setting is not stated here. Start-up validation
of the configuration is change request #544 (GAP-10), which adds that rule.

## Configuration form

The platform's own settings are `platform-config.schema.json`. The schema describes them in their
JSON form; the image reads them as environment variables, where a colon becomes a double underscore
(`Policy:AllowedUpstreams:0` is `Policy__AllowedUpstreams__0`) and every value is a string the
configuration binder converts. Each optional setting's description says what its absence means.

The environment also carries these, which are not the platform's:

| Variable | Required | What the image does with it |
| --- | --- | --- |
| `ASPNETCORE_HTTP_PORTS` | No: the image sets `8080` | The port the gateway listens on, in plain HTTP |
| `AWS_REGION` | Yes, unless something else in the AWS SDK's default chain gives the Region | The Region of every AWS call. The SDK finds the Region and the credentials through its default chains; in an ECS task the credentials are the task's role |
| `Logging` | No | The framework's log levels, as `Logging__LogLevel__{category}`. The image sets its own defaults. The categories `contracts/telemetry.md` suppresses stay suppressed whatever this says |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | No | Switches on the OTLP exporter for traces and metrics (`contracts/telemetry.md`). Unset, the log stream is the only export |
| `ECS_CONTAINER_METADATA_URI_V4` | No: ECS sets it in every container, and nobody sets it by hand | Read once at start. The gateway asks `{value}/task` for its task, waits at most 2 seconds, and reports the ECS task's id as `/readyz`'s `instance`. Unset, or with no usable answer, the instance takes an id of its own |

The framework reads other `ASPNETCORE_*` and `DOTNET_*` variables of its own. The image needs none
of them, and sets `DOTNET_EnableDiagnostics=0` itself.

## Identity

The image calls AWS with the credentials the SDK's default chain finds. The role behind them needs
the actions below, on the resources named, grouped by the setting that turns each group on, and
nothing else: no listing, no delete, and no write to the bucket.

### Always

| Action | Resource | What for |
| --- | --- | --- |
| `s3:GetObject` | The object `Registry:Key` names, and every key under `apps/`, in the bucket `Registry:Bucket` names | The registry's conditional read, and every release's files |
| `ssm:GetParameter` | Each parameter a registry entry's `oauth.clientSecretRef` names | The client secret, read at the version the reference names, decrypted, when a snapshot is built (ADR-0003) |

Without `s3:ListBucket`, S3 answers the read of a missing key with 403 rather than 404. The gateway
reads that 403 as a refused read and answers the request as it answers a missing asset
(`contracts/http-contract.md`), so it needs no listing. A client secret stored as a `SecureString`
under a customer managed KMS key also needs `kms:Decrypt` on that key; under the account's `aws/ssm`
key it needs nothing more. The parameter's value is the client secret alone, the string the identity
provider issued with no wrapper, and the gateway reads it at the version the reference names.

### `Session:Store` is `dynamodb`

| Action | Resource | What for |
| --- | --- | --- |
| `dynamodb:GetItem` | The table `Session:TableName` names | A session's consistent read |
| `dynamodb:PutItem` | The same table | Creating and replacing a session, and acquiring a refresh lease, each conditional |
| `dynamodb:DeleteItem` | The same table | Removing a session, and releasing a lease |
| `dynamodb:Query` | The table's index `appId` | Finding an app's sessions, to end them |
| `dynamodb:BatchWriteItem` | The same table | Deleting an app's sessions in batches |

The table has a string partition key `pk` and no sort key, a global secondary index named `appId`
on a string attribute `appId` with keys only, and time to live on `expiresAt`. The gateway reads an
item past its `expiresAt` as absent whether or not time to live has removed it. It needs no `Scan`,
no `UpdateItem` and nothing of the table's administration. This store needs the key ring below, with
`DataProtection:ParameterPrefix` set.

### `DataProtection:ParameterPrefix` is set

| Action | Resource | What for |
| --- | --- | --- |
| `ssm:GetParametersByPath` | The prefix's own path and every parameter under it | Reading the key ring |
| `ssm:PutParameter` | Every parameter under the prefix | Writing a new key, a `SecureString` in the standard tier |
| `ssm:AddTagsToResource` | Every parameter under the prefix | Tagging each key as it is created |

The gateway makes no separate tagging call: a `PutParameter` that carries tags is authorised as
`ssm:AddTagsToResource` as well. It sets exactly three tags, `Platform` = `spa-platform`, `Cell` =
the value of `Platform:Cell`, and `ManagedBy` = `gateway` (`contracts/resource-tags.md`), so a role
may allow the tagging with those three and no others. Nothing in the gateway deletes a key, so the
role needs no `ssm:DeleteParameter`. With `DataProtection:KmsKeyId` naming a customer managed key,
the role also needs `kms:Encrypt` and `kms:Decrypt` on that key; with it absent the ring uses the
account's `aws/ssm` key and needs nothing more.

## Storage

The bucket `Registry:Bucket` names holds the registry and every release, laid out and governed as
`contracts/s3-layout.md` states. `Assets:Bucket` names the same bucket. The gateway reads it with
the one action above and writes nothing to it.

## Local disk

The image runs on a read-only root filesystem. The one path it needs to write is `/tmp`, which has
to be writable by the user the image runs as: the base image's non-root `$APP_UID`, not root. What
the gateway writes there need not outlive the instance and is not shared with another, so storage
that goes with the instance is enough. It needs no other writable path and no volume that persists.

## In front of it

- **TLS ends before the gateway.** The gateway serves plain HTTP on `ASPNETCORE_HTTP_PORTS` and holds
  no certificate. Whatever sits in front of it ends TLS and sends `X-Forwarded-Proto: https`. Every
  browser request has to read as https: the gateway's cookies are `__Host-` cookies sent `Secure`
  (`contracts/http-contract.md`), and its antiforgery check fails on a request that is not https.
- **`Host` arrives as the browser sent it, port included.** The gateway finds the app by exact match
  of the request's authority against a registry entry's `host`, and never reads `X-Forwarded-Host`.
  A proxy that rewrites `Host`, or drops a port the host carries, sends every request to an unknown
  host, which is answered 404.
- **Every host reaches the gateway.** Routing by host is the gateway's (ADR-0010), so what sits in
  front of it needs no rule per app.
- **Its idle timeout is longer than any entry's `timeoutSeconds`.** The front end can otherwise answer before the gateway or interrupt a response. Its idle timeout must also be shorter than the gateway’s 130 s keep-alive timeout to reduce the risk of reusing a connection as the gateway closes it.
- **Forwarded headers are read only from the trusted networks.** `X-Forwarded-For` and
  `X-Forwarded-Proto` are read only when the connection comes from an address inside
  `ForwardedHeaders:TrustedNetworks`, and only their last hop, the address the sender itself saw.
  Loopback is not trusted unless it is listed. So `ForwardedHeaders:TrustedNetworks` names the
  addresses the load balancer sends from and no wider range: anything that can connect from inside
  it can set the scheme and the client address the gateway sees.
- **The health check reads `/readyz`.** It answers on any host and needs no registry entry. An
  instance is ready for traffic once it answers 200.

## Reach

The gateway opens connections to these, and to nothing else:

- S3, in the Region, for the bucket.
- Parameter Store, in the Region.
- DynamoDB, in the Region, when `Session:Store` is `dynamodb`.
- Each issuer under `Issuers`: the discovery document under its `Authority`, and the endpoints that
  document names which the gateway calls from the server. What an issuer must offer is stated in
  `contracts/identity-provider-contract.md` → "The issuer".
- Each upstream origin a registry entry names under `apis[].upstream`, which `Policy:AllowedUpstreams`
  bounds.
- The OTLP endpoint, when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
- The ECS task metadata endpoint, when `ECS_CONTAINER_METADATA_URI_V4` is set.
- Wherever the AWS SDK's default chain fetches its credentials from: in an ECS task, the task's
  credential endpoint, which ECS supplies.

## The health paths

| Path | Answer |
| --- | --- |
| `/healthz` | `200`, with no body, while the process runs |
| `/readyz` | `200` with the `application/json` body `{"revision": N, "instance": "<id>", "version": "<build version>"}` once a registry snapshot is live; `503` with no body before that |

Both answer on any host, before the request's host is resolved, so neither needs a registry entry.
The paths match exactly, case included: `/HEALTHZ` is not a health path. `revision` is the live
registry document's `revision`. `instance` names the instance that answered: the ECS task's id where
`ECS_CONTAINER_METADATA_URI_V4` gives one, and otherwise an id the instance generated, unique to it.
`version` is the build version of the instance that answered, the string its build stamped into it
(`contracts/telemetry.md` → "The build version"); a build given no release version and no commit
reports `unset`. A reader takes the members it names and ignores the rest.

## Left out

How a cell meets this contract is the cell's own, and none of it is a need of the image: the
network the gateway runs in, the container platform and the task's size, the role that pulls the
image and writes its logs, a shell into a running task and the Session Manager grants it takes,
certificates, and how a cell is torn down. This repository's cell module is one way to meet the
contract, and its README says how.
