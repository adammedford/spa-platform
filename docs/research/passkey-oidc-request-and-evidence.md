# Passkey sign-in: what an OIDC client can request and check, and where the gateway can refuse

- **Ticket:** #1835, "Passkey sign-in: what OIDC lets a client request and check to know a sign-in was phishing-resistant, and where the gateway's handler can refuse it". Map: #1834.
- **Date:** 2026-12-17
- **Branch:** `research/passkey-oidc-request-and-evidence`, cut from origin/main at `701379e6`. Pushed, never merged.
- **Method:** I read the specifications (OpenID Connect Core 1.0; the unmet_authentication_requirements error spec; OpenID Connect EAP ACR Values 1.0; RFC 8176 and the IANA AMR registry; NIST SP 800-63B-4 and 800-63C-4). I read the vendor documentation for Amazon Cognito, Okta and Microsoft Entra. I read library source on GitHub: ASP.NET Core `v10.0.0` and `v10.0.12` (the pinned version, whose two handler files are byte-identical to `v10.0.0`), Microsoft.IdentityModel `8.19.2` and Duende.AccessTokenManagement `atm-4.2.0`. I read this repository at origin/main.
  **Not done:**
  - Nothing was executed against a provider. There are no AWS credentials in this shell, so the Cognito behaviour below is AWS's documentation, not an observation from the cell.
  - No test was run. Nothing was built.
  - The REFEDS profiles were not read.
  - SP 800-63C-4 was read only up to its section 3, so its assertion-contents sections are unread.
  - No PingFederate documentation was read, and no PingFederate behaviour is recorded (#1269).

## Answer in brief

1. **Asking.**
   - **`acr_values` is a voluntary request.** OIDC Core 3.1.2.1: "The acr Claim is requested as a Voluntary Claim by this parameter." A provider may ignore it.
   - **Only an essential `acr`, sent in the `claims` request parameter, obliges the provider.** It must then match a requested value, or "treat that outcome as a failed authentication attempt" (Core 5.5.1.1). That holds only where "the implementation supports the claims parameter".
   - **Cognito documents `acr_values` and `max_age`, and no `claims` parameter.** It treats `acr_values` as an ordered preference list. It "enforces the first valid level that the user can satisfy, and ignores values that it doesn't recognize". It silently ignores the parameter on the Lite plan and on the classic hosted UI.
   - **Okta** documents `acr_values`, including `phr`.
   - **Consequence: a request is never proof.** On Cognito, the gateway's own check of the token is the only enforcement.
2. **Proving.**
   - **The standard phishing-resistance value is `acr` = `phr`** ("phishing-resistant"), or `phrh` (phishing-resistant and hardware-protected). Both are defined by OpenID Connect EAP ACR Values 1.0, a final specification.
   - **RFC 8176 has no passkey or phishing-resistance `amr` value.** A passkey maps to `hwk` or `swk` (proof of possession of a hardware-secured or software-secured key), or to `pop` (from EAP), possibly with `user`, `pin` or a biometric, and `mfa`. RFC 8176 section 3 calls reliance on `amr` "more brittle than using acr".
   - **NIST SP 800-63B-4 names WebAuthn as phishing-resistant.** Under it, verifier name binding qualifies. Syncable passkeys stop at AAL2. It defines no `acr` URI.
   - **Cognito's `acr` cannot prove a passkey:**
     - Level 3 (`urn:cognito:loa:3`) is met by a passkey, and equally by a password plus an SMS or email code.
     - Level 4 is a password plus TOTP. That is phishable, yet it ranks higher.
     - The evidence Cognito gives is `amr` containing `swk` (a platform passkey) or `hwk` (a roaming authenticator).
     - Cognito documents this feature as "rolling out gradually". It needs managed login.
3. **Falling short.**
   - **The error is `unmet_authentication_requirements`**, from the OpenID Connect Core Error Code unmet_authentication_requirements specification. It comes back as an authorization error response on the redirect URI. It is mandatory only for an unmet essential `acr`.
   - **Okta documents returning it.**
   - **Cognito documents no error.** It falls back down the list, or ignores the parameter.
   - **In the gateway this error needs no new code.** The handler turns any `error` other than `access_denied` into a failure that carries `Data["error"]`. The failure reaches `OnRemoteFailure`, which serves the constant failure page with 400 under `auth.callback`.
4. **Where the gateway requests it.**
   - **The parameter is set on `RedirectContext.ProtocolMessage.AcrValues`** (or with `SetParameter("claims", …)`) in `OnRedirectToIdentityProvider`, or through `OpenIdConnectOptions.AdditionalAuthorizationParameters`.
   - **A pushed authorization request carries it too.** The handler builds the request after that event.
   - **Two seams can set it:**
     - The profile's `Configure` (`IIdpProfile`, which receives the `AppDefinition`).
     - `AuthenticationEvents.Apply`, which wraps the profile.
   - **`max_age` is `OpenIdConnectOptions.MaxAge`.**
5. **Where it can refuse.**
   - **`OnTokenValidated` is the first point where the validated id_token's claims exist.** It runs before `SaveTokens`, before the ticket is built and before any cookie or session-store write.
   - **A failure there reaches `OnRemoteFailure`, so the existing failure page applies.**
   - **`OnTicketReceived` is too late, for two reasons:**
     - The gateway's own handler there trims the principal to `sub`, `name` and `email`, so `acr` and `amr` are already gone.
     - `context.Fail` in `OnTicketReceived` does not stop the sign-in. `RemoteAuthenticationHandler` checks only `Handled` and `Skipped` before `SignInAsync`.
   - **A check in `OnTokenValidated` must run after the protocol validation.** On the Cognito (Basic) path, `CodeExchange` runs that validation inside its own `OnTokenValidated` wrapper before it calls the previous handler.
   - **No pipeline stage moves.** The refusal happens inside stage 7, `UseAuthentication`.
6. **Refresh.**
   - **No refresh changes the session's claims.** The gateway calls Duende's `IOpenIdConnectUserTokenEndpoint.RefreshAccessTokenAsync` directly, and its `TokenSet.Apply` writes only tokens into the ticket's properties. It replaces the stored `id_token` string when the response has one, with no validation.
   - **Duende.AccessTokenManagement 4.2.0 does not parse the refreshed id_token into claims.** Its own token store, which the gateway does not use, re-signs the same principal.
   - **The proof is therefore checked once, at sign-in, and never revisited**, which matches "sign-in only".
   - **The specs agree.** OIDC Core 12.2 is silent on `acr` and `amr` at refresh, and says that `auth_time` stays the original authentication's. Cognito says refresh preserves `acr`, `amr` and `auth_time`.
7. **`fixtures/TestIdp` today.**
   - **It emits `auth_time` but no `acr` and no `amr`.** It reads only `prompt` and `nonce` among the optional authorize parameters. It ignores `acr_values` and `claims`.
   - **It sets `auth_time` to the time of issue on every token, refresh included.** OIDC Core 12.2 forbids that. It matters only if the spec ever reads a refreshed `auth_time`.
   - **The hermetic proof needs TestIdp to learn `acr_values`/`amr`, and a way to return `unmet_authentication_requirements`.**

## 1. What a client can ask for

**OpenID Connect Core 1.0** (read 2026-12-17):

- **`acr_values` (3.1.2.1)** is a "Space-separated string that specifies the acr values that the Authorization Server is being requested to use for processing this Authentication Request, with the values appearing in order of preference … The acr Claim is requested as a Voluntary Claim by this parameter."
- **An essential `acr`, through the `claims` request parameter (5.5, 5.5.1.1):** "If … the implementation supports the claims parameter, the Authorization Server MUST return an acr Claim Value that matches one of the requested values. The Authorization Server MAY ask the End-User to re-authenticate with additional factors to meet this requirement. If this is an Essential Claim and the requirement cannot be met, then the Authorization Server MUST treat that outcome as a failed authentication attempt." The request has the shape `claims={"id_token":{"acr":{"essential":true,"values":["phr"]}}}`.
- **`max_age` (3.1.2.1):** with it, "the ID Token returned MUST include an auth_time Claim Value". `auth_time` is then REQUIRED (section 2).

So the only *binding* request is an essential `acr` in `claims`, and only at a provider that supports `claims` (discovery advertises it as `claims_parameter_supported`, and `acr_values_supported` lists the values). This repository records neither discovery field for any provider (`git grep` at origin/main finds no hit).

**Provider by provider** (documentation only):

| Provider | `acr_values` | `claims` with essential `acr` | Phishing-resistant value |
| --- | --- | --- | --- |
| Amazon Cognito | Yes, on managed login's `/oauth2/authorize` and `/login`. It needs the Essentials or Plus plan. It is "evaluate[d] … left to right, enforces the first valid level that the user can satisfy, and ignores values that it doesn't recognize". The Lite plan and the classic hosted UI ignore it silently, "without an error". | Not documented | None. The levels are `urn:cognito:loa:1` to `loa:4` (renamable through `AcrConfiguration`), and none of them means "passkey" (section 2). |
| Okta (Identity Engine) | Yes. "Any unsupported `acr_values` sent in the authorize request are ignored." | Not documented on the step-up page | `phr`: "Currently, only Passkey (FIDO2 WebAuthn) satisfies this requirement". `phrh` is met by Okta Verify. |
| Microsoft Entra ID | Not read in depth. The ID token claims reference (updated 2026-12-05) lists neither `acr` nor `amr`. Entra's mechanism is Conditional Access authentication strengths and authentication context. | Not read | Not established here |
| PingFederate | Not read, and out of this effort's proof set (#1269) | | |

## 2. What a token can prove

**`acr` and `amr`.** OIDC Core section 2 defines `acr` as a string naming the Authentication Context Class, and `amr` as "JSON array of strings that are identifiers for authentication methods used in the authentication". RFC 8176 section 3: "The 'acr' claim in the reply states that the business rules for the class were satisfied -- not how they were satisfied … [amr] tends to be more brittle than using 'acr'". RFC 8176 defines `amr` values; those values do not say whether the method was phishing-resistant.

**Registered `amr` values** (the IANA "Authentication Method Reference Values" registry, last updated 2024-10-04): `face`, `fpt`, `geo`, `hwk`, `iris`, `kba`, `mca`, `mfa`, `otp`, `pin`, `pop` (EAP ACR Values), `pwd`, `rba`, `retina`, `sc`, `sms`, `swk`, `tel`, `user`, `vbm`, `wia`. None names a passkey, FIDO or phishing resistance. RFC 8176 section 2:

- **`hwk`:** "Proof-of-Possession (PoP) of a hardware-secured key"
- **`swk`:** "Proof-of-Possession (PoP) of a software-secured key"
- **`user`:** "User presence test", citing WebAuthn
- **`pin`:** a PIN "that a user enters to unlock a key on the device"
- **`mfa`:** "When this is present, specific authentication methods used may also be included"

A passkey sign-in therefore maps to some combination of `hwk`, `swk` or `pop`, with `user`, `pin` or `fpt`/`face`, and often `mfa`. That is a convention, not a rule. A provider that also offers smart cards or another key-based method emits `hwk` or `sc` for them too, so `amr` alone shows that a key was possessed, not that the login was phishing-resistant.

**The registered `acr` for phishing resistance.** OpenID Connect EAP ACR Values 1.0 (final, 2025-06-15 per the page) defines:

- **`phr`:** an authentication where "a party potentially under the control of the Relying Party cannot gain sufficient information to be able to successfully authenticate to the End User's OpenID Provider as if that party were the End User".
- **`phrh`:** `phr` with the information "held in a hardware-protected device or component".

The same document registers `amr` `pop`. It defines no new request mechanism (it uses `acr_values`) and no error. It tells the RP to check that the returned `acr` is one it asked for.

**NIST SP 800-63-4** (800-63B-4 read from pages.nist.gov, page dated 2025-08-26):

- **Phishing resistance (3.2.5)** is "the ability of the authentication protocol to prevent the disclosure of authentication secrets and valid authenticator outputs to an impostor verifier". Channel binding and verifier name binding both qualify. WebAuthn is the example of verifier name binding. Manual entry of an authenticator output (OTP, out-of-band) does not qualify.
- **AAL2:** verifiers "SHALL offer at least one phishing-resistant authentication option".
- **AAL3:** phishing resistance and a non-exportable key are required. "Syncable authenticators SHALL NOT be used at AAL3", so a synced passkey reaches AAL2 at most.
- **800-63C-4 (2.5):** "The IdP SHALL always indicate the resulting xAL in the assertion, even if the request has not been met", by assertion or trust agreement. The part read defines no `acr` URI.
- **No NIST-registered `acr` URI was found.** `phr` is the interoperable value for "phishing-resistant"; "AAL2" is not a token value.

**Cognito, from its documentation** ("Authentication levels with ACR and AMR claims", read 2026-12-17):

- **Levels.** `acr` is the highest level the completed factors fully satisfy:

  | Level | Factors |
  | --- | --- |
  | 1 | Password only |
  | 2 | A single SMS or email one-time password ("Level 2 doesn't include passkeys") |
  | 3 | "A passkey (platform or roaming) on its own; or a password with an SMS one-time code; or a password with an email one-time code" |
  | 4 | "A password with a time-based one-time password (TOTP)" |

  So **`acr` = level 3 does not mean passkey**, and **level 4 is not phishing-resistant**. A rule of the form "`acr` at or above N" is wrong for this purpose.
- **`amr` values:** `pwd`, `otp`, `sms`, `email_otp`, `swk` ("Passkey with a platform authenticator"), `hwk` ("Passkey with a roaming authenticator"), `mfa` (two or more distinct factors), and `fed`. Cognito's `swk`/`hwk` split follows the authenticator's attachment, not where the key is stored: a platform passkey kept in a TPM or Secure Enclave is still labelled `swk`. **The evidence a client can check is `amr` ∩ {`swk`, `hwk`} ≠ ∅.**
- **Where the claims appear.** `acr` and `amr` are in both the ID and access tokens, "from any sign-in entry point". Only *requesting* a level needs the Essentials or Plus plan.
- **What depends on managed login.** On the classic hosted UI a local user gets level 1 "even if the user completed MFA".
- **The claims cannot be changed.** They "can't be modified by a pre token generation Lambda trigger".
- **Federated users** get `acr`/`amr` from the upstream IdP through `AcrMapping`, or `fed`.
- **Caveat.** Every page carries "rolling out gradually. This feature might not yet be available to your user pool." Whether the cell's pool emits these claims is unobserved.

**`auth_time` and `max_age`.** Core 3.1.3.7 step 13 leaves the check to the client ("request re-authentication if it determines too much time has elapsed"). In Microsoft.IdentityModel 8.19.2, `OpenIdConnectProtocolValidator` has `RequireAcr`, `RequireAmr` and `RequireAuthTime`, all false by default. They check only that a claim is present (lines 376 to 382), never its value. Nothing in the stack compares `auth_time` with `max_age`. That is not needed for a sign-in-only check, since the sign-in has just happened.

## 3. When the provider cannot meet the request

- **The error.** The OpenID Connect Core Error Code unmet_authentication_requirements specification (dated June 2019 and marked Standards Track in its own header; whether it is final is not stated there) says: "The Authorization Server is unable to meet the requirements of the Relying Party for the authentication of the End-User. This error code SHALL be used if the Relying Party wants the OP to conform to a certain Authentication Context Class Reference value using an essential claim acr claim … and the OP is unable to meet this requirement and MAY be used in other cases".
- **How it is delivered.** It is "an OAuth 2.0 Authorization Error Response message returned from the OP's Authorization Endpoint", so the browser comes back to the redirect URI (`/signin-oidc`) with `error=unmet_authentication_requirements&state=…`.
- **Okta** documents returning it.
- **Cognito** documents no error for an unmet level. It "enforces the first valid level that the user can satisfy", ignores unknown values, and ignores `acr_values` outright on Lite or the classic hosted UI. What it does when the user can meet no listed level is not documented, and was not observed here.

**Where the gateway sees it.** At ASP.NET Core `v10.0.0`/`v10.0.12`, `OpenIdConnectHandler.HandleRemoteAuthenticateAsync` special-cases only `access_denied` (line 736). Every other `error` becomes `HandleRequestResult.Fail(CreateOpenIdConnectProtocolException(...), properties)` (line 745). The exception's `Data["error"]` holds the code (line 1529). `RemoteAuthenticationHandler.HandleRequestAsync` raises `RemoteFailure` (line 120). The gateway's `AuthenticationEvents` `OnRemoteFailure` serves `FailurePage` with 400 and notes `auth.callback`. A fragment's `OnRemoteFailure` (`FragmentEvents.cs`) reads `ErrorOf(context.Failure)`. Its `Definitive` set is `invalid_client`, `unauthorized_client`, `invalid_scope` and `invalid_grant`, so `unmet_authentication_requirements` on a fragment hop would currently read as "go on, loginRequired", not as a definitive refusal. Whether the requirement applies to fragment hops at all is a decision for the map.

## 4. Where the gateway asks: the request side

- **Where a parameter can be set.** `OpenIdConnectHandler.HandleChallengeAsyncInternal` builds the message, adds `max_age` from `properties` or `Options.MaxAge` (lines 427 to 432), and adds `Options.AdditionalAuthorizationParameters` (line 453). It then raises `RedirectToIdentityProvider` with `ProtocolMessage` (line 463). Pushed authorization comes after the event (line 488 on), so anything set in the event also reaches a PAR push. `OpenIdConnectMessage.AcrValues` is a typed property (IdentityModel 8.19.2, line 222). `claims` would go in through `SetParameter("claims", json)`.
- **Who wraps the event, in order.** `OidcOptionsSetup.Configure` calls `profile.Configure(options, app, issuer)`, then `CodeExchange.Apply`, then `AuthenticationEvents.Apply`, then `FragmentEvents.Apply*`. The profiles' `SilentHops.Apply` already wraps `OnRedirectToIdentityProvider` to add `prompt=none` on chain hops. `AuthenticationEvents.Apply` wraps it again: a non-navigation gets 401, otherwise it calls the profile's.
- **The two seams, which are the map's decision:**
  - **A profile hook.** `IIdpProfile.Configure` receives the `AppDefinition` and so could read a per-entry requirement. This fits "the provider decides how to ask": Cognito's level URIs, `phr` for a standard provider.
  - **The gateway's own event.** That fits "every provider is asked the same way".

  Both seams already exist, so the request needs no new pipeline entry point.
- **Cognito and the request.** `acr_values` cannot *demand* a passkey there (section 1). What makes a passkey the only possible sign-in is pool or app-client configuration. That belongs to the Cognito research.

## 5. Where the gateway can refuse: the first point before a session is written

These are the callback events, in order, for this repository's code flow (response mode `query`, `GetClaimsFromUserInfoEndpoint` false; ASP.NET Core `v10.0.12`, which is identical to `v10.0.0` in both handler files):

| # | Event | What exists | Effect of a refusal here |
| --- | --- | --- | --- |
| 1 | `MessageReceived` | the authorization response, including any `error` | |
| 2 | `AuthorizationCodeReceived` | the code. `CodeExchange` redeems it here for Basic-auth issuers. | |
| 3 | `TokenResponseReceived` | the raw token response | |
| 4 | **`TokenValidated`** (line 866) | the validated id_token (`context.SecurityToken`) and its principal (`context.Principal`), with `acr`/`amr`/`auth_time` under their own names, because `MapInboundClaims = false` | **The first refusal point.** A `Result` returns at once (line 867). A failure goes to `RemoteFailure`, then the gateway's failure page with 400 `auth.callback`. `SaveTokens` (line 903), the ticket and the sign-in never happen. |
| 5 | `TicketReceived` (`RemoteAuthenticationHandler` line 156) | the ticket | **Too late, for two reasons.** The gateway's handler (`AuthenticationEvents.Apply`) replaces the principal with `Trimmed(...)`, keeping only `sub`, `name` and `email`. And the handler checks only `Result.Handled`/`Skipped` (lines 158 to 169) before `SignInAsync` (line 172), so **`context.Fail` here does not stop the sign-in**. A refusal here would have to write its own response and call `HandleResponse`. `FragmentEvents.ApplyShell` already signs in inside this event. |
| 6 | `SignInAsync` | the cookie handler, then the ticket store, then the session-store write | the session exists |

**Two ordering facts for a check in `OnTokenValidated`:**

- **The protocol validation runs at different points on the two credential paths.**
  - On the PostBody (standard) path, the handler runs `ProtocolValidator.ValidateTokenResponse` *after* the event returns (lines 889 to 897).
  - On the Basic (Cognito) path, `CodeExchange.Apply` wraps `OnTokenValidated` and runs that validation itself *before* calling the previous handler.

  `AuthenticationEvents.Apply` runs after `CodeExchange.Apply`, so a check it adds is the outermost wrapper. It must call the previous handler first, or the claim check runs on a token that has not yet passed protocol validation on the Cognito path. On the standard path the claim check runs before `ValidateTokenResponse` whatever the wrapping. The signature, issuer, audience, lifetime and nonce checks already ran in `ValidateToken`, before the event.
- **How the refusal fails matters for fragments.** `CodeExchange.cs`'s own comment says `context.Fail` "would drop" the login's properties, which the fragment chain reads to go on after a refused hop. A thrown exception keeps them, because the handler's catch fails with `properties`. For the shell's callback the properties are not needed, since the failure page is constant.

**The pipeline contract** (`contracts/pipeline.md`) is unaffected. The OpenID Connect callback "is handled here", at stage 7 (`UseRouting`, then `UseAuthentication`). The refusal lives inside workstream 3's OpenID Connect scheme. No entry point is added and no stage moves. Whether the refusal gets its own rule id or reuses `auth.callback` is a contract question (`contracts/request-gate.md` → Rule ids), not answered here.

## 6. Refresh: does anything replace the id_token's claims?

- **The pin** is `Duende.AccessTokenManagement.OpenIdConnect` 4.2.0 (`Directory.Packages.props`, check A-04).
- **The gateway does not use the library's token store.** `git grep` finds no `IUserTokenStore` or `TransformPrincipalAfterRefreshAsync` in `src`. `AccessTokenSource.CallProviderAsync` calls `IOpenIdConnectUserTokenEndpoint.RefreshAccessTokenAsync` directly, through `ProfileTokenEndpoints`.
- **The library does not turn the refreshed id_token into claims.** In `OpenIdConnectUserTokenEndpoint` (tag `atm-4.2.0`), the result's `IdentityToken` is `IdentityToken.ParseOrDefault(response.IdentityToken)`, the string wrapped, not validated. It keeps the presented refresh token when the response has none.
- **The gateway writes tokens only.** `TokenSet.ShellSet.Apply` writes the access token and `expires_at`, the rotated refresh token if any, and the new `id_token` string if any, into `AuthenticationProperties` through `StoreTokens`. It never touches the principal. `FragmentSet.Apply` keeps no id_token at all.
- **The library's own store also keeps the principal.** For completeness: `AuthenticationSessionUserAccessTokenStore.StoreTokenAsync`, unused here, re-signs in with the *same* principal, unless an optional `TransformPrincipalAfterRefreshAsync` is registered.
- **Conclusion.** No refresh path re-reads or replaces the session's claims. A passkey check made at sign-in is never revisited, and no refresh can quietly upgrade or downgrade a session. The stored `id_token` string after a refresh is unvalidated, so nothing should read `acr`/`amr` from it later.
- **The specs.** Core 12.2 requires `iss`, `sub` and `aud` to match, and "if the ID Token contains an auth_time Claim, its value MUST represent the time of the original authentication". It says nothing about `acr`/`amr`. Cognito: "When a user refreshes their tokens, Amazon Cognito sets the same `acr` and `amr` values on the new access and ID tokens" and "Refreshing a token doesn't reset the `auth_time` claim."

## 7. `fixtures/TestIdp` as it stands

- **Claims.** `TestIdentityProvider.cs` (origin/main) issues an id_token with `sub`, `name`, `email`, `token_use`, `auth_time`, `at_hash`, `jti` and `nonce`. There is no `acr` and no `amr`.
- **Parameters.** Among the optional authorize parameters it reads only `prompt` (`none` gives `login_required`) and `nonce`. `acr_values`, `claims` and `max_age` are ignored.
- **`auth_time` is set to `now` at every issue, the refresh grant included.** OIDC Core 12.2 forbids that. It is harmless while the gateway reads `auth_time` only at sign-in.
- **What the hermetic proof needs.** TestIdp must emit `acr`/`amr` for a "passkey" sign-in and for a weaker one, and be able to answer `error=unmet_authentication_requirements`. How it simulates the passkey (a flag, a test user, a fault) is the TestIdp decision ticket's.

## What was executed and what was only read

**Executed** (locally, 2026-12-17):

- `git fetch`, `git show` and `git grep` against origin/main `701379e6`, for the repository facts in sections 4 to 7.
- `curl` of library source from GitHub, and `diff` of ASP.NET Core `v10.0.0` against `v10.0.12` for `OpenIdConnectHandler.cs` and `RemoteAuthenticationHandler.cs` (no differences).
- `curl` and a text extraction of the OIDC Core, unmet-requirements and RFC 8176 texts, so that the quoted sentences are exact.

No test or build was run. No provider was called. No AWS call was made.

**Read only** (all on 2026-12-17):

- OpenID Connect Core 1.0 incorporating errata set 2: https://openid.net/specs/openid-connect-core-1_0.html (sections 2, 3.1.2.1, 3.1.3.7, 5.5.1.1, 12.2)
- OpenID Connect Core Error Code unmet_authentication_requirements: https://openid.net/specs/openid-connect-unmet-authentication-requirements-1_0.html
- OpenID Connect EAP ACR Values 1.0: https://openid.net/specs/openid-connect-eap-acr-values-1_0.html
- RFC 8176, Authentication Method Reference Values: https://www.rfc-editor.org/rfc/rfc8176.txt
- IANA Authentication Method Reference Values registry: https://www.iana.org/assignments/authentication-method-reference-values/authentication-method-reference-values.xhtml
- NIST SP 800-63B-4: https://pages.nist.gov/800-63-4/sp800-63b.html (sections 2.2, 2.3, 3.2.5, Appendix B)
- NIST SP 800-63C-4: https://pages.nist.gov/800-63-4/sp800-63c.html (sections 2.4, 2.5, 3.5 only; the rest was not read)
- Amazon Cognito:
  - https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html
  - https://docs.aws.amazon.com/cognito/latest/developerguide/login-endpoint.html
  - https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-id-token.html
  - https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-step-up-authentication.html
- Okta step-up authentication: https://developer.okta.com/docs/guides/step-up-authentication/main/
- Microsoft Entra ID token claims reference: https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference
- ASP.NET Core `v10.0.0` and `v10.0.12`:
  - `src/Security/Authentication/OpenIdConnect/src/OpenIdConnectHandler.cs`
  - `src/Security/Authentication/Core/src/RemoteAuthenticationHandler.cs`
  - `src/Security/Authentication/Core/src/Events/ResultContext.cs`

  All at https://github.com/dotnet/aspnetcore.
- Microsoft.IdentityModel `8.19.2`:
  - `OpenIdConnectProtocolValidator.cs`
  - `OpenIdConnectMessage.cs`

  Both at https://github.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet.
- Duende.AccessTokenManagement `atm-4.2.0`:
  - `Internal/OpenIdConnectUserTokenEndpoint.cs`
  - `Internal/AuthenticationSessionUserAccessTokenStore.cs`

  Both at https://github.com/DuendeSoftware/foss.
- This repository at origin/main `701379e6`:
  - `src/Platform.Identity/IdpProfiles.cs`
  - `AuthenticationEvents.cs`
  - `CodeExchange.cs`
  - `OidcOptionsSetup.cs`
  - `FragmentEvents.cs`
  - `TokenSet.cs`
  - `AccessTokenSource.cs`
  - `ProfileTokenEndpoints.cs`
  - `src/Platform.Abstractions/IIdpProfile.cs`
  - `contracts/pipeline.md`
  - `Directory.Packages.props`
  - `fixtures/TestIdp/TestIdentityProvider.cs`

**Not read:** the REFEDS profiles; the remainder of SP 800-63C-4; Entra's authentication-strength and authentication-context documentation; any PingFederate material.
