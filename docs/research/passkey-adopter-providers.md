# Passkey sign-in on adopters' providers: Entra ID, Okta, Keycloak and PingFederate

- **Ticket:** #1837, "Passkey sign-in on adopters' providers: how Entra ID, Okta, Keycloak and
  PingFederate's documentation express it to an OIDC client" (`wayfinder:research`), on the map #1834
  (passkey sign-in: an app entry requires it at the identity provider and the gateway refuses a
  session without proof).
- **Date:** 2026-12-17. **Branch:** `research/passkey-adopter-providers`, pushed and never merged, as
  the map rules.
- **Method:** read, not run. Primary sources: OpenID Connect Core 1.0, OpenID Connect EAP ACR Values
  1.0, the OpenID error-code spec for `unmet_authentication_requirements`, the IANA AMR registry;
  Microsoft Learn (Entra ID authentication strengths, auth context, claims challenge, ID token,
  access token and optional claims references) and Microsoft's first-party auth-context web-app sample
  on GitHub; Okta's developer docs (step-up guide, org authorization server `/authorize` reference,
  AMR claims-mapping guide); the Keycloak 26.8.3 Server Administration Guide; PingFederate's
  administrator reference (13.1 and 12.3 pages) and Ping's Microsoft EAM integration guide; this
  repository at `origin/main` `701379e6` (`IIdpProfile`, `IdpProfiles.cs`). **No sign-in ran against
  any provider**: no Entra tenant, Okta org, Keycloak realm or PingFederate server was used, and no
  AWS call was made. **PingFederate is documentation only** (#1269): nothing here records the
  product's behaviour. Cognito and `fixtures/TestIdp` are other tickets on the map and are not
  covered. Section 7 separates what was executed from what was read.

## Answer in brief

1. **There is one standard vocabulary, and only Okta speaks it out of the box.** OpenID Connect EAP
   ACR Values 1.0 (Final, June 2025) defines the `acr` value `phr` (phishing-resistant) and `phrh`
   (phishing-resistant, hardware-protected), satisfiable "by using W3C scoped credentials or FIDO
   authenticators". A client asks with `acr_values` (voluntary) or with the `claims` parameter's
   `acr` marked essential (OIDC Core 5.5.1.1: the OP "MUST treat that outcome as a failed
   authentication attempt" if it cannot meet it). The proof is the `acr` claim in the ID token. The
   spec puts the check on the client: the RP must validate the `acr` it receives, including that one
   is present.
2. **Okta:** request `acr_values=phr` (Identity Engine, org or custom authorization server); proof is
   `acr: "phr"` in the ID token, since the server "reflects the chosen value in any resulting
   tokens". Standard value (EAP). Today only Passkey (FIDO2 WebAuthn) satisfies `phr`. Unmet: Okta
   returns `error=unmet_authentication_requirements`. Caveat: "Any unsupported acr_values ... are
   ignored", so the gateway must still check `acr`.
3. **Microsoft Entra ID:** no documented `acr` value and no documented `acr_values` support (its
   public discovery document advertises neither `acr_values_supported` nor
   `claims_parameter_supported`). The admin binds a Conditional Access policy requiring the built-in
   **Phishing-resistant MFA** authentication strength either to the app itself or to an **auth
   context** id (`c1`..`c99`, tenant-chosen). The client requests the auth context with
   `claims={"id_token":{"acrs":{"essential":true,"value":"cN"}}}` (Microsoft's sample web app sends
   exactly this) and the proof is `cN` in the proprietary `acrs` claim. A second, partial proof is the
   `amr` claim (an opt-in optional claim in v2.0 tokens): passkeys and FIDO2 keys give `fido`, `mfa`,
   but `fido` is not an IANA-registered value, and Windows Hello and multi-factor certificate sign-in
   (also phishing-resistant to Entra) give `hwk`. Proprietary throughout.
4. **Keycloak:** fully standard mechanism, admin-chosen value. The realm maps any `acr` string to a
   numeric Level of Authentication, and an authentication flow puts WebAuthn Passwordless (passkey)
   behind that level's condition. Request with `acr_values` (non-essential) or the `claims`
   parameter with `acr` essential ("Keycloak returns one of the requested levels or rejects the
   login"); proof is the mapped `acr` string in the ID token. The client setting **Minimum ACR
   Value** enforces it server-side. `amr` is available only if the admin sets reference values on
   executions and adds the AMR mapper. Nothing ships a passkey value: an admin can choose to name the
   level `phr`.
5. **PingFederate (documentation only):** the **Requested AuthN Context Authentication Selector**
   reads the client's `acr_values` and routes to a policy path per result value; result values are
   "the exact, case-sensitive parameter value", a URI "or any other value agreed upon with the
   partner". The ID token's `acr` comes from the authentication context (the selector can override
   it, and an OIDC policy can map `acr` directly); `amr` can be added to the OIDC policy contract and
   mapped from a source. The documentation read names no default value for a passkey sign-in: the
   value is the deployment's choice, and could be `phr`.
6. **One abstract requirement can map to all four through a per-provider profile, but the profile
   carries a mechanism, not always a value.** Each provider needs three things: how to ask (the
   `acr_values` parameter, or the `claims` parameter naming `acr` or `acrs`), which claim proves it
   (`acr`, or Entra's `acrs`), and the value to match. The mechanism is fixed per provider kind: two
   shapes cover all four (standard `acr` for Okta, Keycloak and PingFederate; `acrs` for Entra). The
   value is fixed only on Okta (`phr`). On Entra (`cN`), Keycloak and PingFederate the adopter's
   administrator chooses it, so it belongs to the adopter's issuer configuration, not to code. An
   app entry need never name a raw value; the issuer must. Today neither `IssuerDefinition` nor
   `IIdpProfile` has a slot for it. Where that value lives is for the decision tickets.
7. **"Phishing-resistant" is not "passkey" everywhere.** Okta's `phr` is passkeys only today;
   Entra's built-in strength also admits Windows Hello for Business and multi-factor certificate
   sign-in; Keycloak and PingFederate admit whatever the admin's flow puts behind the level. The
   naming ticket should expect the requirement to mean "phishing-resistant sign-in as the provider
   defines it", which is also what EAP `phr` means.

## 1. The standard: OIDC Core, EAP ACR Values, AMR

- **Asking.** `acr_values`: "Requested Authentication Context Class Reference values ... The acr
  Claim is requested as a Voluntary Claim by this parameter" (OIDC Core 3.1.2.1). Essential:
  "If the acr Claim is requested as an Essential Claim for the ID Token with a value or values
  parameter ... the Authorization Server MUST return an acr Claim Value that matches one of the
  requested values ... If this is an Essential Claim and the requirement cannot be met, then the
  Authorization Server MUST treat that outcome as a failed authentication attempt" (5.5.1.1). If not
  essential, the OP "SHOULD return the session's current acr" instead, which is why a client asking
  voluntarily must check what comes back.
- **The values.** EAP ACR Values 1.0 (Final, 15 June 2025) defines `phr` ("a party potentially
  under the control of the Relying Party cannot gain sufficient information to be able to
  successfully authenticate ... as if that party were the End User") and `phrh` (the same, with the
  secret "held in a hardware-protected device or component"), registered in the IANA LoA Profiles
  registry, and the AMR value `pop` (proof of possession of a key, hardware or software).
- **The client's duty.** EAP section 4: "It is the responsibility of the Relying Party to validate
  that the value of any acr ... claim received meets its requirements, including that an acr claim
  is provided, when required." It adds that signed requests (Core section 6, RFC 9101) prevent the
  browser from stripping or altering `acr_values`; Keycloak's guide says the same about PAR or a
  request object. The gateway's own check of the ID token is what makes refusal sound, whatever the
  request carried.
- **Unmet.** The OpenID error code `unmet_authentication_requirements` lets the OP tell the RP it
  "failed to authenticate the End-User according to the requirements of the Relying Party".
- **`amr`.** Core section 2: values "SHOULD be from those registered in the IANA Authentication
  Method Reference Values registry"; unregistered values need agreement. The registry (updated
  2024-10-04, fetched today) holds `face fpt geo hwk iris kba mca mfa otp pin pop pwd rba retina sc
  sms swk tel user vbm wia`. There is no `fido` and no value that means "passkey" as such; `pop`,
  `hwk` and `swk` say a key was proved, not that the origin was bound. `amr` is therefore weaker
  evidence of phishing resistance than an `acr` of `phr`.

## 2. Microsoft Entra ID

- **Admin side.** An authentication strength is a Conditional Access grant control. The built-in
  **Phishing-resistant MFA strength** admits FIDO2 security key, Windows Hello for Business or
  platform credential, and multi-factor certificate-based authentication; passkeys (device-bound and
  synced) are FIDO2 to Entra (optional claims reference, AMR table, "(PRMFA)"). Conditional Access
  needs Entra ID P1.
- **Sign-in-only, app-level.** A Conditional Access policy that targets the gateway's app
  registration with that strength makes every sign-in to the app need it, with no request parameter.
  This is admin-side enforcement only: the ID token then carries no claim that names the strength.
  The documentation read gives the client two ways to see it, both below.
- **Auth context (`acrs`).** The admin declares auth context ids `C1`..`C99` and binds policies to
  them; Microsoft says "It is not advisable for applications to take hard dependency on auth context
  ids" because they vary per tenant. The client asks with the OIDC `claims` parameter. The
  documentation examples target `access_token` (`{"access_token":{"acrs":{"essential":true,"value":"c1"}}}`);
  Microsoft's first-party web-app sample (`Azure-Samples/ms-identity-dotnetcore-ca-auth-context-app`,
  `TodoListClient/Controllers/TodoListController.cs`, last commit 2023-06-22) builds
  `{"id_token":{"acrs":{"essential":true,"value":"<id>"}}}` and checks `acrs` on the signed-in user,
  so the ID-token form is first-party usage, not prose. Proof: the id in the `acrs` claim (JSON array
  of strings). Two caveats from the auth-context page:
  - "If no Conditional Access policy is assigned to an ACRS value the claim might still be issued,
    because all policy requirements are satisfied." So `acrs: ["cN"]` proves the tenant's policy for
    `cN` was met, not that a passkey was used; it is as good as the admin's binding.
  - `acrs` can be added opportunistically when a resource opts in to the optional claim, "Each token
    type needs to be individually opted-in (ID token, Access token)".
- **`amr`.** In v2.0 tokens `amr` is an optional claim the app registration must request ("These
  claims are always included in v1.0 tokens, but not included in v2.0 tokens unless requested").
  Values for OIDC v2.0: FIDO2 security key and passkey (device-bound or synced) `fido`, `mfa`;
  Windows Hello for Business `hwk`, `mfa`, `ngcmfa`; multi-factor CBA `hwk`, `mfa`, `rsa`. `fido` is
  Microsoft's own value (not in the IANA registry). An `amr` rule for "phishing-resistant" on Entra
  is a provider-specific set, and `hwk` is not exclusive to phishing-resistant methods elsewhere.
- **`acr`.** Only v1.0 tokens carry `acr`, as `0` or `1` (ISO/IEC 29115); the public v2.0 discovery
  document lists `acr` in `claims_supported` but advertises no `acr_values_supported`. No page read
  documents Entra honouring `acr_values` or emitting `phr`.
- **Standard or proprietary:** the transport (`claims` parameter) is standard; the claim (`acrs`),
  the ids (`cN`) and `fido` are Microsoft's.

## 3. Okta

- **Asking.** `acr_values` on `/authorize`, org authorization server or custom authorization server
  (the guide's examples use `/oauth2/default`). Predefined values: `urn:okta:loa:1fa:any`,
  `urn:okta:loa:1fa:pwd`, `urn:okta:loa:2fa:any`, `urn:okta:loa:2fa:any:ifpossible`, `phr`, `phrh`
  (the last three Identity Engine only); the org server also has `urn:okta:identity-assurance:idv`.
- **`phr`.** "Phishing-Resistant. Requires users to provide possession factors that cryptographically
  verify the sign-in server (the origin). Currently, only Passkey (FIDO2 WebAuthn) satisfies this
  requirement." `phrh`: "Currently, only Okta Verify meets this constraint."
- **Proof.** "The authorization server chooses one and reflects the chosen value in any resulting
  tokens" (`/authorize` reference); the step-up guide's sample ID token carries `"acr":
  "urn:okta:loa:1fa:any"` alongside `"amr": ["pwd"]`. So a `phr` request that succeeds yields
  `acr: "phr"`. Standard value.
- **Unmet.** "If the user is unable to satisfy the level of assurance, Okta returns an error
  (`error=unmet_authentication_requirements`) to the callback endpoint."
- **Caveats.** "Any unsupported `acr_values` sent in the authorize request are ignored" (so a Classic
  Engine org silently drops `phr`; the gateway's `acr` check catches it). In Identity Engine "the
  global session policy is evaluated first, then the app sign-in policy, and then the `acr_values`
  parameter", so an admin can also require phishing resistance in the app sign-in policy without
  any request.
- **`amr`.** The AMR claims-mapping guide's table describes values an *inbound* IdP sends to Okta
  (WebAuthn: `pop`); it says nothing about Okta-issued `amr` for a passkey. No `amr` rule is
  supported by what was read.

## 4. Keycloak (26.8.3)

- **Mapping.** "In the general settings of a realm, you can define which Authentication Context
  Class Reference (ACR) value is mapped to which Level of Authentication (LoA). The ACR can be any
  value, whereas the LoA must be numeric." A client can override the realm map ("a best practice is
  to stick to realm mappings"). The browser flow puts each level behind a *Conditional - Level Of
  Authentication* condition; passkeys are the *WebAuthn Passwordless* authenticator.
- **Asking.** `claims={"id_token":{"acr":{"essential":true,"values":["gold"]}}}`, or "simpler
  parameter acr_values instead of claims parameter to request particular levels as non-essential".
- **Proof.** "ACR claim is added to the token by the acr loa level protocol mapper defined in the acr
  client scope" (a realm default scope): the ID token's `acr` is the mapped string.
- **Unmet.** "When the login request uses the claims parameter to request acr as an essential claim,
  Keycloak returns one of the requested levels or rejects the login." Interactive rejection ends on
  an error page; with `prompt=none` the error is `unmet_authentication_requirements` or
  `login_required`.
- **Server-side enforcement.** "To actually enforce the usage of a certain ACR on the Keycloak side,
  use the Minimum ACR Value setting." Default ACR values alone "cannot be reliably used to enforce
  login", and the guide tells clients to "check the ID Token to double-check that acr in the token
  corresponds to the expected level".
- **Fit for a passkey level.** LoA conditions suit levels where "level X must always include all
  authentication methods required by level X-1"; for a level that needs a *different* method the
  guide points to mapping an ACR to a specific flow by client policy. A passkey-only level is that
  case, so an adopter's realm design matters; the gateway sees only the `acr` string either way.
- **`amr`.** Executions "can optionally have a reference value configured", which the AMR protocol
  mapper writes into `amr` (RFC 8176). Nothing is set by default.
- **Standard or proprietary:** standard mechanism and claim; the value is the realm admin's.

## 5. PingFederate (documentation only, #1269)

No PingFederate instance was run, tested or observed for this finding. Each statement is
attributed to the page and version read.

- **Asking** (administrator reference 13.1, *Requested AuthN Context Authentication Selector*): for
  OAuth, clients using OIDC "must include the optional `acr_values` parameter in their authorization
  requests" to state their preferred authentication contexts. Result values are "the exact,
  case-sensitive parameter value", a SAML authentication context URI "or any other value agreed upon
  with the partner"; each is a policy path. With **Enable 'No Match' Result Value** on, an unmatched
  request fails the selector and the next applicable policy runs.
- **Proof** (administrator reference 12.3, *special attribute names* page): the `SAML_AUTHN_CTX`
  value is "mapped into the `acr` claim in the OpenID Connect (OIDC) ID token"; "For an OIDC policy,
  you can add `acr` to the policy contract and map a value into it." The 13.1 selector page says
  **Override AuthN Context for Flow** makes the selector result determine the context "in the
  outgoing assertion or ID token".
- **`amr`** (Ping's Microsoft EAM integration guide, revised 2025-09-17): the OIDC policy's attribute
  contract can include `acr` and `amr`, with `amr` fulfilled from a source attribute.
- **Value:** none of the pages read names a default `acr` or `amr` value for a passkey sign-in. The
  value is the deployment's choice, so an adopter could configure `phr`.
- **Standard or proprietary:** standard parameter and claims; value agreed per deployment.

## 6. One requirement, per-provider profiles

| Provider | Ask with | Proof claim | Value | Value fixed by |
| --- | --- | --- | --- | --- |
| Okta (Identity Engine) | `acr_values=phr` | `acr` | `phr` | the EAP spec |
| Keycloak | `claims` with `acr` essential, or `acr_values` | `acr` | admin's string | realm admin |
| PingFederate (docs) | `acr_values` | `acr` | admin's string | deployment admin |
| Entra ID | `claims` with `id_token.acrs` essential | `acrs` (array) | `cN` | tenant admin |

- The **request shape** and the **claim to check** depend on the provider kind, and two shapes
  cover all four: standard `acr` (with `acr_values` or the `claims` parameter) and Entra's `acrs`.
  That is what a profile is for.
- The **value** is fixed only on Okta. Elsewhere it is chosen by the adopter's administrator, and on
  Entra it differs per tenant by design. It therefore cannot live in profile code; it is per-issuer
  configuration. An app entry states only the abstract requirement; the issuer it signs in through
  supplies the request value and the value that proves it. `IssuerDefinition` carries `Authority`,
  `Profile` and `BrowserOrigin` today, and `IIdpProfile` is chosen "per issuer and never per app"
  (ADR-0011), so neither holds such a value yet. Where it goes, and how the frozen contract changes,
  is for the configuration and evidence-rule tickets.
- **Essential vs voluntary.** Where the provider supports it, asking with `acr` essential makes the
  provider refuse rather than downgrade; where only `acr_values` is documented (Okta,
  PingFederate) the provider may return a lower `acr` or ignore the value. In every case the gateway
  refusing a session whose `acr` (or `acrs`) does not match is what makes the requirement hold.
- **`amr` is not a portable proof.** It is opt-in on Entra and Keycloak, undocumented for
  Okta-issued tokens, mapped per deployment on PingFederate, and the one passkey-specific value seen
  (`fido`) is Microsoft's own.

## 7. Executed and read

**Executed** (2026-12-17, from this machine, public endpoints, no credentials):

- `curl` of `https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration`:
  `claims_supported` includes `acr`; no `acr_values_supported` or `claims_parameter_supported` key.
- `curl` of the IANA AMR registry XML (registry updated 2024-10-04): the value list in section 1.
- `curl` of OIDC Core 1.0, EAP ACR Values 1.0, the `unmet_authentication_requirements` spec, the
  Keycloak Server Administration Guide (26.8.3) and Okta's step-up guide, with passages extracted by
  text search.
- `gh api` reads of `Azure-Samples/ms-identity-dotnetcore-ca-auth-context-app` at `main`
  (`d459bb8`).

No sign-in, token request or configuration ran against Entra ID, Okta, Keycloak, PingFederate,
Cognito or `fixtures/TestIdp`.

**Read only** (all on 2026-12-17):

- OpenID Connect Core 1.0 incorporating errata set 2:
  <https://openid.net/specs/openid-connect-core-1_0.html> (sections 2, 3.1.2.1, 5.5.1.1)
- OpenID Connect EAP ACR Values 1.0: <https://openid.net/specs/openid-connect-eap-acr-values-1_0.html>
- OpenID Connect Core Error Code unmet_authentication_requirements:
  <https://openid.net/specs/openid-connect-unmet-authentication-requirements-1_0.html>
- IANA AMR registry:
  <https://www.iana.org/assignments/authentication-method-reference-values/>
- Entra, Conditional Access auth context developer guide (updated 2026-12-05):
  <https://learn.microsoft.com/en-us/entra/identity-platform/developer-guide-conditional-access-authentication-context>
- Entra, authentication strengths (updated 2026-06-26):
  <https://learn.microsoft.com/en-us/entra/identity/authentication/concept-authentication-strengths>
- Entra, claims challenge (updated 2026-12-05):
  <https://learn.microsoft.com/en-us/entra/identity-platform/claims-challenge>
- Entra, ID token claims reference (updated 2026-12-05):
  <https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference>
- Entra, access token claims reference (updated 2026-12-05):
  <https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference>
- Entra, optional claims reference with the AMR table (updated 2026-12-05):
  <https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference>
- Microsoft sample: <https://github.com/Azure-Samples/ms-identity-dotnetcore-ca-auth-context-app>
- Okta, step-up authentication guide:
  <https://developer.okta.com/docs/guides/step-up-authentication/main/>
- Okta, org authorization server `/authorize` reference:
  <https://developer.okta.com/docs/api/openapi/okta-oauth/oauth/orgas/authorize>
- Okta, AMR claims mapping guide:
  <https://developer.okta.com/docs/guides/configure-amr-claims-mapping/main/>
- Keycloak Server Administration Guide 26.8.3:
  <https://www.keycloak.org/docs/latest/server_admin/index.html> (ACR to LoA mapping, step-up
  flow, client ACR settings, AMR reference values, passkeys)
- PingFederate 13.1, Requested AuthN Context Authentication Selector:
  <https://docs.pingidentity.com/pingfederate/13.1/administrators_reference_guide/pf_config_request_authn_context_auth_selector.md>
- PingFederate 12.3, special attribute names:
  <https://docs.pingidentity.com/pingfederate/12.3/administrators_reference_guide/pf_special_attr_names_contracts.html>
- Ping, Microsoft EAM integration, OIDC policy configuration (revised 2025-09-17):
  <https://docs.pingidentity.com/integrations/microsoft-eam/setup/pf_ms_eam_adjusting_the_oidc_policy_configuration.html>
- This repository at `origin/main` `701379e6`: `src/Platform.Abstractions/IIdpProfile.cs`,
  `src/Platform.Identity/IdpProfiles.cs`.

**Not settled by reading, for a live check if a decision needs it:** whether Entra issues `acrs` in
an ID token for a `claims` request at sign-in with an app-level policy and no `acrs` optional claim;
whether Okta's ID token after `phr` carries a particular `amr`; any PingFederate behaviour (not to
be tested or published, #1269).
