# Passkey sign-in on Cognito: what the tokens carry, and whether Cognito honours a client's request

- **Ticket:** #1836, "Passkey sign-in on Cognito: what a user pool's passkey sign-in puts in its tokens, and whether Cognito honours a client's request for it". Map: #1834.
- **Date:** 2026-12-17
- **Branch:** `research/passkey-cognito-tokens`. It is pushed and never merged.
- **Method:** I read the Amazon Cognito Developer Guide and API Reference pages, the Cognito pricing page, the `hashicorp/terraform-provider-aws` source at tag `v6.68.0` (the version `infra/modules/idp-cognito/.terraform.lock.hcl` pins) and at `main`, and this repository at origin/main (`infra/modules/idp-cognito/`, `infra/envs/poc/apps/`, `src/Platform.Abstractions/IIdpProfile.cs`, `src/Platform.Identity/IdpProfiles.cs`). The reading was done inline, with no sub-agents. **Nothing was executed against AWS.** This shell has no AWS credentials, and the aws-mcp server failed to connect (uvx is missing). No pool was created, no token was decoded, and no live discovery document was fetched. Every statement about Cognito's behaviour below is what AWS documents, not what was observed. No PingFederate material was consulted.

## Answer in brief

1. **Cognito tokens can prove a passkey sign-in, through `amr` and not through `acr`.** After a sign-in through managed login, Cognito puts `acr` (a level from `urn:cognito:loa:1` to `loa:4`) and `amr` (an array) in both the ID token and the access token. `auth_time` is there as before. A passkey adds `swk` (platform authenticator) or `hwk` (roaming authenticator) to `amr`. `acr` cannot separate a passkey from other methods. Level 3 is "a passkey on its own; *or* a password with an SMS one-time code; *or* a password with an email one-time code". Level 4 is password plus TOTP, which ranks *above* a passkey. So the gateway's evidence rule must be **`amr` contains `swk` or `hwk`**. A rule of "`acr` ≥ 3" admits a sign-in that used no passkey.
2. **The rollout is a caveat on the map's "Provisional" hinge.** AWS marks "Authentication levels with ACR and AMR claims" as "rolling out gradually. This feature might not yet be available to your user pool." Until a deployed cell sign-in decodes a real token, it is **unverified** that the cell's pool emits `acr`/`amr` today. AWS shows no example token from a passkey sign-in: the only documented `amr` example is `["pwd","otp","mfa"]`.
3. **The authorize endpoint takes `acr_values` and `max_age`, and no `claims` parameter.** `acr_values` is a ranked list of Cognito level URIs, "enforces the first valid level that the user can satisfy, and ignores values that it doesn't recognize". It is a *request for a level*, not for a method. It is silently ignored on the Lite plan and on the classic hosted UI, and an unrecognised value is ignored too. The authorize page's parameter list has no `claims` request parameter. For a level the user cannot satisfy, AWS documents an error only for the `USER_AUTH` API. What the managed-login pages do in that case is **not documented**. So the gateway can *ask* (`acr_values=urn:cognito:loa:3`), but it must *check* the token itself.
4. **Passkey sign-in cannot be required for one app client.** The first factors (`AllowedFirstAuthFactors`: `PASSWORD`, `EMAIL_OTP`, `SMS_OTP`, `WEB_AUTHN`) are set for the whole pool. `WEB_AUTHN` "must be accompanied by at least one other option", so not even a pool can be passkey-only. A client can only turn choice-based sign-in on or off (`ALLOW_USER_AUTH` in `ExplicitAuthFlows`). `CreateUserPoolClient` has no field for first factors or a minimum ACR, and the feature plan applies to the whole pool, never to one client. Enforcement for one app therefore means the gateway sends `acr_values` for that app and refuses a token without `swk`/`hwk`.
5. **A pre-token-generation trigger is no alternative, and a claim it adds is not evidence.** The trigger cannot add, modify or suppress `acr`, `amr` or `auth_time`. Its documented request carries no field naming the authentication method. A claim it adds therefore records what the Lambda asserted, not what Cognito verified.
6. **Feature plan, price and relying party.**
   - Passkeys, choice-based sign-in, managed login and `acr_values` all need **Essentials** or Plus. The cell's pool is already `ESSENTIALS`. Essentials is $0.015 per monthly active user above a free tier of 10,000 per account or organisation, so the cell's test users add no charge.
   - The relying party ID defaults to the custom domain, or failing that to the **prefix domain** (`<prefix>.auth.<region>.amazoncognito.com` for the cell). Changing it forces users to register their passkeys again.
   - User verification defaults to `preferred`. Set it to `required`.
   - Attestation is not enforced.
