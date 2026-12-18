# Write-once static release sealing and provenance envelopes

- **Ticket**: #1858, "What S3 policy primitives and SLSA or in-toto provenance envelopes fit write-once static release sealing without widening the gateway task role?", a child of wayfinder map #1857 (Wayfinder: release safety and continuity).
- **Date**: 2026-12-17
- **Branch**: `research/release-sealing-and-provenance`, based on `origin/main` at `ff37cff6`.
- **Method**: Primary-source investigation of AWS S3 IAM/bucket-policy condition documentation, `AWSSDK.S3` `4.0.101.6` usage in the repository, SLSA Provenance v1.0 (`https://slsa.dev/provenance/v1`), in-toto Statement v1 (`https://in-toto.io/Statement/v1`), DSSE, and W3C Subresource Integrity, paired with inspection of `contracts/s3-layout.md`, `infra/modules/cell/storage.tf`, `infra/modules/cell/iam.tf`, `infra/modules/cell/ecs.tf`, `infra/modules/cell/tests/module.tftest.hcl`, `src/Platform.Hosting/Assets.cs`, `src/Platform.Registry/RegistrySource.cs`, `src/Platform.Registry/S3ObjectStore.cs`, `src/Platform.Registry/LiveRegistry.cs`, `src/Platform.Abstractions/AppDefinition.cs`, `src/Platform.Abstractions/IRegistry.cs`, `src/Platform.Abstractions/IObjectStore.cs`, and `tools/spactl/Commands.cs`. Local `tools/check.sh` was executed in the research worktree; no live AWS calls were made and no PingFederate tests or results were run or consulted.

## Answer in brief

