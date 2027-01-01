# Dependencies

What a workstation, the AWS account and the build need, in the order the tasks need them.
Checked on 11 October 2026. `tools/preflight.sh` reports which of these a machine is missing.

## How a version moves

[ADR-0050](adr/0050-watch-every-dependency-daily-and-move-it-to-a-deadline-set-by-what-a-stale-one-can-harm.md) is the policy, and this file is the register it is applied to. Decision 2 holds the dependency
tiers and the deadline each sets, decision 3 the three dated exceptions (an acceptance, an extension
and a version hold), and decision 5 what a move of an evidence-tied package must pass. `GLOSSARY.md`
defines the terms. A move changes its row here in the same pull request.

### Version holds

Each was recorded on 30 December 2026 and is reviewed by the date given, at most 180 days later.

| Version hold | Decision | Review by | Note |
| --- | --- | --- | --- |
| JsonSchema.Net 8.0.5 | D-1, below | 2027-06-28 | 9.x ships under a maintenance-fee licence. 8.x has had no release since 9.0.0 on 2026-02-01; 8.0.5, of 2025-12-28, is its last |
| .NET 10 | #2079 Q5 | 2027-06-28 | Revisited when .NET 12 ships. That is after this date, so this review renews the version hold or ends it |
| The Terraform floor | #2079 Q25; "The Terraform floor", below | 2027-06-28 | The oldest version supported, not the one an apply runs |

### No NuGet lock files