7. **Terraform's AWS provider configures the passkey settings but not the ACR level names.** At v6.68.0, `aws_cognito_user_pool` has `sign_in_policy { allowed_first_auth_factors }` and `web_authn_configuration { relying_party_id, user_verification }`, and `aws_cognito_user_pool_client.explicit_auth_flows` accepts `ALLOW_USER_AUTH`. Neither v6.68.0 nor `main` has an argument for `AcrConfiguration` (the custom ACR level names). The default `urn:cognito:loa:N` names need none.
8. **What the cell would change.**
   - The pool module adds `sign_in_policy` (`PASSWORD` plus `WEB_AUTHN`) and `web_authn_configuration` (`user_verification = "required"`; relying party ID as the prefix domain).
   - The apps root gives the passkey app's client `ALLOW_USER_AUTH`. Today every client has `ALLOW_USER_SRP_AUTH` only.
   - The test users are created by an administrator, so Cognito never prompts them to register a passkey. Each must sign in once with its password, then register a passkey at `/passkeys/add` before a passkey sign-in can be driven.

## 1. Passkeys in managed login: choice-based sign-in, relying party ID, feature plan and price, Terraform

**Where passkeys run.** Passkeys "are an opt-in feature that's available in all feature plans except for Lite. It is only available in the choice-based authentication flow. With managed login, Amazon Cognito handles the logic of passkey authentication." (Authentication flows, "How does Amazon Cognito implement passkey authentication?"). Choice-based sign-in has two prerequisites: "Your app client must activate the `ALLOW_USER_AUTH` authentication flow, and the passwordless and passkey methods (`EMAIL_OTP`, `SMS_OTP`, `WEB_AUTHN`) require a user pool on the Essentials or Plus feature plan" (Manage authentication methods in AWS SDKs). Managed login shows choices that depend on both the pool and the client: "if you assign choice-based `ALLOW_USER_AUTH` authentication, your managed login pages display available choices like entering an email address and signing in with a passkey" (Configure authentication methods for managed login). Passkey and passwordless methods "are only available to user pools with managed login domains and feature plans above the Lite tier" (same page).

**Pool configuration.**
- The first factors are pool-wide, in `Policies.SignInPolicy.AllowedFirstAuthFactors`. "The `WEB_AUTHN` option for passkey authentication must be accompanied by at least one other option."
- User verification and the relying party ID go in `WebAuthnConfiguration`, set through `SetUserPoolMfaConfig`.
- User verification "defaults to preferred". With preferred, "registration and authentication operations can succeed without user verification", so set `required` to mandate it.
- "Amazon Cognito doesn't currently support attestation enforcement."
- Each user can register up to 20 passkeys.

(Authentication flows, passkey section.)

**Relying party ID.** "When you don't specify otherwise and your domain branding version is managed login, your user pool defaults to expecting the name of your custom domain as the RP ID. If you don't have a custom domain and don't specify otherwise, your user pool defaults to an RP ID of your prefix domain. You can also configure your RP ID to be any domain name not in the public suffix list (PSL)… If you change your RP ID, your users must register again with the new RP ID." The cell uses a prefix domain (`aws_cognito_user_pool_domain.this`, `managed_login_version = 2`), so its relying party ID is `<domain_prefix>.auth.<region>.amazoncognito.com`. That ID belongs to Cognito's domain, never the gateway's. This matches the map's ruling that the gateway is not a WebAuthn relying party.

**Registration.** "They can only register a passkey after they have signed in to your user pool at least once." Managed login prompts for registration at sign-up, but "Amazon Cognito doesn't prompt users to set up a passkey when they have already signed up and not set up a passkey, or if you created their account as an administrator. Users in this state must sign in with another factor like a password or passwordless OTP before they can register a passkey." The registration page is `https://<domain>/passkeys/add?client_id=…&redirect_uri=…`, and it needs a signed-in managed-login session. At sign-in, managed login "prompts for a username, validates that the user has at least one passkey registered, and then prompts for passkey sign-in."