1. **S3 bucket policies cannot block new sibling keys under an already-sealed release prefix.** Condition keys on `s3:PutObject` (`s3:if-none-match`, `s3:RequestObjectTag/<key>`) evaluate only the incoming request and the target key itself; `s3:ExistingObjectTag` does not gate `PutObject` overwrites, `s3:prefix` applies only to `ListBucket`/`ListBucketVersions`, and S3 Object Lock protects existing object versions rather than preventing new keys under a prefix. Blocking post-seal writes in S3 alone would require per-release bucket-policy edits (hitting the 20 KiB policy limit and widening publisher permissions) or an external lock service. Post-seal key exclusion must therefore be enforced by a write-once release manifest written with `If-None-Match: *` under `apps/` (protected by the existing `DenyReleaseWriteWithoutIfNoneMatch` and `DenyReleaseDeleteExceptTeardown` bucket-policy statements) and enforced by `spactl` at activation and by the gateway at serving time.
2. **Loading per-release manifests on registry snapshot swap costs zero per-request S3 calls and ~50–80 KB per release in memory.** Per-request `GetObject` on a manifest would double S3 `GetObject` traffic and add `ObjectHeaderDeadline` latency to every asset request. Loading each active (and any retained) release manifest during `RegistrySource.RefreshOnceAsync` incurs 0 S3 calls on `304 NotModified` polls, at most 1 `s3:GetObject` per newly referenced immutable `(ns, release)` on swap, and 0 `s3:GetObject` calls in `Assets.cs` for unknown or post-seal keys (rejecting them in memory before hitting S3's `403 AccessDenied` path). Because manifests live under `apps/`, the gateway task role's existing `ReadRegistryAndReleases` grant (`s3:GetObject` on `registry/*` and `apps/*`, no `s3:ListBucket`) already covers them with zero IAM widening (`P-03`).
3. **in-toto Statement v1 + SLSA Provenance v1.0 (`https://slsa.dev/provenance/v1`) fits better than a bespoke JSON manifest and requires zero external signing infrastructure or new `spactl` dependencies.** Its `ResourceDescriptor` (`subject[]`) natively records `name`, `digest.sha256`, `mediaType`, and `annotations` (such as byte `size` or W3C SRI `sha256-<base64>`), while `predicate.buildDefinition` and `predicate.runDetails` capture repository/commit, workflow/run, timestamps, and builder/publisher identity. It serializes with `System.Text.Json` and `System.Security.Cryptography.SHA256` already in `spactl`, and can be stored as an unsigned Statement v1 JSON or wrapped in an optional DSSE envelope (`application/vnd.in-toto+json`) without requiring Sigstore/KMS at publish time.

---

## 1. S3 bucket-policy and `s3:GetObject`-only task role boundaries (`P-03`, `P-04`)

### What the cell currently enforces

In `infra/modules/cell/storage.tf`, the platform bucket (`aws_s3_bucket.platform`, lines 37–72) has versioning enabled (`aws_s3_bucket_versioning.platform`, lines 76–82) and enforces four `Deny` statements in `data.aws_iam_policy_document.platform_bucket` (lines 115–233):

- `DenyReleaseWriteWithoutIfNoneMatch` (`storage.tf:184-206`): Denies `s3:PutObject` on `arn:aws:s3:::<bucket>/apps/*` when `Null` on `s3:if-none-match` is `true` and `Bool` on `s3:ObjectCreationOperation` is `true`.
- `DenyReleaseDeleteExceptTeardown` (`storage.tf:211-232`): Denies `s3:DeleteObject` and `s3:DeleteObjectVersion` on `apps/*` when `aws:PrincipalArn` is `ArnNotLike` `var.teardown_principal_arns`.

In `infra/modules/cell/iam.tf`, the gateway task role (`aws_iam_role.task`, lines 177–183) holds `ReadRegistryAndReleases` (`iam.tf:194-199`), which grants `s3:GetObject` only on `registry/*` and `apps/*`—with no `s3:ListBucket` and no write or delete actions (`P-03`, verified by `infra/modules/cell/tests/module.tftest.hcl:1287-1311`). `S3ObjectStore.PutAsync` (`src/Platform.Registry/S3ObjectStore.cs:73-107`) uses single-part `PutObjectRequest` with `IfNoneMatch = "*"` when `ifMatch` is `null` (`AWSSDK.S3` `4.0.101.6` per `Directory.Packages.props:31`).

### Why an S3 bucket policy alone cannot seal a release prefix

1. **`s3:if-none-match` is strictly per-object-key.** AWS S3 conditional writes (`s3:if-none-match: *`) evaluate only whether an object with the *exact target key* already exists (or has a non-delete-marker current version). S3 provides no condition key that checks whether a *different* key (such as `index.html`, `{entry}`, or a seal manifest) already exists under the same prefix.
2. **Other S3 policy condition keys do not bridge prefixes on `PutObject`.**
   - `s3:prefix` applies only to bucket-listing actions (`s3:ListBucket`, `s3:ListBucketVersions`), not `s3:PutObject`.
   - `s3:ExistingObjectTag/<tag-key>` evaluates tags on an existing target object for read/tag operations and is not supported to gate `PutObject` overwrites based on pre-existing tags; `s3:RequestObjectTag/<tag-key>` inspects only headers on the incoming `PutObject` request.
3. **S3 Object Lock (WORM) protects existing versions, not unused keys.** Object Lock (`GOVERNANCE` or `COMPLIANCE` mode via `x-amz-object-lock-mode` and `x-amz-object-lock-retain-until-date`) prevents overwriting or deleting *existing* locked object versions, which `DenyReleaseDeleteExceptTeardown` + `If-None-Match: *` already enforces for `apps/` without blocking cell teardown (`teardown.sh`). Object Lock cannot prevent a publisher with `s3:PutObject` on `apps/{appId}/releases/**` from uploading a *new*, previously unused key under `apps/{appId}/releases/{release}/`.
4. **Per-release bucket policy edits are unworkable.** Adding a `Deny` statement per sealed release prefix would require mutating the bucket policy on every publish, granting `s3:PutBucketPolicy` to publishers (widening privilege), creating race windows, and exhausting S3's 20 KiB bucket policy size limit.

### Result: Write-once manifest enforced by `spactl` and the gateway

Post-seal key exclusion must be enforced by a **write-once release manifest** stored under the release prefix (e.g., `apps/{appId}/releases/{release}/manifest.json` or `apps/{appId}/fragments/{fragmentId}/releases/{release}/manifest.json`) and written with `If-None-Match: *`:

- Because `DenyReleaseWriteWithoutIfNoneMatch` and `DenyReleaseDeleteExceptTeardown` cover all of `apps/*`, once the manifest key is written, S3 guarantees that the manifest itself cannot be overwritten or deleted (outside teardown).
- If a publisher writes the manifest **last** (after all release files and `index.html` / `{entry}`), any later `PutObject` of a rogue sibling key under that release prefix may still land in S3, **but** it cannot appear in the immutable manifest.
- `spactl` verifies the manifest at activation (`CheckAndWriteAsync`, `tools/spactl/Commands.cs:728-777`), and the gateway refuses to serve any key not listed in the manifest.

---

## 2. Gateway serving cost and caching of a release manifest (`Assets.cs` and `RegistrySource.cs`)

### Current request and poll profile

- **`Assets.InvokeAsync` (`src/Platform.Hosting/Assets.cs:204-250`)**: Every asset `GET`/`HEAD` issues 1 `s3:GetObject` (`store.GetAsync(key, ifNoneMatch, headerRead.Token)`) bounded by `ObjectHeaderDeadline` (10 s, `Assets.cs:41`) and `AssetChunkReadDeadline` (5 s per 80 KiB chunk, `Assets.cs:47-50`). Because the task role has no `s3:ListBucket`, any request for a missing key still sends 1 `s3:GetObject` to S3, receives `403 AccessDenied`, throws `ObjectReadRefusedException` (`S3ObjectStore.cs:56-66`), and maps to `404 not_found` (asset) or `500 shell_unavailable` (`index.html`).
- **`RegistrySource.RefreshOnceAsync` (`src/Platform.Registry/RegistrySource.cs:121-234`)**: Polls `registry/registry.json` with conditional `GetAsync(key, settledETag ?? cold?.ETag, ...)` bounded by `ObjectHeaderDeadline` (10 s) and `RegistryBodyDeadline` (10 s). When unchanged (`304 NotModified`), it performs 0 body reads and 0 secret preloads, then swaps `LiveRegistry.Current` (`LiveRegistry.cs:66-86`) atomically via `Interlocked.Exchange`.

### Comparison: Per-request `GetObject` vs snapshot-swap loading

| Dimension | Per-request `GetObject` of manifest | Loaded on `RegistrySnapshot` swap |
| --- | --- | --- |
| **S3 `GetObject` calls per asset request** | **2** (1 manifest + 1 asset; or 1 conditional `GetObject` + 1 asset) | **0 extra** (1 `GetObject` for allowed keys; **0** for keys absent from manifest) |
| **S3 calls on `304 NotModified` poll** | 0 | **0** |
| **S3 calls on registry swap** | 0 | **At most 1 `GetObject` per newly referenced `(ns, release)`** (0 if already cached from prior snapshot) |
| **Missing / post-seal key handling** | Requires S3 `GetObject` on manifest first, then rejects | **Rejected in memory** (`404 not_found`) without hitting S3 or triggering `403 AccessDenied` |
| **Request latency impact** | Adds an extra S3 round-trip (`ObjectHeaderDeadline`) per request | **Zero** S3 round-trip overhead on serving path |
| **Task role impact (`P-03`)** | None (`apps/*` already `s3:GetObject`) | **None** (`apps/*` already `s3:GetObject`, no `s3:ListBucket` needed) |

### Memory footprint for live and retained releases

- Each `AppDefinition` (`src/Platform.Abstractions/AppDefinition.cs:15-33`) has one live `Release` and zero or more `FragmentDefinition`s (`AppDefinition.cs:56-62`), each with its own `Release`.
- If `RegistrySource` caches a `ReleaseManifest` keyed by immutable `(namespace, release)` (or retains previous-release manifests across a swap for continuity/drain), each entry is a `FrozenDictionary<string, ManifestEntry>` (or `FrozenSet<string>` of normalized relative paths plus `sha256`, `long length`, `string contentType`).
- For a typical SPA release of 200 files:
  - Relative path (~50 chars ≈ 124 B UTF-16 object), 32-byte SHA-256 (or 64-char hex string ≈ 152 B), `long` length (8 B), interned content-type reference (8 B), plus `FrozenDictionary` bucket/entry overhead ≈ **~50–80 KB per release**.
  - Even with 50 apps × 2 releases (live + 1 retained) = 100 manifests, total heap footprint is **~5–8 MB**, negligible relative to the gateway task's `1024` MiB memory allocation (`infra/modules/cell/ecs.tf:292`).
- Because sealed manifests are immutable, unchanged `(namespace, release)` pairs across `RegistrySnapshot` swaps reuse the exact same in-memory manifest instance, and dropped releases are reclaimed by GC on swap.

---

## 3. Provenance envelope standards for static web bundles

### Standards evaluated

- **in-toto Statement v1 (`https://in-toto.io/Statement/v1`)**: Defines `_type`, `subject` (array of `ResourceDescriptor`), `predicateType`, and `predicate`. Each `ResourceDescriptor` natively supports `name`, `uri`, `digest` (map of algorithm to lowercase hex digest, e.g. `sha256`), `mediaType`, and `annotations`.
- **SLSA Provenance v1.0 (`https://slsa.dev/provenance/v1`)**: Standard `predicateType` inside an in-toto Statement v1. Splits provenance into:
  - `buildDefinition`: `buildType` (URI), `externalParameters` (untrusted trigger inputs such as repo/ref), `internalParameters` (platform-controlled inputs), and `resolvedDependencies` (exact source checkout `uri` + `digest.gitCommit`).
  - `runDetails`: `builder.id` (URI identifying the build/publish environment), `metadata` (`invocationId`, `startedOn`, `finishedOn`), and optional `byproducts`.
- **DSSE (Dead Simple Signing Envelope)**: Wraps a Base64-encoded statement with `payloadType: "application/vnd.in-toto+json"`, `payload`, and `signatures[]` (`keyid`, `sig`), signing the PAE (`"DSSEv1 " + LEN(type) + " " + type + " " + LEN(body) + " " + body`) to prevent type confusion.
- **W3C Subresource Integrity (SRI)**: Uses `<algorithm>-<base64>` (RFC 4648 §4 standard Base64, e.g. `sha256-...`) for `<script integrity="...">` / `<link integrity="...">`.

### Comparison: SLSA v1.0 + in-toto Statement v1 vs minimal platform JSON manifest

| Criterion | in-toto Statement v1 + SLSA v1.0 (+ optional DSSE) | Minimal custom JSON manifest |
| --- | --- | --- |
| **File map (`path`, `SHA-256`, `length`, `contentType`)** | `subject[]` `ResourceDescriptor`: `name`, `digest.sha256` (hex), `mediaType`, `annotations.size` (and optional `annotations.sri` in `sha256-<base64>`) | Direct custom object/array |
| **Source repo / commit** | `predicate.buildDefinition.externalParameters` + `resolvedDependencies[].digest.gitCommit` | Custom fields |
| **Builder workflow / run & timestamp** | `predicate.runDetails.builder.id` + `metadata.invocationId`, `startedOn`, `finishedOn` | Custom fields |
| **Publisher identity** | `predicate.runDetails.builder.id` / `internalParameters` (e.g. IAM/OIDC principal or CI actor) | Custom field |
| **`spactl` runtime dependencies** | **Zero new packages**: `System.Text.Json` + `System.Security.Cryptography.SHA256` (already in `Commands.cs:296`) | Zero new packages |
| **External signing infrastructure** | **Not required** when stored as unsigned Statement v1 JSON (protected by S3 write-once bucket policy); **forward-compatible** with DSSE (`application/vnd.in-toto+json`) if CI signing is added later | None (no standard signature envelope) |
| **Ecosystem interoperability** | Directly consumable by standard SLSA/in-toto verifiers and enterprise supply-chain policies | Requires custom parser/adapter everywhere |

### Recommendation

Use **in-toto Statement v1 with SLSA Provenance v1.0 (`https://slsa.dev/provenance/v1`)** as the canonical release manifest format, with optional DSSE wrapping:

- `spactl` can generate and validate it using only `System.Text.Json` and `SHA256`—no external signing service or extra NuGet packages.
- Storing `subject[]` with `name` (release-relative path), `digest.sha256` (64 lowercase hex chars, matching `Commands.cs:296`), `mediaType` (from `FileExtensionContentTypeProvider`), and `annotations.size` (byte length) satisfies both supply-chain provenance and gateway key-allowlist enforcement in one write-once object.
- If W3C SRI is later needed for `index.html` injection, `sha256-<base64>` derives deterministically from the same SHA-256 digest without re-hashing.

---

## Executed and read

- **Executed (2026-12-17)**:
  - `git fetch origin --tags` and `git worktree add -b research/release-sealing-and-provenance ../spa-research-release-sealing-and-provenance origin/main` (at `ff37cff6`).
  - `tools/check.sh` inside `../spa-research-release-sealing-and-provenance`.
- **Not executed**:
  - No live AWS calls (`aws`, `terraform apply`, or S3 API calls) were made.
  - No PingFederate product tests or results were run or consulted.
- **Read — Repository files (2026-12-17)**:
  - `contracts/s3-layout.md`
  - `infra/modules/cell/storage.tf`, `infra/modules/cell/iam.tf`, `infra/modules/cell/ecs.tf`, `infra/modules/cell/tests/module.tftest.hcl`
  - `src/Platform.Hosting/Assets.cs`
  - `src/Platform.Registry/RegistrySource.cs`, `src/Platform.Registry/S3ObjectStore.cs`, `src/Platform.Registry/LiveRegistry.cs`
  - `src/Platform.Abstractions/AppDefinition.cs`, `src/Platform.Abstractions/IRegistry.cs`, `src/Platform.Abstractions/IObjectStore.cs`
  - `tools/spactl/Commands.cs`, `tools/spactl/spactl.csproj`, `Directory.Packages.props`
- **Read — Primary external sources (2026-12-17)**:
  - AWS S3 User Guide — *Enforce conditional writes on Amazon S3 buckets* (`s3:if-none-match`, `s3:ObjectCreationOperation`): https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html
  - AWS S3 User Guide — *Condition keys for Amazon S3* (`s3:prefix`, `s3:ExistingObjectTag`, `s3:RequestObjectTag`): https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazons3.html
  - AWS S3 User Guide — *Locking objects with Object Lock* (`GOVERNANCE`, `COMPLIANCE`): https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html
  - SLSA Provenance v1.0 specification: https://slsa.dev/provenance/v1
  - in-toto Attestation Statement v1 & `ResourceDescriptor` specification: https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md
  - in-toto Envelope / DSSE specification: https://github.com/in-toto/attestation/blob/main/spec/v1/envelope.md and https://github.com/dsse-lf/dsse
  - W3C Subresource Integrity specification: https://www.w3.org/TR/sri/