Versions are exact in `Directory.Packages.props`, `nuget.config` names one package source, and
`tools/restore_floor_tests.py` checks that no restore graph resolves a package below its central
version pin, so there is none (#2079 Q24). Adding a second package source reopens this.

## Needed on day one

Day one is tasks I-1, I-2, 1.0, 1.6a and 5.4, plus the first G0 run in `spikes/g0`.

| Dependency | Offered today | Install on macOS | First needed by | Note |
| --- | --- | --- | --- | --- |
| Git | 2.38+ (`merge-tree --write-tree` for `tools/prune_branches.py`; `--remerge-diff`, 2.36, for A-05 merge audits) | `xcode-select --install` | Everything |  |
| Python 3.9 or later | 3.9.6, with macOS's developer tools | `xcode-select --install` | The checks in `.githooks/pre-push` and CI, their test companions, `tools/land.sh` and `tools/roadmap.py`, and the deployment scripts' JSON, in `tools/scripts/cell_documents.py` | Kept 3.9-compatible with `from __future__ import annotations`; no CI job runs 3.9 (D-3) |
| GitHub CLI, signed in | 2.102.0 | `brew install gh`, then `gh auth login` | Every landing, and the tracker, which is GitHub Issues | `tools/land.sh` refuses to start without gh on PATH, and `tools/preflight.sh` counts gh as missing until it is signed in (#96) |
| .NET SDK 10.0 | SDK 10.0.401, runtime 10.0.12 (8 September 2026) | `brew install --cask dotnet-sdk@10` | I-1, I-2, 5.4, G0 | `global.json` accepts any 10.0 SDK. Runtime 10.0.12 carries five advisories fixed in 10.0.13; see "The .NET runtimes" |
| Access to nuget.org | n/a | n/a | Every build | See "Where agents can run" |
| Terraform 1.11 or later | 1.17.3 | `brew install hashicorp/tap/terraform` | 1.0 | The state backend uses the S3 lock file, which the plan requires 1.11 for. This is the `terraform` an apply runs |
| The Terraform floor, 1.11.0 | n/a | `tools/preflight.sh` prints the line, through `hc-install` (`brew install hashicorp/tap/hc-install`) | The local check, on a Terraform change | Below, under "The Terraform floor" |
| AWS CLI v2 | 2.37.12 | `brew install awscli` | 1.0, 1.6a |  |
| AWS account and credentials | n/a | `aws configure sso` or `aws configure` | 1.0 | Rights to create the plan's resources. The plan prices us-east-1. |
| openssl | macOS ships one | n/a | 1.6a | `certs.sh` makes the local certificate authority with it |
| Admin rights on the workstation | n/a | n/a | 1.6a, G0 | To trust the local authority in the keychain and to edit `/etc/hosts` |

## Needed later

| Dependency | Offered today | Install on macOS | First needed by | Note |
| --- | --- | --- | --- | --- |
| Session Manager plugin | 1.2.835.0 | `brew install --cask session-manager-plugin` | 1.6b | The tunnel to the internal ALB |
| Container engine with ARM64 builds | Docker Desktop 4.94.0 | `brew install --cask docker-desktop` | 1.7 | Decision D-2. `deploy.sh` builds the gateway and mock API images |
| Chromium, Firefox and WebKit for Playwright | Come with Microsoft.Playwright 1.63.0 | Installed by the test suite: Chromium by every browser suite, Firefox and WebKit by the deployed fragments drives and by the three-engine test of recorded headers, which runs only when asked for (#2108) | 5.2, 6.5; Firefox and WebKit #1411 | Playwright needs macOS 14 or later. Firefox from 1.63.0 (firefox-1543) did not launch on the Mac the sittings run on, on 2026-11-24 ("Could not find profile folder"), and the drives then report O1 and O13 not proved, naming it (#1411). See the note below. |
| GitHub repository with Actions | n/a | n/a | I-5 | The plan's default CI. It needs a read-only AWS role to run Terraform plans, which task 1.0 creates. |
| A Cognito domain prefix | n/a | n/a | 1.1 | Must be unique in the region |
| Node.js, to parse the workflow scripts and run the overnight script's test companion | The node GitHub's `ubuntu-latest` image ships; CI's step prints `node --version` beside its result | n/a for CI. Locally: `brew install node` | #135, #213 | `.github/workflow-parse.py` and its companion. Parses explicit CommonJS `.cjs` copies. Also runs `.claude/workflows/overnight_tests.mjs`, an ES module, with no `package.json`. Not pinned with `actions/setup-node`, and not run in the macOS bash 3.2 job (ADR-0026, ADR-0027) |
| hadolint, the Dockerfile linter | 2.19.0 (29 December 2026), pinned as `hadolint/hadolint:v2.19.0@sha256:bc75d960fda2b159d4cb351f4c0858bc96b0084ec2620de1dd64a8311f2aa202`, read on 30 December 2026 | n/a: `tools/dockerfile-lint.sh` runs the pinned image through Docker | #785 | `tools/check.sh --full` runs the script on a change to a Dockerfile, `.hadolint.yaml` or the script, and CI's Documents job on every push. GPL-3.0; only run, never shipped. Its companion reads the pin from the script and finds it here |
| Trivy, the image scanner | 0.77.0 (1 December 2026), pinned as `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`, read on 30 December 2026 | n/a: `tools/image-scan.sh` runs the pinned image through Docker | #785 | #779's answer 1. CI's Build and test job runs the script; `tools/image_scan.py` applies answer 2's threshold and `.github/image-scan-accepted.json` holds the accepted findings. Apache-2.0; only run, never shipped. Its vulnerability database is downloaded at each CI run. Its companion reads the pin from the script and finds it here |

### Images another workstream names

The version of each is in the file named, and is not repeated here.

| Image | Where its version is | Note |
| --- | --- | --- |
| moto, `motoserver/moto` | `tools/bench/startup.py`, `MOTO_IMAGE` | The startup benchmark's stand-in for AWS |
| The sample and bastion image, `public.ecr.aws/nginx/nginx-unprivileged` | `tools/scripts/image-pins.env`, `SAMPLE_IMAGE` | The platform root's first apply and the tunnel's hop. `tools/scripts/poc/platform-tfvars.sh` writes the digest this file pins (#2087) |
| The AWS CLI image, `public.ecr.aws/aws-cli/aws-cli` | `tools/scripts/image-pins.env`, `AWS_CLI_IMAGE` | The compromise drill's task. `tools/scripts/poc/platform-tfvars.sh` writes the digest this file pins (#2087) |
| BuildKit's SBOM generator, `docker/buildkit-syft-scanner` | `tools/scripts/image-pins.env`, `SBOM_GENERATOR_IMAGE` | Writes the SBOM attestation (ADR-0036 decision 3) |

**Playwright's browser installer.** The documented step is `pwsh bin/Debug/net10.0/playwright.ps1 install`, which needs PowerShell. That script only calls `Microsoft.Playwright.Program.Main`, and the suites make the same call, so PowerShell stays off this list: `tests/e2e/Stack/Chromium.cs` and `fixtures/Fixtures.Tests/HeadlessBrowser.cs` install Chromium, and `tests/e2e/Stack/FragmentsBrowsers.cs` installs the engines a deployed fragments drive names, and all three for the three-engine test of recorded headers, `tests/e2e/Deployed/FetchMetadataTests.cs`. That test is explicit, so it runs only when asked for: `tools/wiz_row.sh --check` runs it before a sitting (#2109). Besides a missing engine, the installer downloads a missing FFmpeg and may remove old browsers from Playwright's cache.

## Where agents can run

- **Any agent that builds or tests needs nuget.org.** The two sandboxes used to write this skeleton, Claude's cloud container and the sandbox on the Mac, reach GitHub but not nuget.org. Run building agents on the workstation itself, or in an environment whose network allowlist includes `api.nuget.org`.
- **Three kinds of run need AWS credentials:** every Terraform apply, G0, and the deployed test runs. CI needs a read-only role for plans. Workstreams 2, 4 and 5 need no AWS access.

## NuGet packages

All pinned in `Directory.Packages.props`. Each pinned version was confirmed to exist on nuget.org, and the licence is the one its package file declares. For the four AWS SDK packages the pin may not be the newest patch.

| Package | Version | Licence | Expected in | Note |
| --- | --- | --- | --- | --- |
| Microsoft.AspNetCore.Authentication.OpenIdConnect | 10.0.16 | MIT | `Platform.Identity`, and `Platform.Abstractions` since task I-3 | The newest 10.0 patch, confirmed on nuget.org on 30 December 2026 (#2093). Depends on IdentityModel 8.19.2, the version the G0 source build ran on. `IIdpProfile` is written in terms of `OpenIdConnectOptions` and the handler's `RedirectContext`, so the contract cannot be expressed without it; every project referencing `Platform.Abstractions` therefore carries it transitively. It is the stock handler, not the token-management package A-04 restricts. |
| Duende.AccessTokenManagement.OpenIdConnect | 4.2.0 | Apache-2.0 | `Platform.Identity` only (A-04) | Has a `net10.0` build. Brings Duende.IdentityModel 8.1.0, HybridCache and Http.Resilience. G0 item 4 passed on it on 11 October 2026. |
| Duende.IdentityModel | 8.1.0 | Apache-2.0 | Fallback for G0 item 4, which passed without it | Already a transitive dependency of the package above |
| Yarp.ReverseProxy | 2.3.0 | MIT | `Platform.Proxy` | The newest release. Its newest target is `net8.0`; G0 item 5 ran it on .NET 10.0.12 on 11 October 2026. |
| AWSSDK.S3 | 4.1.100.3 | Apache-2.0 | `Platform.Registry`, `spactl` | The five AWS pins move together, because each sets a floor on `AWSSDK.Core` (#2098); all five were the newest on nuget.org on 30 December 2026. This one asks for Core 4.1.100.4, which every graph that carries it resolves, the gateway's and `spactl`'s among them |
| AWSSDK.SimpleSystemsManagement | 4.1.100.1 | Apache-2.0 | `Platform.Registry`, `Platform.Hosting` | Parameter Store |
| AWSSDK.Signin | 4.1.100.1 | Apache-2.0 | `spactl` | The project's profile signs in with `login_session`, which the AWS CLI and Terraform resolve on their own and the .NET SDK resolves only with this assembly; without it every provider in the credential chain fails with `Assembly AWSSDK.Signin could not be found or loaded` (#206). |
| AWSSDK.DynamoDBv2 | 4.1.100.1 | Apache-2.0 | `Platform.Identity` | The Phase 2 session store (P2-1). From `AWSSDK.Core` 4.0.103 a client with no retry setting makes 4 attempts at a DynamoDB call, not 11: both were counted on 30 December 2026, at this pin and at 4.0.108, against a server that answers 500 (#2098) |
| Amazon.AspNetCore.DataProtection.SSM | 4.1.0 | Apache-2.0 (the package's LICENSE file; its nuspec names no expression) | `Platform.Hosting` | The shared key ring (P2-2). Brings `AWSSDK.Extensions.NETCore.Setup` 4.1.0.6, transitive. Needs no KMS package: Parameter Store encrypts on the server. It registers `XmlDeletableKeyManager` as `IKeyManager` with `AddSingleton`, replacing the framework's `XmlKeyManager`, so a test that substitutes `IKeyManager` registers after it. `Platform.Hosting` also references `AWSSDK.SimpleSystemsManagement` directly, or its graph takes that SDK at 4.1.2.3, the floor this package sets. Its `Microsoft.AspNetCore.DataProtection` 10.0.16 floor brings `System.Security.Cryptography.Xml` and `.Pkcs` 10.0.16, past the ten advisories #1673 pinned both for, so #2098 removed the two pins: without them the same five graphs, `Platform.Hosting` and four test hosts, still resolve 10.0.16. The gateway and the mock API prune both and run the shared framework's copy, which the image's runtime patch covers. |
| OpenTelemetry.Extensions.Hosting | 1.22.0 | Apache-2.0 | `Platform.Telemetry` | The five OpenTelemetry pins move together (#2099); 1.22.0 was the newest of each on nuget.org on 30 December 2026. On .NET 10 `OpenTelemetry.Api` asks for `System.Diagnostics.DiagnosticSource` 11.0.0 (MIT), transitive, so the gateway carries that copy in place of the shared framework's |
| OpenTelemetry.Instrumentation.AspNetCore | 1.22.0 | Apache-2.0 | `Platform.Telemetry` |  |
| OpenTelemetry.Instrumentation.Http | 1.22.0 | Apache-2.0 | `Platform.Telemetry` |  |
| OpenTelemetry.Exporter.OpenTelemetryProtocol | 1.22.0 | Apache-2.0 | `Platform.Telemetry` |  |
| OpenTelemetry.Exporter.InMemory | 1.22.0 | Apache-2.0 | Telemetry tests | F-11 |
| Microsoft.AspNetCore.Authentication.JwtBearer | 10.0.16 | MIT | `fixtures/MockApi` | Moves with the OpenID Connect handler (#2093) |
| Microsoft.IdentityModel.JsonWebTokens | 8.19.2 | MIT | `fixtures/TestIdp`, `Platform.Identity` | Signing for the test identity provider, and the client assertion under `PrivateKeyJwt` (change request P2-6). Already in `Platform.Identity`'s closure through the handler package. |
| Microsoft.Bcl.Cryptography | 10.0.16 | MIT | No project references it: every graph that resolves `Microsoft.IdentityModel.Tokens` 8.19.2, the gateway's and the mock API's among them | Pinned for CVE-2026-128145 (HIGH), which the image scan (#779) finds in 10.0.2, the version IdentityModel 8.19.2 asks for; fixed in 10.0.16 (#1645). IdentityModel 8.25.0, the newest, still asks for 10.0.2, so the fix is the pin, not an IdentityModel upgrade. It reaches the graphs through `CentralPackageTransitivePinningEnabled` in `Directory.Packages.props`, which makes every `PackageVersion` the floor of that package where it is only transitive ([NuGet: transitive pinning](https://learn.microsoft.com/en-us/nuget/consume-packages/central-package-management#transitive-pinning)); on 10 December 2026 that moved no other package in any project's `obj/project.assets.json`. Confirmed on nuget.org on 10 December 2026. |
| xunit.v3 | 4.0.4 | Apache-2.0 | Every `*Tests` project | The newest on nuget.org on 30 December 2026, as are the two below (#2101). Added by `Directory.Build.props`. Runs on Microsoft Testing Platform v2. |
| xunit.v3.extensibility.core | 4.0.4 | Apache-2.0 | `Platform.Testing` | The attributes without the runner. xUnit refuses `xunit.v3` on a library that is not an executable and names this instead. Already a transitive dependency of `xunit.v3`. |
| xunit.v3.assert | 4.0.4 | Apache-2.0 | `Platform.Testing` | `Assert`, for the store contract suites that each implementation subclasses (task 3.4). Same 4.0.4 set. |
| Microsoft.AspNetCore.Mvc.Testing | 10.0.16 | MIT | `Gateway.TestHarness` | Moves with the OpenID Connect handler (#2093) |
| Microsoft.Extensions.TimeProvider.Testing | 10.11.1 | MIT | `Platform.Testing`, `Fixtures.Tests` | The fake clock. The newest 10.x on nuget.org on 30 December 2026 (#2101) |
| Microsoft.Playwright | 1.63.0 | MIT | `tests/e2e`, `Fixtures.Tests` |  |
| JsonSchema.Net | 8.0.5 | MIT | Schema tests, `Fixtures.Tests`, `Platform.Registry` (the gateway and `spactl`) | Decision D-1, decided |
| Meziantou.Analyzer | 3.0.367 | MIT | Every project in the solution, through `Directory.Build.props`; analyzer only | ADR-0035 decision 9 (#607). 3.0.317 was released on 2026-10-25, the stable release that made it eligible under the 18-month rule. 3.0.367 was the newest on nuget.org on 30 December 2026; its four new rules that are on by default, MA0244 and MA0246 to MA0248, found nothing in the solution, so none is a pending rule (#2101). |
| Microsoft.VisualStudio.Threading.Analyzers | 18.13.4 | MIT | Every project in the solution, through `Directory.Build.props`; analyzer only | ADR-0035 decision 9 (#607). 18.12.1, released on 2026-10-12, made it eligible under the 18-month rule. 18.13.4 was the newest on nuget.org on 30 December 2026 (#2101). |
| Microsoft.CodeAnalysis.BannedApiAnalyzers | 5.6.0 | MIT | Every project in the solution, through `Directory.Build.props`; analyzer only | ADR-0035 decisions 9 and 10 (#607). 5.6.0 was released on 2026-07-02, the newest stable release and the one that made it eligible under the 18-month rule. It reads the four root `BannedSymbols.*.txt` lists of #608, which `Directory.Build.props` attaches in the strict tier only, each list to the projects ADR-0035 decision 10 names, so not every strict-tier project carries all four (decision 3 defines the tiers); the relaxed tier carries no list, so there it reports nothing. |

The skeleton adds `xunit.v3` to every `*Tests` project and the three analyzer packages to every project. Each owner adds the other references to their own project files as the work needs them.

## The .NET runtimes

Three places run the shared framework, and each carries its own patch: the gateway image, CI's
test hosts and a workstation's test hosts. The test hosts load the SDK's runtime, not the image's.
Five GitHub advisories cover `System.Security.Cryptography.Xml` and `System.Security.Cryptography.Pkcs`
`>= 10.0.0, <= 10.0.12` and are fixed in 10.0.13 (GHSA-7hqp-7c5m-4vq6, GHSA-c399-9853-6jmj,
GHSA-r955-8q5j-3h83, GHSA-846f-f764-76mx, GHSA-2fmv-rv2c-59x7). The gateway prunes both packages
from its restore graph and runs the framework's own copy, so in the gateway only a runtime patch
clears them; the graphs that resolve the packages take 10.0.16 from the key ring package (#2098) (#216, #222, #273).

Each is read with `dotnet --list-runtimes`, the image's from inside it:

| Where | Read on 22 October 2026 | Command |
| --- | --- | --- |
| The gateway image | `Microsoft.NETCore.App` and `Microsoft.AspNetCore.App` 10.0.16, read on 30 December 2026 (#2072); the final stage's `mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra` is pinned to manifest list `sha256:d423e62cc92855b5bfcd0ddde7d03d11731d5e689ec82f7e93a1756302a400a8`, the tag's digest that day by `docker buildx imagetools inspect`. Its `libc6` is 2.39-0ubuntu8.13, which fixes CVE-2026-136270 (#1640) | `docker build -f src/Gateway/Dockerfile -t gateway . && docker run --rm --entrypoint dotnet gateway --list-runtimes`. `tools/image-check.sh` prints the same reading of the image it builds |
| CI's build job | SDK 10.0.402, runtime 10.0.13, as `actions/setup-dotnet` installs them from `global.json`; this reading is from setup-dotnet's install log (run 39713194106 on main), since the step that reads it lands with #273 | `dotnet --version && dotnet --list-runtimes`, the step after `setup-dotnet` in `.github/workflows/ci.yml` |
| This workstation | SDK 10.0.401, runtime 10.0.12 | `dotnet --version && dotnet --list-runtimes` |

**The gateway's base images are pinned by digest.** Both stages of `src/Gateway/Dockerfile` name their
base by tag and by the tag's manifest-list digest, `sdk:10.0-noble@sha256:...` and
`aspnet:10.0-noble-chiseled-extra@sha256:...`, so two builds of one commit build on the same layers
whatever a workstation's builder has cached, and the manifest list resolves the same pin for the ARM64
task and an x64 workstation (#781). The cost is a commit for every runtime patch: read a tag's current
digest with `docker buildx imagetools inspect mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra`
and move the digest in the Dockerfile; the pins sweep lists both digests as its `base-images` family
(`tools/pins_inventory.py`). `deploy.sh` still pushes, applies and asserts the built image's own digest.
The mock API's Dockerfile (#782) and the startup floor's (`tools/bench/floor/Dockerfile`) pin the
same two digests, and `tools/bench/startup_tests.py` holds the floor's to the gateway's.
`tools/image-check.sh`'s runtime line shows which runtime the gateway image got.

**The workstation's test hosts still run 10.0.12.** `brew upgrade --cask dotnet-sdk@10` brings the
newest 10.0 SDK and its runtime, SDK 10.0.405 with 10.0.16 on 30 December 2026. `tools/preflight.sh`
compares the installed runtime with [Microsoft's release index](https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json)
and warns, without failing, when a security release is missing or the index does not answer (#2089).
`global.json` is not raised to force it: a floor above the installed SDK stops every build on a machine
that has not updated.

**A Mac with the old cask switches once.** The `dotnet-sdk` cask follows the newest .NET, 11.0 since
November 2026, which `global.json` refuses; `dotnet-sdk@10` stays on 10.0:

```bash
brew upgrade --cask dotnet-sdk      # first: moves the old cask to 11 and removes its 10.0 packages
brew install --cask dotnet-sdk@10   # then: installs 10.0 beside it
dotnet --version                    # in this repository: a 10.0 SDK
```

In that order, because upgrading the old cask removes every 10.0 package on the Mac, whichever cask
installed it, by the patterns in its `uninstall`. .NET 11 stays installed beside 10.0:
[`dotnet-sdk@10`](https://github.com/Homebrew/homebrew-cask/blob/HEAD/Casks/d/dotnet-sdk%4010.rb)
depends on the `dotnet-sdk` cask, which links the `dotnet` command, and `global.json` picks 10.0 here.

## The GitHub Actions

Every `uses:` under `.github/workflows/` names a full commit, with its release in a comment, because a
tag can be moved to other code and a commit cannot
([GitHub's guidance](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions)).
Read on 30 December 2026 from each action's own repository (#2094); each runs on Node 24 at its pinned commit.

| Action | Release | Commit | Used by |
| --- | --- | --- | --- |
| `actions/checkout` | v7.0.1 (20 July 2026) | `3d3c42e5aac5ba805825da76410c181273ba90b1` | Every workflow |
| `actions/setup-dotnet` | v6.1.0 (3 November 2026) | `0f4a354dd5547a28c70b7853dbd95d5b67886e73` | `ci.yml`, `codeql-weekly.yml` |
| `actions/cache` | v6.1.0 (26 June 2026) | `55cc8345863c7cc4c66a329aec7e433d2d1c52a9` | `ci.yml`, for the NuGet packages |
| `actions/upload-artifact` | v7.0.2 (7 October 2026) | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | `startup-bench.yml` |
| `hashicorp/setup-terraform` | v4.0.1 (12 May 2026) | `dfe3c3f87815947d99a8997f908cb6525fc44e9e` | `ci.yml` |
| `github/codeql-action` | v4.39.7 (14 December 2026) | `536ab0cf61cdc964bbc218ac93b5274e7c297b2c` | `ci.yml`, `codeql-weekly.yml` |

To move one, read its release notes, then the commit its tag names with
`gh api repos/<owner>/<action>/commits/<tag> --jq .sha`, which follows an annotated tag to its commit,
and change every `uses:` of it and its row here together.

## Terraform

| Item | Version | Note |
| --- | --- | --- |
| Terraform CLI | 1.11.0, the floor, and 1.17.3 (2 December 2026), the current release | The plan needs 1.11 or later. CI's Terraform job runs format, validate and `terraform test` on each, and the required `Terraform` check passes only when both do (#2091). `.terraform-version` names the floor and the job's matrix in `.github/workflows/ci.yml` the current release; `tools/check.sh` runs the floor. An apply runs the `terraform` on PATH, which `brew install hashicorp/tap/terraform` makes the current release |
| Provider `hashicorp/aws` | In each `.terraform.lock.hcl` under `infra/` | Constrain to `~> 6.0`. MPL-2.0 |
| Provider `hashicorp/random` | In the `.terraform.lock.hcl` of the two directories this row names | Constrain to `~> 3.7`. MPL-2.0. Task 1.1's test-user passwords, in `infra/modules/idp-cognito` and `infra/envs/poc/idp` only. The constraint was checked on 13 October 2026 by `terraform init` |

The AWS provider documents both Cognito features task 1.8 relies on: the `refresh_token_rotation` block on `aws_cognito_user_pool_client`, and the `aws_cognito_managed_login_branding` resource.

### The Terraform floor

The floor is the oldest Terraform the repository supports: 1.11.0. The S3 backend's native lock
file first shipped in 1.10.0, and 1.11.0 made it generally available and deprecated the DynamoDB
lock ([1.11.0's changelog](https://github.com/hashicorp/terraform/blob/v1.11.0/CHANGELOG.md)). One file,
`.terraform-version`, names it, and three readers share one function for it,
`tools/terraform-floor.sh` (#69):

- **CI's Terraform job** installs exactly that version through `hashicorp/setup-terraform` on one of
  its two legs; the other runs the current release, in the table above.
- **`tools/check.sh`**, the local check, runs it on a Terraform change when this machine has it,
  and otherwise runs the `terraform` on PATH and names that version in a warning and its last line.
- **`tools/preflight.sh`** says whether this machine has it, and prints the line that installs it.

It is installed at `~/.local/share/terraform/<version>/terraform`, one copy per machine for every
clone and worktree, and outside PATH, so the `terraform` an apply runs is still whatever the person
chose. HashiCorp's `hc-install` 0.10.0 puts it there, from the tap the Brewfile already names, and
verifies the release's checksums and signature ([its README](https://github.com/hashicorp/hc-install#cli)).
A `terraform` on PATH that reports the floor counts too, so a version manager that reads
`.terraform-version`, such as tfenv or tfswitch, satisfies it without that directory.

Raising the floor is a one-line change to `.terraform-version`, plus the `required_version` line
in each root and module under `infra/`, which workstream 1 owns.

## Decided

### D-1: the JSON Schema validator. JsonSchema.Net 8.0.5, in the gateway

Decided by the integrator on 14 October 2026, on change request 2.1. The plan asks for "a JSON Schema validator" and names none. The usual choice is JsonSchema.Net. Its current package, 9.4.0, ships under a maintenance-fee licence: any user that generates revenue must pay a monthly fee to use the binaries. The 8.0.5 package still declares MIT.

| Option | Licence | Trade-off |
| --- | --- | --- |
| **JsonSchema.Net 8.0.5, pinned** | MIT | No fee. An older release line, so fixes may stop reaching it. **Chosen.** |
| JsonSchema.Net 9.4.0 | Maintenance fee | Current and supported. Needs a paid sponsorship once the platform is in commercial use. |
| NJsonSchema 11.6.1 | MIT | Widely used. Brings Newtonsoft.Json with it. |
| LateApexEarlySpeed.Json.Schema 4.2.0 | BSD-3-Clause | Built on System.Text.Json, covers draft 2020-12. One maintainer. |

The engine runs in the gateway process, through `src/Platform.Registry`, and the earlier recommendation to keep it out is rejected. `contracts/README.md` -> "Rules that JSON Schema cannot express" makes the one shared library the guarantee that the gateway and `spactl` cannot disagree, and several security rules live only in the schema: the source `'*'` and `'unsafe-eval'` in every content security policy directive, `'unsafe-inline'` and `data:` in `script-src`, `additionalProperties: false`, and the `host`, `upstream` and `clientSecretRef` patterns. Keeping the engine out of the gateway would leave it weaker than `spactl` on those rules, or duplicate them in C#. The engine parses a registry document, which the plan already has the gateway trust.

**Revisit when** 8.x stops receiving a fix we need. Then pick a permissively licensed engine from the table above. In shipping code the engine is touched in one file, `src/Platform.Registry/RegistrySchemas.cs`, which is the whole of the gateway's and `spactl`'s exposure to it; the two test projects in the row above call it directly as well, and they are not what a swap has to keep working. A one-file change in the code that ships is why this is recorded here and not as an ADR.

### D-2: the container engine. Docker Desktop, through the `docker-desktop` cask

Decided by the integrator on 19 October 2026, in the Phase 2 planning session, ahead of task 1.7
(#58), whose `deploy.sh` builds the gateway and mock API images for ARM64, and of the sittings that
run it.

| Option | Licence | Trade-off |
| --- | --- | --- |
| **Docker Desktop 4.94.0** | Free for personal use and for companies under 250 employees and under $10 million revenue. Paid otherwise. | The simplest install, and the `docker` and `docker buildx` commands the two Dockerfiles and `deploy.sh` are written for. Needs macOS 14 or later. **Chosen.** |
| Colima 0.10.3 with the `docker` and `docker-buildx` formulas | MIT | The same commands without the licence question. A little more setup. |
| No engine | n/a | `dotnet publish /t:PublishContainer` would replace the two Dockerfiles of tasks I-4 and 5.3, so it is a plan change. |

What it changes: `Brewfile` installs the cask, `tools/preflight.sh` names the install when it finds
no engine, and `deploy.sh` (#58) may assume the `docker` CLI with buildx on the workstation. One
effect on Phase 2: with an engine on every workstation, DynamoDB Local in a container is available
to a session that wants to try the real condition-expression grammar before G6 (change request
`contracts/changes/p2-1-dynamodb-session-store.md`, option (b)). The suite's proof stays that
request's fake server, because `CODING_STANDARDS.md` forbids a test that skips on a machine without
the engine, and CI would need a container of its own.

**Revisit when** the organisation adopting the platform falls outside Docker Desktop's free terms.
The swap is Colima: the same `docker` CLI and the same Dockerfiles, so it is three Brewfile lines
and nothing in the repository's scripts.

### D-3: the shell scripts' tests. Python's `unittest`, running the real script

Decided on #66, from archived overnight ticket 69's Q1 and Q14, which Adam accepted. `tools/land.sh`
is the one sanctioned merge path and had no test: its `--body-file` handling was verified with a copy
of its parse loop, and a review then found it checking a relative path in one directory and reading
it from another (`2c9962f`).

| Option | Licence | Trade-off |
| --- | --- | --- |
| bats-core 1.14.0 | MIT | The usual choice. A new tool in CI and on every machine, and its assertions need `bats-support` and `bats-assert` as well. `tools/land.sh` has no functions to source, so bats would start it as a subprocess too. |
| Plain bash test scripts | n/a | No tool, and no assertion library: each file rebuilds the setup, the doubles and the reporting, in bash 3.2. |
| **Python's `unittest`, starting the real script as a subprocess** | Python Software Foundation License (standard library) | No new tool: python3 already runs the pre-push hook, CI's checks and `tools/roadmap.py`, and `tools/land.sh` refuses without it. The shape of the checks' own test companions. **Chosen.** |

The companion is `tools/land_tests.py`, run as `python3 -I`, and nothing is added to any package
list. It names `/bin/bash` rather than trusting the shebang, so each run tests one known shell. CI
holds both major versions the shebang `#!/usr/bin/env bash` can pick: bash 3.2.57 on
`macos-15-intel` (macOS 15 Intel; `macos-latest`'s Arm64 pool left the job unacquired on
30 November and on 10 and 14 December, and the Intel label retires on 29 November 2027), the floor, where `SCRIPT_TESTS_REQUIRE_BASH=3.2` fails the job if
the image's `/bin/bash` changes, and bash 5.2.21 on `ubuntu-latest` (Ubuntu 24.04). A Mac with
Homebrew's bash first on PATH runs bash 5 too, but a newer one (5.3.20 on 18 October 2026), which no
job runs.

The macOS job runs once the Documents job ends, unless every path the change touches is on the
`scripts` list in `.github/touches.sh`, the paths its suites do not read (#2105). A change to that
file or to `ci.yml`, or a base CI cannot resolve, always runs it.

`tools/check.sh`, the local check, has a companion of the same shape, `tools/check_tests.py` (#68),
which also runs `.githooks/pre-push`; both run in the same two jobs. Its doubles stand in for
python3, dotnet, terraform and the smoke test, and git is real. `tools/preflight.sh` has one,
`tools/preflight_tests.py`, in the same two jobs. Built for its Terraform rows (#69) and extended to
the rest (#96), it runs a whole-file copy of the script beside crafted env files, since the script
reads them from beside itself, with an `aws` double and no `curl` on PATH. The branch cleanup
`tools/land.sh` runs after its merge, `tools/prune_branches.py`, has `tools/prune_branches_tests.py`
(#71), also in both jobs: real git with a bare origin, and a gh double whose merge really merges, so
it runs `tools/land.sh` past its merge to see the cleanup run. `tools/land_tests.py` goes past the
merge the same way since #97, for the fast-forward, the real `tools/roadmap.py` over copies of the
five files it reads, and the refresh commit and its push, and answers the cleanup with a double.

Those three, `tools/land_tests.py`, `tools/check_tests.py` and `tools/prune_branches_tests.py`, run
their cases at the same time through `tools/companion_runner.py` (#107): unittest's own text runner
and command line, but for `-b`, which it refuses, with the cases on threads, one per CPU up to eight
unless `SCRIPT_TESTS_JOBS` names another number. It uses nothing outside the standard library
either, and has a companion of its own, `tools/companion_runner_tests.py`, in both jobs.

`tools/scripts/tunnel.sh` and `tools/scripts/verify-tunnel.sh` have
`tools/scripts/tunnel_tests.py` (#57), in both jobs: doubles for aws, session-manager-plugin and
curl, and the real curl against two loopback listeners, so no case reaches AWS.
`tools/scripts/deploy.sh`, `rollback.sh` and `teardown.sh` have `tools/scripts/deploy_tests.py`,
`rollback_tests.py` and `teardown_tests.py` (#58), and the proof cell's `tools/scripts/poc/seed.sh`
and `tools/scripts/poc/mock-api.sh` have `tools/scripts/poc/seed_tests.py` (#58) and
`tools/scripts/poc/mock_api_tests.py`, all in both jobs, sharing the doubles in
`tools/scripts/cell_doubles.py`: aws, terraform, docker and dotnet, so no case reaches AWS, Docker or
NuGet. `tools/scripts/verify-release-immutability.sh` has
`tools/scripts/verify_release_immutability_tests.py` (#122), in both jobs: doubles for aws,
terraform and date, so no case reaches AWS.
`tools/scripts/verify-teardown.sh` has `tools/scripts/verify_teardown_tests.py` (#308), in both
jobs, against the shared doubles.
`tools/scripts/poc/certs.sh` has `tools/scripts/poc/certs_tests.py` (#241), in both jobs: an aws double
and the real openssl, so no case reaches AWS.
`tools/scripts/logs.sh` and `tools/scripts/poc/platform-tfvars.sh` have `tools/scripts/logs_tests.py`
and `tools/scripts/poc/platform_tfvars_tests.py`, in both jobs since #2106, against the shared
doubles. `tools/scripts/drill.sh` has `tools/scripts/drill_tests.py`, in the Linux job alone.
`tools/scripts/cell_doubles_tests.py`, which runs the shared doubles' users again, runs in no CI job:
`tools/check.sh --full` runs it on a change that earns it.

**The Python floor is not checked.** The checks and their companions stay 3.9-compatible because
3.9.6 is the python3 that macOS's developer tools ship, but CI runs 3.12 on Linux and 3.14 on macOS,
and no job runs 3.9 for any of them.

**Revisit when** the repository goes private, since the macOS job then bills at $0.062 a minute for
the standard runner where it now costs nothing; or when a script needs a test that a subprocess
cannot observe. The choice lives in one test file per script and one CI step each, so it is recorded
here and not as an ADR, for D-1's reason.

Read on 18 October 2026: Homebrew's [bats-core](https://formulae.brew.sh/api/formula/bats-core.json)
and [bash](https://formulae.brew.sh/api/formula/bash.json) formulae;
GitHub's [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
and [runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing); the
[runner images' label table](https://github.com/actions/runner-images/blob/main/README.md) and the
[macOS 26 Arm64](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md)
and [Ubuntu 24.04](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md)
image notes.
Read on 14 December 2026: the runner images' label table again, which maps `macos-15-intel` to
macOS 15 x64; the [macOS 15 Intel](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md)
image notes, which list Bash 3.2.57(1)-release in image 20261207.0896.2; the
[macOS 15 retirement notice](https://github.com/actions/runner-images/issues/15456), which retires
`macos-15-intel` with the other macOS 15 labels on 29 November 2027; and the runner-images
maintainers' [reading of the unacquired jobs](https://github.com/actions/runner-images/issues/15291#issuecomment-7035028373)
as a capacity issue on the macOS hosts.

## Open decisions

None. D-2, the container engine, was the last and is decided above.

## What was checked, and what was not

- **Checked:** each tool version against Homebrew's catalogue, the HashiCorp tap and the Terraform registry. Each package version and licence against the package's own file on nuget.org.
- **Built:** on 11 October 2026 the solution built on an Apple silicon Mac with .NET SDK 10.0.401: 27 projects, restored from nuget.org, no warnings. The 14 test projects built as executables on `xunit.v3` 4.0.2 and Microsoft Testing Platform 2.5.1.
- **Installed on that Mac the same day by `brew bundle`:** the .NET SDK, Terraform, the AWS CLI and the Session Manager plugin.
- **Not checked:** `dotnet test`, and a restore of the 17 packages that no project references yet. `tools/preflight.sh` was linted on Linux and has since been run on macOS.

## Sources

Read on 11 October 2026.

- [.NET 10 downloads](https://dotnet.microsoft.com/en-us/download/dotnet/10.0)
- Homebrew catalogue: [dotnet-sdk@10](https://formulae.brew.sh/api/cask/dotnet-sdk@10.json), [awscli](https://formulae.brew.sh/api/formula/awscli.json), [session-manager-plugin](https://formulae.brew.sh/api/cask/session-manager-plugin.json), [docker-desktop](https://formulae.brew.sh/api/cask/docker-desktop.json), [colima](https://formulae.brew.sh/api/formula/colima.json)
- Homebrew catalogue: [gh](https://formulae.brew.sh/api/formula/gh.json), read on 19 October 2026 for the GitHub CLI row (#96)
- [HashiCorp tap formula for Terraform](https://raw.githubusercontent.com/hashicorp/homebrew-tap/master/Formula/terraform.rb)
- [Terraform registry: hashicorp/aws](https://registry.terraform.io/v1/providers/hashicorp/aws), and the provider's pages for [aws_cognito_user_pool_client](https://raw.githubusercontent.com/hashicorp/terraform-provider-aws/main/website/docs/r/cognito_user_pool_client.html.markdown) and [aws_cognito_managed_login_branding](https://raw.githubusercontent.com/hashicorp/terraform-provider-aws/main/website/docs/r/cognito_managed_login_branding.html.markdown)
- [Terraform registry: hashicorp/random](https://registry.terraform.io/v1/providers/hashicorp/random), read on 13 October 2026 for the row above. The licence is the `LICENSE.txt` in the provider each lock file pins.
- Package files on nuget.org, at `https://api.nuget.org/v3-flatcontainer/<id>/<version>/<id>.nuspec`
- [xUnit.net v3: getting started](https://xunit.net/docs/getting-started/v3/getting-started) and [the 4.0.0 release notes](https://xunit.net/releases/v3/4.0.0)
- Microsoft Learn: [testing with dotnet test](https://learn.microsoft.com/en-us/dotnet/core/testing/unit-testing-with-dotnet-test), [dotnet test on Microsoft Testing Platform](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-test-mtp), [exit codes](https://learn.microsoft.com/en-us/dotnet/core/testing/microsoft-testing-platform-exit-codes), [containerize an app with dotnet publish](https://learn.microsoft.com/en-us/dotnet/core/containers/sdk-publish)
- [Playwright for .NET: installation](https://playwright.dev/dotnet/docs/intro)
- [json-everything: maintenance fee](https://github.com/json-everything/json-everything)
- [Docker Desktop licence](https://docs.docker.com/subscription/desktop-license/)