**Feature plan and price.**
- The feature-plan table lists "Passkey sign-in with hardware or software FIDO2 authenticators" and "Step-up authentication: Request a target authentication level when a user signs in" as **Essentials + Plus**. It lists "ACR and AMR claims in tokens" as Lite + Essentials + Plus.
- "You can't apply separate feature plans to app clients within a user pool."
- The pricing page gives Essentials at $0.015 per MAU above a free tier of "10,000 monthly active user (MAU) per month per account or per AWS organization". The free tier applies to Lite and Essentials, not Plus, and does not expire.
- The cell's pool is already `user_pool_tier = "ESSENTIALS"` (`infra/modules/idp-cognito/main.tf`), so passkeys add no cost.

**Terraform.** In `internal/service/cognitoidp/user_pool.go` at `v6.68.0`:
- `sign_in_policy.allowed_first_auth_factors` and `web_authn_configuration.{relying_party_id,user_verification}` are both in the schema. The provider docs give the factor values `PASSWORD`, `EMAIL_OTP`, `SMS_OTP` and `WEB_AUTHN`, and the user-verification values `required` and `preferred`.
- The provider applies `web_authn_configuration` through `SetUserPoolMfaConfig`, as the API requires, including when `mfa_configuration = "OFF"`. The source calls it when MFA is not OFF *or* `web_authn_configuration` is set.
- `aws_cognito_user_pool_client.explicit_auth_flows` validates against the SDK enum, which includes `ALLOW_USER_AUTH`.
- A grep for `acr` in `user_pool.go` at `main` returns nothing. The provider has no argument for `AcrConfiguration`, which only renames the levels, and the defaults need none.

## 2. What the ID token and access token carry after a passkey sign-in

**The claims exist.** The ID token page says: "The ID token includes the `acr` and `amr` claims, which describe the authentication level that the user satisfied and the methods that they completed. These claims are part of a capability that is rolling out gradually and might not yet be available to your user pool." The step-up page says: "Amazon Cognito adds the `acr` and `amr` claims to access tokens and ID tokens… When a user refreshes their tokens, Amazon Cognito preserves the same `acr` and `amr` values." It also says that "these claims apply to any sign-in, including a user's initial sign-in", and that Cognito adds them "from any sign-in entry point". `auth_time` is in both tokens, and "Refreshing a token doesn't reset the `auth_time` claim."

**The levels** (fixed; only their URI names can be changed):

| Level | Default `acr` | Satisfied by |
| --- | --- | --- |
| 1 | `urn:cognito:loa:1` | Password only |
| 2 | `urn:cognito:loa:2` | One SMS or email one-time password ("Level 2 doesn't include passkeys") |
| 3 | `urn:cognito:loa:3` | A passkey (platform or roaming) on its own; **or** a password with an SMS code; **or** a password with an email code |
| 4 | `urn:cognito:loa:4` | A password with a TOTP from an authenticator app |

**The `amr` values:**
- `pwd`: password, including SRP.
- `otp`: TOTP.
- `sms`: SMS code.
- `email_otp`: email code.
- **`swk`**: "Passkey with a platform authenticator… for example a passkey secured by a device biometric".
- **`hwk`**: "Passkey with a roaming authenticator… for example a security key".
- `mfa`: "two or more distinct factors".
- `fed`: a federated user whose provider returned no recognised values.

**What follows for the gateway:**
- **`acr` alone does not prove a passkey.** `loa:3` can come from password plus an SMS or email code. `loa:4` is password plus TOTP, which has no passkey and is not phishing-resistant, yet ranks above it.
- **`amr` does prove one.** A token whose `amr` contains `swk` or `hwk` records a completed passkey ceremony. The gateway should accept either value. Cognito enforces no attestation, and the docs do not say how it tells platform from roaming, so the split is not one to build policy on.
- **The token is reliable evidence.** It is Cognito's own, signed, and the trigger cannot alter these claims (section 4).

**Where the docs are silent:**
- **No example token from a passkey sign-in.** The only `amr` example is `["pwd","otp","mfa"]`. That a passkey sign-in yields `"acr":"urn:cognito:loa:3","amr":["swk"]` (or `["hwk"]`) is inferred from the two tables, not shown.
- **Whether `amr` records user verification.** No value means "user verified". `user_verification = "required"` on the pool is the only control, and the token does not show it.
- **Whether a passkey with user verification adds `mfa`.** The docs say such a passkey "can satisfy MFA requirements when you set `FactorConfiguration` to `MULTI_FACTOR_WITH_USER_VERIFICATION`". They do not say whether `amr` then also carries `mfa`.
- **The access-token page** lists no `acr` or `amr` in its claim list or example. The step-up page, the feature-plan table ("access, ID, and refresh tokens") and the pre-token-generation table ("ID, Access") all say both tokens carry them.
- **A silent hop for a second client.** Nothing says what `acr`/`amr` a promptless (`prompt=none`) authorization for another client carries inside the one-hour managed-login session. That is the fragment chain's case (F-40, `contracts/identity-provider-contract.md`). In particular, nothing says whether it inherits the first sign-in's `swk`.
- **Rollout.** Every ACR/AMR page carries the rollout note. Whether the cell's pool has the feature today is unknown until a deployed sign-in shows a decoded token.

**Classic hosted UI.** On the classic hosted UI, "Amazon Cognito silently ignores the `acr_values` and `max_age` parameters", and local users get "`acr` is level 1… even if the user completed MFA". The cell's domain uses `managed_login_version = 2`, so this does not apply. A profile check could still refuse a provider configured with the classic UI.

## 3. `acr_values` and `claims` at the authorize endpoint; per-client enforcement

**`acr_values` and `max_age` are accepted** on `/oauth2/authorize` and `/login`, in managed login only:
- `acr_values` is "a space-separated, URL-encoded list of target ACR authentication level URIs, from highest to lowest. Amazon Cognito evaluates the list from left to right, enforces the first valid level that the user can satisfy, and ignores values that it doesn't recognize… Requires the Essentials or Plus feature plan."
- `max_age`: "If the current time minus `auth_time` is greater than `max_age`, the user must authenticate again from scratch."

**`acr_values` is silently ignored in three cases:**
- On a plan below Essentials: "The managed login authorize endpoint silently ignores `acr_values` and proceeds with normal authentication, without an error. The API returns a `FeatureUnavailableInTierException`."
- On the classic hosted UI.
- For an unrecognised value.

**A level the user cannot satisfy.** AWS documents this for the API flow only: "If the user has no factors configured to meet any requested target level, Amazon Cognito returns an error. Step-up authentication doesn't prompt the user to set up new factors." The managed-login pages say nothing about this case, for example a user with no passkey asked for `loa:3` in a pool with no SMS or email factor. Whether managed login shows an error, falls back to a password sign-in at level 1, or returns an OAuth error to `redirect_uri` is **unknown**.

**There is no `claims` parameter.** The authorize page lists these parameters and no others: `response_type`, `client_id`, `redirect_uri`, `state`, `identity_provider`, `idp_identifier`, `scope`, `code_challenge_method`, `code_challenge`, `nonce`, `lang`, `login_hint`, `prompt`, `resource`, `acr_values` and `max_age`. The federation-endpoints page does not show the discovery document's contents, so whether it advertises `acr_values_supported` or `claims_parameter_supported` was not checked. It would take fetching a live pool's `/.well-known/openid-configuration`, which this work did not do.

**Conclusion: the gateway asks and checks.** Sending `acr_values=urn:cognito:loa:3` asks Cognito to run a level-3 sign-in. In a pool whose only first factors are `PASSWORD` and `WEB_AUTHN`, with MFA off and no SMS or email factor (the cell), level 3 can only be met with a passkey. That is a property of one pool's configuration, not a guarantee. The gateway's own check, on the `amr` of the ID token it received, is what holds. AWS puts it the same way: "After Amazon Cognito returns tokens, your application must verify that the `acr` claim matches the level that the operation requires before it grants access… Enforcing that an operation requires a given level is the responsibility of your application." (Your responsibilities for step-up authentication.)

**No per-client setting exists:**
- First factors are pool-wide (`SignInPolicy`).
- The feature plan is pool-wide ("You can't apply separate feature plans to app clients within a user pool").
- `CreateUserPoolClient` has no parameter for first factors, a minimum or default ACR, or a sign-in policy. `ExplicitAuthFlows`' `ALLOW_USER_AUTH` "covers username-password, secure remote password (SRP), passwordless, and passkey authentication" together.

A client can therefore *offer* passkeys but cannot *require* them. Per-app enforcement has to come from the gateway sending `acr_values` and checking `amr`. That fits the map's decision that the requirement is stated per app entry.

**Where `acr_values` would go in the gateway.** Today the Cognito profile shapes the authorize request in `CognitoIdpProfile.Configure` and its redirect hook (`src/Platform.Identity/IdpProfiles.cs`, the `prompt=none` silent hop). The level URI (`urn:cognito:loa:3`) and the `amr` values (`swk`, `hwk`) are specific to Cognito, so they are profile data, chosen per issuer (ADR-0011). Whether the app entry states one abstract requirement that the profile translates is a decision for the configuration-shape ticket, not this one.

## 4. The pre-token-generation trigger, and whether its claim is evidence

The trigger "can add, remove, and modify some claims". Its reference table marks `acr`, `amr` and `auth_time` as **can't add, can't modify, can't suppress**, in both the ID and access tokens. The step-up page repeats it: "You can't customize, override, add to, or suppress these claims with a pre token generation Lambda trigger or any other Lambda trigger."

The trigger's documented request carries:
- `userAttributes`;
- `groupConfiguration`;
- `clientMetadata`;
- `scopes` (in versions 2 and 3);
- the common `triggerSource` (`TokenGeneration_HostedAuth`, `TokenGeneration_Authentication`, `TokenGeneration_RefreshTokens` and others) and `callerContext.clientId`.

No field names the authentication method or the factors completed. A trigger therefore cannot learn from its input that a passkey was used. Any "passkey" claim it adds would be a guess or an assertion from outside Cognito. The gateway should **not** treat a trigger-added claim as evidence of a passkey.

A trigger is also unnecessary: Cognito already writes `amr` itself.

Of the alternatives the ticket names:
- (a) A trigger claim is not trustworthy evidence, and is not needed.
- (b) A per-client pool setting does not exist.
- (c) "Nothing" is not the answer: `amr` is the evidence, provided the feature has reached the pool.

## 5. What the cell's pool would change

Today, at origin/main:
- `infra/modules/idp-cognito/main.tf` creates one `ESSENTIALS` pool with `mfa_configuration = "OFF"`, admin-only users (`allow_admin_create_user_only = true`), admin-only recovery and a password policy.
- It has no `sign_in_policy` and no `web_authn_configuration`.
- The domain is a prefix domain with `managed_login_version = 2`.
- `infra/envs/poc/apps/main.tf` creates every app client and fragment client with `explicit_auth_flows = ["ALLOW_USER_SRP_AUTH"]`.

These are facts for the Cognito cell proof, which stays in the map's fog. Nothing here decides it.

| Where | Change | Why |
| --- | --- | --- |
| `infra/modules/idp-cognito` (pool) | `sign_in_policy { allowed_first_auth_factors = ["PASSWORD", "WEB_AUTHN"] }` | Passkeys are a choice-based first factor. `WEB_AUTHN` cannot stand alone, and the test users need `PASSWORD` to sign in before they register a passkey. |
| `infra/modules/idp-cognito` (pool) | `web_authn_configuration { user_verification = "required" }`, with `relying_party_id` left to default or set to the prefix-domain FQDN | Without `required`, a passkey without user verification succeeds. The relying party ID becomes the prefix domain. A new domain prefix means registering every passkey again. |
| `infra/modules/idp-cognito` (pool) | No tier change. No `AcrConfiguration`, which Terraform could not set anyway. | Already `ESSENTIALS`. The default `urn:cognito:loa:N` names are fine. |
| `infra/envs/poc/apps` (clients) | `ALLOW_USER_AUTH` added to the `explicit_auth_flows` of the client whose app requires a passkey. Leaving out `ALLOW_REFRESH_TOKEN_AUTH` still holds (#332 D1). | Managed login offers the passkey choice only to a client with choice-based sign-in. |
| Test users | Each passkey user signs in with its password, then registers at `/passkeys/add?client_id=…&redirect_uri=…`. | Cognito does not prompt users created by an administrator to register. Registration needs a signed-in session. A deployed test would drive both ceremonies with a virtual authenticator in the sitting browser (#1020). |
| MFA | Leave `mfa_configuration = "OFF"`. | With no SMS, email or TOTP factor in the pool, level 3 is reachable only by passkey. That makes `acr_values=…loa:3` steer toward a passkey in the cell, though the gateway's `amr` check is still what decides. |
| Cost | None. | Essentials' 10,000 free MAUs. Passkeys and `acr_values` are both included in Essentials. |

**What the cell proof must observe, because nothing here was executed:**
1. A decoded ID token from a passkey sign-in carries `amr` containing `swk` or `hwk` (a virtual authenticator may report either), and `acr` = `urn:cognito:loa:3`.
2. A password sign-in to the same client carries `amr` = `["pwd"]`, which the gateway refuses.
3. What managed login does with `acr_values=urn:cognito:loa:3` for a user with no passkey.
4. What a `prompt=none` hop for a second client carries inside the managed-login hour.

If (1) fails because the ACR/AMR rollout has not reached the pool's Region, the map's "Provisional" note applies and the evidence-rule ticket reopens the scope with Adam.

## What was executed and what was only read

**Executed:**
- `git fetch origin` and `git show origin/main:…` to read this repository at origin/main.
- `curl` of the raw `terraform-provider-aws` source, with `grep` (results quoted above).

Nothing was executed against AWS. No pool was created, no token issued or decoded, and no discovery document fetched. No credentials were present, and the aws-mcp server failed to connect.

**Read only, all on 2026-12-17:**

| Source | URL or path |
| --- | --- |
| Cognito, Authentication flows (passkey section) | https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-authentication-flow-methods.html |
| Cognito, Authentication levels with ACR and AMR claims | https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-step-up-authentication.html |
| Cognito, Understanding the identity (ID) token | https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-id-token.html |
| Cognito, Understanding the access token | https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html |
| Cognito, The redirect and authorization endpoint | https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html |
| Cognito, The managed login sign-in endpoint `/login` | https://docs.aws.amazon.com/cognito/latest/developerguide/login-endpoint.html |
| Cognito, Manage authentication methods in AWS SDKs (choice-based; step-up with `USER_AUTH`) | https://docs.aws.amazon.com/cognito/latest/developerguide/authentication-flows-selection-sdk.html |
| Cognito, Configure authentication methods for managed login | https://docs.aws.amazon.com/cognito/latest/developerguide/authentication-flows-selection-managedlogin.html |
| Cognito, Common scenarios (step-up) | https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-scenarios.html |
| Cognito, User pool feature plans | https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-sign-in-feature-plans.html |
| Cognito, Pre token generation Lambda trigger | https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html |
| Cognito, Identity provider and relying party endpoints | https://docs.aws.amazon.com/cognito/latest/developerguide/federation-endpoints.html |
| Cognito API Reference, CreateUserPoolClient | https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_CreateUserPoolClient.html |
| Amazon Cognito pricing | https://aws.amazon.com/cognito/pricing/ |
| terraform-provider-aws, `aws_cognito_user_pool` docs (main) | https://github.com/hashicorp/terraform-provider-aws/blob/main/website/docs/r/cognito_user_pool.html.markdown |
| terraform-provider-aws, `internal/service/cognitoidp/user_pool.go` at `v6.68.0` and `main` | https://github.com/hashicorp/terraform-provider-aws/blob/v6.68.0/internal/service/cognitoidp/user_pool.go |
| terraform-provider-aws, `internal/service/cognitoidp/user_pool_client.go` at `v6.68.0` | https://github.com/hashicorp/terraform-provider-aws/blob/v6.68.0/internal/service/cognitoidp/user_pool_client.go |
| This repository at origin/main | `infra/modules/idp-cognito/main.tf`, `versions.tf`, `.terraform.lock.hcl`; `infra/envs/poc/apps/main.tf`; `src/Platform.Abstractions/IIdpProfile.cs`; `src/Platform.Identity/IdpProfiles.cs`; `contracts/identity-provider-contract.md`; `contracts/test-ids.md` (F-40) |

**Not read:**
- An AWS re:Post question titled "Cognito ACR/AMR: AcrConfiguration accepted but never returned, tokens have no acr/amr" turned up in a search, but the page returned HTTP 403. It is not relied on here. Its title is consistent with the rollout caveat in answer 2.
