# A token for an API on a workstation: what the contracts fix, what identity providers offer, and the gateway's request reproduced by hand

- **Ticket:** #1885, "A token for an API on a workstation: what the contracts fix, what identity
  providers offer, and the gateway's request reproduced by hand", on the map #1881, "Wayfinder:
  workstation loops, an adopter's app developer and API owner working on a workstation against an
  app the gateway serves".
- **Date:** 2026-12-18.
- **Branch:** `research/token-for-an-api-on-a-workstation`, pushed and never merged, as the map
  rules.
- **Method:** three things, kept apart in section 10. One agent wrote the finding and a second
  checked it the same day: it re-ran the rig and the probe, opened every repository line cited and
  checked every quoted phrase against its page (section 10, "Checked").
  - *Executed*, on one macOS workstation (Darwin, arm64; Docker Desktop, engine 29.9.1; .NET SDK
    10): a rig of three containers on an internal Docker network, with no route out of it and no
    port published (a stand-in issuer, `fixtures/MockApi` built from this checkout, and a script
    that signs in, mints tokens and sends the gateway's request over a socket), and a hermetic
    probe through the composed gateway of `tests/Gateway.TestHarness`, read with the harness's
    scripted browser (`TestBrowser`, an HTTP client that keeps cookies and sends Fetch Metadata
    headers; it is no browser engine). The rig and the probe's source are in
    `docs/research/token-for-an-api-on-a-workstation/`.
  - *Present and not used:* node 22 and npm 10, and Playwright's Chromium, Firefox and WebKit
    builds, which are not the shipped browsers. No browser of any kind was driven.
  - *Read in the repository* at commit `ff37cff6` (origin/main on 2026-12-18, fetched at the start
    of the session). Line numbers are at that commit.
  - *Read outside:* the public documentation of Amazon Cognito, Microsoft Entra ID, Okta, Auth0
    and Keycloak, RFC 9068, and PingFederate's documentation only.
  - *An environment fact that shaped the rig:* in the agent sandbox, HTTP through `curl` is proxied
    and answered on the `Host` header (`AGENTS.md`), so every request to the issuer and to the mock
    API was written on a socket by `rig.py`, inside the containers' own network namespace, and
    never sent with `curl`. `curl` was used only to fetch public documentation pages.
  - *Not done:* no AWS call, no credential step, no Terraform command and no read of the deployed
    cell (the `aws-mcp` connector failed to connect, and the map rules all of it out). The proof
    cell's Cognito clients and their one direct flow are read from Terraform and never exercised.
    Nothing ran against PingFederate, and no behaviour of that product is recorded here
    (`AGENTS.md`; the ticket "[PingFederate results in a public repository: which agreement
    governs the evaluation licence, and what may be published][t-ping]"). No real identity
    provider but the stand-in was contacted. No route from a gateway to a workstation was made
    (section 7 is reading). No browser was driven: the stand-in's sign-in pages were answered by
    a script. A run by hand is not evidence; section 9 says which observations a test would have
    to hold.

## Answer in brief

1. **The contracts fix what a token must carry and nothing about how an API owner gets one.**
   `contracts/upstream-contract.md:14` lists what the API checks: signature, `iss`, `exp`, for
   Cognito `token_use`, `client_id` on the API's own allowlist, the route's scope, and `aud` when
   resource binding is on. `contracts/identity-provider-contract.md` says every client it
   describes is the gateway's (`:9`), confidential (`:38`), with one callback on the app's host
   (`:42`). The onboarding
   runbook hands the team the client id and the audience and "never" the client secret
   (`docs/runbooks/onboarding.md:176`, `:184`). No document names a second client, a developer's
   token, or a stand-in issuer (section 1).
2. **Without the app's client there are three sources of a user access token, and each is the
   estate's provider's to offer, not the gateway's:** a second client registered for tooling
   (public, the code grant with PKCE, a loopback redirect), the device authorization grant on
   such a client, and the provider's own tools. Cognito, Entra ID and Keycloak document a public
   client and a loopback redirect whose port is ignored; that was not read for Okta or Auth0 and
   is not on the PingFederate page read. Every provider read but Cognito documents the device
   grant: Cognito's token endpoint names three grants and the device grant is not among them.
   A token command was read for two providers' own command-line tools (section 2).
3. **A token from a second client differs from the one the gateway forwards in the claim that
   names the client, and in nothing else that the upstream contract checks, provided the second
   client is given the same scope and audience.** Executed on the stand-in: of 22 claims, five
   differed between the two tokens: `azp`, `client_id` (there a claim the rig had the issuer
   add, section 4.2), `allowed-origins` (a claim of that issuer's whose values the rig did not
   print), `jti` and `sid`. Which claim names the client is the provider's: `client_id` at
   Cognito and, by its documentation, at PingFederate; `azp` at Keycloak and in Auth0's default
   profile; `cid` at Okta; `appid` or `azp` at Entra ID by token version; `client_id` in RFC
   9068. Scope is `scope` or `scp`, a string or an array. Of the providers read, only Cognito has
   `token_use` (section 3).
4. **Executed: the mock API, pointed at a stand-in issuer by `MockApi:Issuer` and
   `MockApi:MetadataAddress`, answered the gateway's request sent by hand.** A token minted
   through the second client got `403` `client_not_admitted` while the listener admitted the
   app's client only, and `200` after the listener was reconfigured to admit the second client.
   A token from the device grant, sent after admission, also got `200`. This shows the shape of
   the hop and is no statement about any product (sections 4.3 to 4.5).
5. **Executed: the mock API asked the issuer for two documents and nothing else, on a network
   with no route out, and no gateway existed.** The issuer's access log shows only `GET` of the
   discovery document and of the keys from the mock API: none at start-up, none after a request
   with no token, and one of each over the first stage, in which four bearer tokens were sent to
   one listener. The upstream contract's hop is therefore reproducible with an issuer, an
   upstream and a sender (section 4.6).
6. **The mock API's validation is Cognito-shaped in three places, two of them executed, and a
   stock token from another issuer is refused until the issuer is configured to match.** It reads
   the client only from `client_id` (executed), it fails every token without `token_use` `access`
   although the contract row says "For Cognito" (executed), and it reads `scope` as one
   space-delimited string (read in `fixtures/MockApi/Routes.cs:189-191`; not executed, because
   the stand-in's `scope` is such a string). On the stand-in, a stock token got `401`; adding the
   API's identifier to `aud`, which is the contract's own check and no Cognito shape, still
   `401`; adding `token_use` moved it to `403` `client_not_admitted` for the app's own admitted
   client; adding `client_id` gave `200` (section 4.2). An adopter does not take the mock API, so
   this is a fact about a fixture and about what "a worked example" would carry with it.
7. **Admission in the mock API is by start-up configuration, one client per listener.**
   `MockApi:App1Client` and `MockApi:App2Client` each admit one client on every route of one
   listener; `MockApi:FragmentClients` admits further clients on `/pad` only. Admitting a second
   client beside the app's on `/whoami` is not expressible in configuration, and the in-process
   `ClientAdmission.Admit` is called only by tests and the test harness. Executed: all three
   shapes (section 4.3).
8. **Executed, hermetic: today the gateway's proxy removes `Set-Cookie` and `Access-Control-*`
   and does not remove `Clear-Site-Data`, `Service-Worker-Allowed`, `NEL` or `Report-To`.** A
   probe through the composed gateway saw all four reach the harness's scripted browser as the
   upstream wrote them, on a `200` and on a `500`; no browser engine was involved. The contract
   row reserves them (`contracts/upstream-contract.md:15`); the code that removes them is the
   open ticket "[Strip upstream browser-control headers on every proxy response][t-strip]"
   (section 5).
9. **A direct call cannot show what the gateway does to the response or to a failure.** It shows
   the API's own headers and status, not the removed and overwritten response headers, the idle
   timeout's `504` and `502`, a redirect passed through to a browser, `404` `unknown_api`, the
   connection bound, or the other request headers a browser sends that the gateway lets through
   (section 6).
10. **A deployed route to a workstation takes a deployment and a registry write, and delivers
    every signed-in user's token to that workstation.** The origin must be a literal in
    `Policy:AllowedUpstreams`, read at start-up; an operator's registry entry names it; the task
    needs a network path to it; and it is that app and API name's one upstream for every session
    on the host (section 7). Read only.
11. **The proof cell's one direct flow gives an API owner nothing.** Its clients enable
    `ALLOW_USER_SRP_AUTH` and hold a secret. Cognito's documentation requires a `SECRET_HASH`
    from a client that has a secret, and says a token from API sign-in "only contains the scope
    `aws.cognito.signin.user.admin`". Read only, never exercised (section 2.1).

## 1. What the contracts fix, and what they leave open

**What an upstream receives** (`contracts/upstream-contract.md:12`): method, query and body
unchanged; the path with `/api/{name}` removed (or `/fragments/{fragmentId}/api/{name}`);
`Authorization: Bearer` with the access token of the token set the route belongs to;
`X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` set by the gateway; `traceparent`.
`src/Platform.Proxy/UpstreamHeaders.cs:47-56` removes the browser's forwarding headers and sets
the three. No line in `src/` writes `traceparent` (grep); that it arrives is asserted by
`tests/Gateway.IntegrationTests/Functional/ApiTelemetryTests.cs:87-108`. Which component writes it
was not traced here; the likely one, the runtime's HTTP client propagating the current activity,
is an inference.

**What never reaches it** (`:13`): `Cookie`, any `Authorization` the browser sent, `X-CSRF-TOKEN`,
`Forwarded`, `Via`, `X-Real-IP`, and every `X-Forwarded-*` and `X-Original-*` the browser sent.
"An API trusts only the three headers the gateway sets."

**What the API checks** (`:14`): "Signature against the issuer's keys. `iss`. `exp`. For Cognito,
`token_use` is `access`. `client_id` is on the API's own allowlist. The scope the route needs.
`aud` equals the API's identifier when resource binding is on." Lines 17-20 add that the gateway is
not the only check and that "Admission is the API owner's decision".

**What the issuer owes an upstream** (`contracts/identity-provider-contract.md:25-26`): "A JWKS the
gateway and every upstream can fetch", and an access token that is a JWT an upstream checks as the
row above states.

**What the contracts say of clients** (`contracts/identity-provider-contract.md:8-10`, `:33-50`):
"The gateway is the OAuth client. The browser never holds a token ... so every client here is the
gateway's, registered once per app and once per fragment." Each is confidential ("only the gateway
presents" its secret), uses the code grant with PKCE and the refresh grant, and registers one
callback, `https://{host}/signin-oidc`. The contract ends its scope there: "What the provider does
beyond it is its own" (`:10-11`).

**What the team gets back** (`docs/runbooks/onboarding.md:173-188`): the host; "The client id, and
the audience when you set `oauth.resource`, for your API owners"; the release prefix; the registry
revision. "You never get the client secret, the outputs document or any access to the registry."
And: "A `403` with `client_not_admitted` is expected at first ... Take the client id to each API
owner".

**What is left open.** Nothing in `contracts/`, `docs/runbooks/` or `docs/adr/` says how an API
owner obtains a token to send to an API they are still writing. A search of the tracked files
there for a second client, a tooling client, the device grant, a loopback redirect and a stand-in
issuer finds one line, `contracts/test-ids.md:63`, where "a second client" is a fragment's, which
is the gateway's own. The API owner is given a client id to
admit and an audience to check, and the only party that can obtain a token for that client is the
gateway. Three things follow from the text alone:

- A token from any other client carries another client id, so an API that admits only the app's
  client refuses it by the contract's own rule. A developer's token is useful only where the API
  owner admits a second client.
- The contract names `client_id` as the claim to admit on. That is Cognito's claim name and RFC
  9068's; section 3 shows which providers use another.
- The contract's phrase "For Cognito, `token_use` is `access`" makes that check conditional. The
  mock API applies it to every token (`fixtures/MockApi/MockApiHost.cs:142-153`), which
  `research/pingfederate-test-users-and-claims` already recorded from reading and section 4.2
  shows executed.

## 2. What identity providers offer a developer without the app's confidential client

All of this section is read from the providers' documentation on 2026-12-18. Nothing here was run
against any of them.

| Provider | A second, public client with a loopback redirect | The device authorization grant | Where it is written |
| --- | --- | --- | --- |
| Amazon Cognito | Yes. A public client "does not have a client secret". "Amazon Cognito requires `HTTPS` over `HTTP` except for `http://localhost`, `http://127.0.0.1`, and `http://[::1]` for testing purposes only", and "For loopback hosts, Amazon Cognito accepts any port at runtime". Whether a client has a secret cannot be changed after it is created: "To change this configuration, create a new app client." | Not documented. The token endpoint's `grant_type` "Must be `authorization_code` or `refresh_token` or `client_credentials`". | [app clients][cog-clients], [token endpoint][cog-token] |
| Microsoft Entra ID | Yes, on the "Mobile and desktop applications" platform. For localhost redirects "`http` URI schemes are acceptable" and "the port component ... is ignored for the purposes of matching a localhost redirect URI"; the page says to prefer `127.0.0.1`, that the IPv6 loopback "isn't currently supported", and to keep development redirects out of the production app "by having separate app registrations for development and production". | Yes: `/devicecode`, then the token endpoint with `urn:ietf:params:oauth:grant-type:device_code`. The page's request carries `client_id` and `scope`, and the page nowhere names a redirect URI. | [redirect URIs][entra-reply], [device code][entra-device] |
| Okta | A native application type. Not read further. | Yes: "Device Authorization is only supported for use with a native application", and "Both org and custom authorization servers support Device Authorization". | [device grant][okta-device] |
| Auth0 | Not read. | Yes, "For use with native apps". | [device flow][auth0-device] |
| Keycloak | Yes. For `http://127.0.0.1`: "This redirect URI is useful for native applications" and "allows any port"; the page says `localhost` "is not recommended". Executed in section 4.4. | Yes: "It can be invoked by confidential or public clients." Executed in section 4.4. | [OIDC layers][kc-oidc] |
| PingFederate (documentation only) | The client form's Client Authentication offers "None": "Select this option if your use case doesn't require client authentication. This is the default selection." Redirect URIs: "Wildcards are allowed, but you should make the URL as restrictive as possible." Loopback hosts, ports and a PKCE requirement are not on the page read. | The documentation lists it among the grant types: "The client presents a device code and user code to the AS to identify the device-authorization session and obtain an access token." | [configuring OAuth clients][pf-clients], [grant types][pf-grants] |

**The provider's own tools**, read for two providers and not for the others:

- Entra ID: the Azure CLI's `az account get-access-token`, "Get a token for utilities to access
  Azure", with `--scope`, "Space-separated scopes in Microsoft Entra v2.0. Default to Azure
  Resource Manager" ([az account][az-account]). The page does not say which client the token is
  issued to or whether an API of one's own can be named; neither was read elsewhere.
- Auth0: the Auth0 CLI's `auth0 test token <client-id>`, "Request an access token for a given
  application. Specify the API you want this token for with --identifier (API Identifier).
  Additionally, you can also specify the --scopes to grant" ([auth0 test token][auth0-cli]). It
  takes a client id, so the token is one of a registered application's; which grant it uses was
  not read.
- Cognito, Okta, Keycloak and PingFederate: no token command was read. For Cognito, the AWS CLI's
  sign-in is the API sign-in of section 2.1.

Three facts the reading leaves for whoever decides:

- **A second client is a provider-side registration, made by whoever runs the provider.** It is not
  a registry entry, and the gateway never learns of it. The identity provider contract covers only
  the gateway's clients, so a second client is outside every document the project ships.
- **A second client reaches the same users and, where the provider polices scopes per client, only
  the scopes it is granted.** `research/testidp-n-clients-one-host` section 4 already records that
  Cognito issues only the scopes associated with the app client, and that `aud` there names the
  resource a request asked for, not the client. Cognito's access-token page adds that `aud` is
  "Present only if your application requested a resource binding from your authorization server"
  ([access token][cog-at]).
- **The device grant and a loopback redirect both need a person at a browser,** signed in as a user
  of the estate's provider. Whose test users those are is not written anywhere in the repository;
  the map's notes already record that the identity provider contract says nothing of test users.

### 2.1 The proof cell's one direct flow (read, never exercised: it is AWS)

`infra/envs/poc/apps/main.tf:90-93` creates each app's client with `generate_secret = true`,
`allowed_oauth_flows = ["code"]` and the entry's scopes, and `:147` sets `explicit_auth_flows =
["ALLOW_USER_SRP_AUTH"]`, with the comment "SRP is the one direct flow left, and it never sends
the password" (`:144-146`). The fragment clients are the same (`:204-207`, `:233`). The callback is
the app's host only (`:100`), so no loopback redirect is registered.

Against Cognito's documentation, that flow does not give an API owner a usable token:

- "Add a `SECRET_HASH` parameter if your app client has a client secret" ([InitiateAuth][cog-init]).
  The team never holds the secret.
- "A token from Amazon Cognito API sign-in only contains the scope `aws.cognito.signin.user.admin`",
  and "To generate an access token with custom scopes, you must request it through your user pool
  public endpoints" ([access token][cog-at]). The mock API's routes need `{identifier}/read`
  (`fixtures/MockApi/MockApiOptions.cs:160`), so such a token would be refused as
  `insufficient_scope` even from an admitted client. This last step is an inference from the two
  readings, not an observation.
- The test users' passwords are generated into Parameter Store under the cell's path
  (`infra/modules/idp-cognito/main.tf:99-142`), which is the operator's to read.

## 3. Which claims differ from the token the gateway forwards

Admission is per client and the API owner's, so the claim that names the client is the one that
matters, with the audience, the scope and any token-use marker beside it.

| Provider | The client is named in | Scopes | `aud` | A token-use marker | Read or executed |
| --- | --- | --- | --- | --- | --- |
| Amazon Cognito | `client_id`: "The user pool app client that authenticated your user." | `scope`, one space-delimited string in the sample payload | "Present only if your application requested a resource binding" | `token_use`: "In an access token, its value is `access`." | Read: [access token][cog-at] |
| Microsoft Entra ID | `appid` ("only present in v1.0 tokens") or `azp` ("only present in v2.0 tokens", "A replacement for `appid`"). `appidacr` or `azpacr` says how the client authenticated: "For a public client, the value is `0`. When you use the client ID and client secret, the value is `1`." | `scp`: "String, a space separated list of scopes"; "Only included for user tokens." | "In v2.0 tokens, this value is always the client ID of the API. In v1.0 tokens, it can be the client ID or the resource URI used in the request." | None; `ver` gives the token version | Read: [claims reference][entra-claims] |
| Okta | `cid`: "Client ID of the client that requested the access token." | `scp`: "Array of scopes that are granted to this access token." | An API URL in the page's example; the page does not describe it for access tokens | None; `ver` | Read: [OAuth overview][okta-overview] |
| Auth0 | `azp` in the default "Auth0 token profile"; `client_id` in the "RFC 9068 token profile" | `scope`, both profiles; the page's sample is one space-delimited string | `aud`, both profiles | The header type: `JWT` or `at+jwt` by profile | Read: [token profiles][auth0-profiles] |
| Keycloak 26.8.3 | `azp` in a stock token; no `client_id` | `scope`, one space-delimited string | `account` in a stock token; the API's identifier only after an audience mapper was added | A `typ` claim of `Bearer`; no `token_use` | Executed (section 4.2) |
| PingFederate (documentation only) | For the JSON Web Token access token manager, "Client ID Claim Name": "The name of a JWT claim used to represent the OAuth client ID. The default value is `client_id`." | "Scope Claim Name": "The default value is `scope`." "Space Delimit Scope Values": "When selected, indicates scope strings will be delimited by spaces rather than represented as a JSON array. This checkbox is not selected by default." | "Audience Claim Value": "The value of the Audience claim (`aud`) in the JWT. If left blank, this field is omitted." | Not on the pages read | Read: [access token management instance][pf-atm], Ping's own sentences, found through `research/pingfederate-test-users-and-claims` (section 2.6) and read again on the page today |
| RFC 9068 | `client_id`: "REQUIRED" | `scope`: "SHOULD include a 'scope' claim" | `aud`: "REQUIRED" | Header `typ`: "SHOULD be 'at+jwt'" | Read: [RFC 9068][rfc9068] |

What follows from the table, as facts:

- **Between two clients of one issuer, for one user, the same scope and the same audience, the
  token differs in the client claim and in per-token and per-session identifiers.** Executed on the
  stand-in (section 4.3): `azp`, `client_id`, `allowed-origins`, `jti`, `sid`.
  `research/testidp-n-clients-one-host` section 4 found the same shape at the test identity
  provider by reading its code, and records the claim set the G0 run saw from Cognito for two
  apps; it did not compare two Cognito clients given the same scope and audience, and nor does
  this finding.
- **One provider marks how the client authenticated.** Entra ID's `azpacr` separates a public
  client from one that presented a secret, so an API there can tell a tooling client's token by
  kind as well as by id. No other page read documents such a claim.
- **`client_id` is the contract's word, RFC 9068's, and the default at two of the six providers
  read:** Cognito, and PingFederate by its documentation. An API owner on Entra ID, Okta, Keycloak
  or Auth0's default profile reads another claim, or has the provider add one.
- **Scope format differs.** A space-delimited string at Cognito, Entra ID and Keycloak, and in
  Auth0's sample; an array at Okta and, by default, in PingFederate's documentation.

## 4. The executed run: a stand-in issuer, the mock API, and the gateway's request by hand

This run shows the shape of the hop. It is no statement about any product, and nothing in it is
evidence for a gate.

### 4.1 The rig

`docs/research/token-for-an-api-on-a-workstation/run.sh` starts three containers that share one
network namespace, on an internal Docker network, and publish no port to the host. From inside
that namespace the rig's attempts to reach a public address and a public name both failed, so
neither the issuer nor the mock API had a route to anything but each other:

- **The stand-in issuer:** Keycloak 26.8.3, `quay.io/keycloak/keycloak`, pinned by digest in the
  script, started with `start-dev`. Its licence is Apache License 2.0 (its `LICENSE.txt` at tag
  `26.8.3`, read on 2026-12-18). `docs/dependencies.md` does not list it; the closest row is
  Trivy's, "Apache-2.0; only run, never shipped". Nothing in the repository references Keycloak.
- **`fixtures/MockApi`,** built from this checkout by its own Dockerfile and configured only by
  environment: `MockApi__Issuer`, `MockApi__MetadataAddress`, `MockApi__App1Client`,
  `MockApi__App2Client` and, in one stage, `MockApi__FragmentClients`.
- **`rig.py`** in a `python:3.12-slim` container, standard library only: it makes the realm, signs
  in as the stand-in's one user by answering the issuer's sign-in form, runs the grants, and sends
  requests to the mock API over a socket it writes byte for byte.

The shared namespace is forced by the fixture, not chosen: the mock API binds `127.0.0.1`
(`fixtures/MockApi/MockApiHost.cs:95`), so a published port cannot reach it, and the issuer must be
one URL for the party that mints and the party that validates. The issuer was therefore
`http://127.0.0.1:8080/realms/workstation` for both. Plain HTTP worked because the mock API sets
`RequireHttpsMetadata = false` (`MockApiHost.cs:116`).

Two clients were registered at the stand-in:

- `app1-gateway`, standing for the app's client as the gateway would hold it: confidential, the
  code grant with PKCE (S256), one redirect, `https://app1.spa-poc.test:8443/signin-oidc`.
- `orders-tooling`, the second client: public, the code grant with PKCE (S256), one redirect,
  `http://127.0.0.1/callback`, and the device grant enabled.

Every password and the app client's secret were generated at run time, lived in shell variables and
container environments, and were written nowhere. The script prints claim names, the values of
seven claims that name no person (`iss`, `aud`, `azp`, `client_id`, `scope`, `token_use`, `typ`),
header names, status codes, the mock API's own JSON answers and a few words of the issuer's error
pages; `transcript.txt` beside it is the run's output. Through `/whoami`'s answer the transcript
also holds the `sub` of the stand-in's one user, an identifier the issuer generated for a user
that existed only for the length of the run. It holds no token, code, state value, cookie,
secret or password.

### 4.2 What the mock API needed of the token

With the listener admitting `app1-gateway`, a token was minted through that client and sent as
`GET /whoami` to port 5080, first stock and then after each of three protocol mappers was added at
the issuer:

| Token | Claims of interest | `GET /whoami` on `orders` |
| --- | --- | --- |
| None | | `401` `invalid_token` |
| Stock | `aud` `account`; `azp`; no `client_id`; no `token_use`; `scope` holding the requested scope | `401` `invalid_token` |
| + an audience mapper | `aud` now holds `https://orders.spa-poc.test` and `account` | `401` `invalid_token` |
| + a hard-coded `token_use` `access` | as above, with `token_use` | `403` `client_not_admitted` |
| + a hard-coded `client_id` equal to the client's id | as above, with `client_id` | `200`, naming the client, the subject, the scopes and the audience |

Read against the code, the three steps are `ValidAudiences` (`MockApiHost.cs:136-137`), the
`token_use` check in `OnTokenValidated` (`:142-153`), and `ClientOf` reading only `client_id`
(`fixtures/MockApi/Routes.cs:186`). The mock API answers a failed validation with a bare `401`
and no `WWW-Authenticate` header, so which check refused a token cannot be told from the response:
the attribution above is the order of the steps plus the code.

So a stock token from this issuer was refused by the fixture for three reasons, and they are not
of one kind. The audience is the upstream contract's own check ("`aud` equals the API's identifier
when resource binding is on"), and meeting it was configuration at the issuer. The other two are
the fixture's and Cognito's: the contract makes `token_use` conditional on Cognito and the fixture
does not, and the contract names `client_id` without saying what an API does where the provider
names the client otherwise.

A third Cognito shape was read and not executed: `ScopesOf` splits one `scope` string on spaces
(`Routes.cs:189-191`). The stand-in's `scope` is such a string, so no step of the ladder turned on
it; a provider whose scope is an array (section 3) was not tried.

### 4.3 Before and after admission

Each stage minted a fresh token through each client and sent the same requests. The two tokens
carried the same 22 claim names; the values that differed were `azp`, `client_id`,
`allowed-origins`, `jti` and `sid`. The time claims (`iat`, `exp`, `auth_time`) were equal only
because the two sign-ins fell in the same second.

| Mock API configuration | Token from `app1-gateway` | Token from `orders-tooling` |
| --- | --- | --- |
| `App1Client=app1-gateway` (before admission) | `/whoami` `200`; `/pad` `200`; `/admin` `403` `insufficient_scope` | `/whoami` `403` `client_not_admitted`; `/pad` `403` `client_not_admitted`; `/admin` `403` `client_not_admitted` |
| The same, with `FragmentClients=orders-tooling` | unchanged | `/whoami` `403` `client_not_admitted`; **`/pad` `200`**; `/admin` `403` `client_not_admitted` |
| `App1Client=orders-tooling`, `App2Client=orders-tooling` (after admission) | `/whoami` `403` `client_not_admitted` | **`/whoami` `200`**, naming `orders-tooling`; `/pad` `200`; `/admin` `403` `insufficient_scope`; `reports` `/whoami` `403` `insufficient_scope` |

In every stage an ID token sent as the bearer and an access token with one character of its
signature changed both got `401` `invalid_token`.

Facts about admission in the fixture:

- **It is start-up configuration.** Each change above was a new container. `ClientAdmission.Admit`
  changes it in a running process (`fixtures/MockApi/ClientAdmission.cs:41-57`), and only code that
  holds the `MockApiHost` can call it, which is the harness (F-07).
- **One client per listener.** `MockApiOptions.FromConfiguration` reads one id for `orders` and one
  for `reports` (`fixtures/MockApi/MockApiOptions.cs:75`). Admitting the second client on `/whoami`
  meant replacing the app's client, which was then refused. `MockApi:FragmentClients` adds clients
  on `/pad` only (`:86-98`).
- **Admission is checked before scope.** An unadmitted client learns nothing of the route's scope
  (`Routes.cs:156-173`): the second client's `/admin` call was `client_not_admitted` before
  admission and `insufficient_scope` after.
- **The proof cell sets the three admission keys from the apps root's state**
  (`infra/envs/poc/platform/main.tf:137-145`, beside `MockApi__Issuer`), so a second client there
  is a platform deployment. Read only.

### 4.4 The second client's two grants, and what the app's client refuses

- **The code grant with PKCE and a loopback redirect.** The client registered
  `http://127.0.0.1/callback`; requests with `http://127.0.0.1:53682/callback`, with another port
  and with no port were each answered with a code and then a token. Another path on the same host,
  and `http://localhost:53682/callback`, were refused at the authorization endpoint (`400`,
  "Invalid parameter: redirect_uri").
- **The device authorization grant.** The first request, with no PKCE parameters, was refused
  (`400` `invalid_request`, "Missing parameter: code_challenge_method"): this issuer applies the
  client's PKCE requirement to the device grant. With a challenge, the device endpoint answered
  `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `interval` (5 s) and
  `expires_in` (600 s); a poll before approval got `400` `authorization_pending`; after the script
  signed in at the verification page and accepted the grant page, the poll returned a token whose
  claims matched the code grant's, and `GET /whoami` with it got `200`.
- **The app's confidential client without its secret**, which is the team's position: the code
  exchange got `401` `unauthorized_client`, and an authorization request naming a loopback redirect
  the client never registered was refused at the authorization endpoint.

Both grants ended in a person's sign-in. In the rig a script answered the issuer's HTML forms; no
browser was driven and no password grant was used. The issuer's administration API was used once,
with a password grant on its own administration client, to create the realm, the clients, the scope
and the user.

### 4.5 The gateway's request, by hand

What `rig.py` wrote on the socket to `127.0.0.1:5080`, and what the mock API's `/echo` reported as
arrived (with `App1Client=orders-tooling`):

```text
POST /echo?page=2 HTTP/1.1          <- the path with /api/orders already removed
Host: 127.0.0.1:5080                <- the upstream's own authority
Accept: application/json
Authorization: Bearer <the access token>
X-Forwarded-For: 203.0.113.7
X-Forwarded-Proto: https
X-Forwarded-Host: app1.spa-poc.test:8443
traceparent: 00-<32 hex>-<16 hex>-01
Content-Type: application/json
Content-Length: 14
Connection: close
```

`/echo` answered `200` with method `POST`, path `/echo`, query `?page=2`, the body unchanged, and
these header names: `Accept`, `Authorization` (redacted by the fixture itself), `Connection`,
`Content-Length`, `Content-Type`, `Host`, `X-Forwarded-For`, `X-Forwarded-Host`,
`X-Forwarded-Proto`, `traceparent`.

Three things the hand-made request shows, and one it cannot:

- The API took the three forwarding headers as written. The mock API reads none of them
  (`MockApiHost.cs:104-107` switches the framework's forwarded-headers handling off), so their
  values changed nothing; an API that does read them is trusting the sender, which on a
  workstation is the developer.
- `traceparent` is any well-formed W3C value. Through a gateway it carries the trace id of the
  gateway's request line (`ApiTelemetryTests.cs:87`), which is what an API owner hands an operator.
  By hand it joins nothing.
- `Host` is the upstream's own authority; the app's host arrives only in `X-Forwarded-Host`
  (asserted for the gateway in `tests/Platform.Proxy.Tests/RequestHeaderTests.cs:88-96`).
- It cannot show the browser's other headers. The gateway removes a named set and a prefix and
  lets everything else through (`RequestHeaderTests.cs:110-116`, "A header the contract does not
  name still reaches the upstream"), so a real call also carries the browser's `User-Agent`,
  `Accept-Language`, `Origin`, `Referer` and `Sec-Fetch-*`.

### 4.6 What the API needed from outside itself

The issuer logged every request with its `User-Agent`; the rig named itself, so every other request
came from the mock API. At each stage the script counts the log three ways, and the lines the rig
sent and the lines it did not add up to every line (at the end, 68 and 18 of 86). Over the whole
run the lines the rig did not send were:

```text
GET /realms/workstation/.well-known/openid-configuration -> 200, User-Agent "Microsoft ASP.NET Core JwtBearer handler"
GET /realms/workstation/protocol/openid-connect/certs    -> 200, User-Agent "Microsoft ASP.NET Core JwtBearer handler"
```

Nine of each, across three mock API containers. When they were fetched:

- none after the mock API had started and before any request reached it;
- none after one request with no `Authorization` header (`401`);
- one of each after the first stage, in which the `orders` listener alone had been sent four
  bearer tokens, one after another.

So a listener fetches once it has been sent a bearer token, not at start-up and not for a request
that carries no token, and it did not fetch again for the three tokens that followed. The count was
taken at the end of the stage, so that the first of the four tokens caused the fetch is an
inference. The total is consistent with one fetch per listener that was sent a token and one
further fetch per container after the token with a changed signature; that attribution too is an
inference from the counts, not something the log states.

No gateway ran, and nothing else was in reach: the only containers were the issuer, the mock API
and the rig, on a network with no route out (section 4.1), and the mock API references no
`Platform.*` project (check A-02; `fixtures/MockApi/MockApi.csproj`). The API's whole dependency
on anything outside itself was reach to the issuer's discovery document and keys, under the exact
`iss` its tokens carry. The log shows what the mock API asked of the issuer; that it asked nothing
of anyone else rests on the network having no other party on it, not on a capture of its traffic.

## 5. The hermetic run: which response headers the gateway's proxy removes today

`ReservedHeaderProbe.cs` in the rig directory is a throwaway xUnit class, modelled on
`tests/Gateway.SecurityTests/Negative/UpstreamResponseTests.cs` and its `HostileUpstream`. It was
copied into `tests/Gateway.SecurityTests/Negative/`, run with `dotnet test --project
tests/Gateway.SecurityTests --filter-class "*ReservedHeaderProbe"`, and deleted; it is committed
only as text beside this finding and is in no project. It starts the composed gateway of the
hermetic cell with an upstream on a bare socket that sends every header the contract row names,
signs the harness's scripted browser in, calls the API route, and reads the response that client
received. It first reads the upstream with no gateway in the way and holds it to sending all of
them.

"The browser" in this section is `tests/Gateway.TestHarness/TestBrowser.cs`: an HTTP client that
keeps cookies per host and sends the Fetch Metadata headers a browser would. It runs no script and
acts on no header, so the run shows which headers the gateway's response carried, not what a
browser then does with `Clear-Site-Data` or the other three.

Both cases passed, and the observation was the same on a `200` and on a `500`:

| Header the upstream sent | In the gateway's response to the scripted browser |
| --- | --- |
| `Set-Cookie` | removed |
| `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials` | removed |
| `Clear-Site-Data` | **present, as the upstream wrote it** |
| `Service-Worker-Allowed` | **present, as the upstream wrote it** |
| `NEL` | **present, as the upstream wrote it** |
| `Report-To` | **present, as the upstream wrote it** |
| `X-Upstream-Marker` (a control) | present |

This matches the code: `UpstreamHeaders.cs:63` removes `Set-Cookie` on every status and `:69-78`
removes the `Access-Control-` prefix; no tracked file under `src/`, `tests/`, `fixtures/` or
`client/` names any of the other four (`git grep`). The contract row has listed all six since the
ticket "[Reserve site-data clearing, worker scope and origin reporting to the gateway][t-reserve]"
landed; removing the four in code is the open ticket "[Strip upstream browser-control headers on
every proxy response][t-strip]". Until it lands, the contract row describes more than the gateway
does.

The existing tests for the two that are removed were also run and passed: `UpstreamResponseTests`
(5 cases) and `tests/Platform.Proxy.Tests` `ResponseHeaderTests` and `RequestHeaderTests` (26).

## 6. What a direct call cannot show

From the reading, with the one executed row marked. A call sent straight to an API on a
workstation shows the API's own answer. A call through a gateway differs in these ways:

| What the gateway does | Where it is written | Seen in a direct call |
| --- | --- | --- |
| Removes `Set-Cookie` and `Access-Control-*` from the response, on any status | `contracts/upstream-contract.md:15`; `UpstreamHeaders.cs:63-78`; executed in section 5 | No: the API's own headers arrive. An API that sets a cookie or a CORS header appears to work |
| Is to remove `Clear-Site-Data`, `Service-Worker-Allowed`, `NEL` and `Report-To`; does not yet | `upstream-contract.md:15`; the ticket "[Strip upstream browser-control headers on every proxy response][t-strip]"; executed in section 5 | No |
| Overwrites `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` and `Strict-Transport-Security` with its own | `contracts/http-contract.md:216-226` | No: the API's own values, or none, arrive |
| Answers `504` `upstream_timeout` when the API stays silent past `timeoutSeconds` before its response headers, and `502` `upstream_unavailable` when it cannot be reached or goes silent after the headers and before the first body byte | `upstream-contract.md:52-63`; `registry.schema.json:170-174` | No: a direct caller waits as long as its own client does |
| Passes a redirect through to the browser and never follows it | `upstream-contract.md:15`; ADR-0006 | Partly: the `3xx` is visible, but not what a browser on the app's origin then does with it under the app's policy |
| Answers `404` `unknown_api` when the app lists no API under the name, "and no upstream sees the request" | `upstream-contract.md:56` | No: the route exists only in the registry |
| Holds a fixed number of HTTP/1.1 connections per task for each of an app's APIs | `upstream-contract.md:64-69` | No |
| Sends only what the request gate, the session and the CSRF check let through | `contracts/request-gate.md`, `contracts/http-contract.md` | No: every direct call arrives |
| Lets the browser's other request headers through, and removes a named set and a prefix | `upstream-contract.md:13`; `RequestHeaderTests.cs` | No: a hand-made request carries what its author wrote |
| Refreshes the token one minute before it expires, so an API sees a token change within a session | `identity-provider-contract.md:46` | No: a hand-held token simply expires (300 s on the stand-in) |

A direct call does show, without a gateway: the API's token validation, its admission and scope
decisions, its handling of the path with the prefix already removed, and what it does with the
three forwarding headers and `traceparent`.

## 7. What a deployed route to a workstation would take

Reading only. Nothing here was executed, and no cell was read.

- **A literal origin in `Policy:AllowedUpstreams`, by deployment.** An entry's upstream "is allowed
  when its origin equals one of these, compared as origins"
  (`contracts/platform-config.schema.json:102-110`); the validator refuses any other (`src/Platform.Registry/RegistryValidator.cs:171`, `:249`); Phase
  1 holds literals, and patterns are a Phase 2 item (`contracts/registry.schema.json:168`). The
  setting is platform configuration, which the image reads as environment variables
  (`contracts/runtime-contract.md:19-22`), so a workstation's address is added by whoever deploys
  the gateway, once per address.
- **An operator's registry write.** `apis[].upstream` is "One origin: scheme and authority only"
  (`registry.schema.json:165-168`), in an entry the operator owns from the handoff
  (`docs/runbooks/onboarding.md:165-167`). The team has no access to the registry (`:184`).
- **A network path from the task to the workstation.** The runtime contract lists "Each upstream
  origin a registry entry names" among what the environment carries (`runtime-contract.md:133-134`)
  and says nothing of how it is reached. `https` upstreams are admitted by the schema; the map's
  decision ticket records them as not proved.
- **One upstream per app and API name, for every user.** Routes are "generated from the registry:
  host plus `/api/{name}/**` to a fixed upstream" (ADR-0006, decision). No request input selects a
  destination, so while the entry names a workstation, every session on that host is sent there.
- **Real users' tokens delivered there.** The route carries "the access token of the token set the
  route belongs to" (`upstream-contract.md:12`), for whoever is signed in. "One token per app"
  (`:22-30`) means that token is also good at the app's other upstreams.
- **And, until "[Strip upstream browser-control headers on every proxy response][t-strip]"
  lands,** an upstream on that route can set the four reserved response headers for the app's
  origin (section 5).

## 8. The options these facts leave

This finding decides nothing. For the ticket "[The upstream loop: where an API owner's token comes
from, the gateway's request by hand, and whether a cell may route to a workstation][t-loop]", the
facts above leave these, each with what it rests on:

- **A second client at the estate's provider.** A public client with a loopback redirect is
  documented for Cognito, Entra ID and Keycloak, and the device grant for every provider read but
  Cognito (section 2); both are shown in shape in sections 4.3 and 4.4. It needs a registration by whoever runs the provider, a
  person signed in as one of the estate's users, and an API owner who admits that client id where
  they choose. Its token differs from the app's in the client claim (section 3). The device grant
  is not documented for Cognito.
- **A stand-in issuer on the workstation that the API trusts by configuration.** Shown in shape in
  section 4. It needs no estate and no person's account. It needs the API to take its issuer and
  its admitted clients from configuration, an issuer whose tokens carry what the API reads, and an
  API deployment in which that configuration can never be the stand-in's. The stock token of the
  one issuer tried did not carry what the mock API reads (section 4.2).
- **Saying nothing.** The contracts as written give an API owner a client id and an audience, and
  no way to exercise either before a gateway routes to the API (section 1).
- **The gateway's request by hand** is eleven lines (section 4.5); what it leaves out is section 6.
- **The mock API as a worked example** carries three Cognito shapes (the client read only from
  `client_id` and `token_use` required of every token, both executed; `scope` read as one string,
  read only) and a one-client-per-listener admission (sections 4.2 and 4.3).
- **A route from a cell to a workstation** is section 7's list.

## 9. What a test would have to hold

The runs in sections 4 and 5 were by hand, and no test holds them as run. Tests in the repository
already hold part of what they showed:

- In the hermetic tier, against the test identity provider, `fixtures/Fixtures.Tests/MockApiTests.cs`
  holds the mock API's refusals (no token, an ID token as the bearer, a token signed with an
  unpublished key, an expired token, a token whose `iss` is another issuer's, an unadmitted
  client, a missing scope) and admission while it runs, and
  `tests/Gateway.SecurityTests/Negative/UpstreamResponseTests.cs` holds the removal of `Set-Cookie`
  and `Access-Control-*` on any status.
- `tests/e2e` drives `/whoami` and the `client_not_admitted` refusal through a gateway, and its
  deployed tier does so against Cognito. None of `tests/e2e` was run here.

A search of the tracked files under `tests/` and `fixtures/Fixtures.Tests/` (the terms are in
section 10) found no test that points the mock API at an issuer other than those two, none that compares two
clients' tokens for one user, scope and audience, none that counts what an upstream fetches from
its issuer, and none that names any of the four reserved headers. If a decision makes any of it a
promise, these are the observations a test would assert:

- An upstream configured with an issuer and an allowlist, and nothing from a gateway, answers
  `200` to a request shaped as `upstream-contract.md:12` states, carrying a token whose client is
  on the allowlist; and `403` `client_not_admitted` to the same request with a token from another
  client of the same issuer, for the same user, scope and audience.
- The two tokens differ in the client claim and not in `iss`, `aud` or the scope.
- The upstream fetches the issuer's discovery document and keys and makes no other outbound call,
  and it answers with no route to anything but its issuer.
- An ID token, a token with a changed signature, an expired token and a token from another issuer
  are each `401`. (Expiry and another issuer were not run here; `fixtures/Fixtures.Tests/
  MockApiTests.cs` holds them against the test identity provider.)
- For section 5: the four reserved headers do not reach the browser, on any status. That is the
  test of "[Strip upstream browser-control headers on every proxy response][t-strip]", and the
  probe's four "arrives" assertions turned round.

What a hermetic test cannot show: that a provider refuses a second client a scope it was not
granted. The test identity provider copies the request's scope into the token
(`research/testidp-n-clients-one-host`, section 4).

## 10. What was executed and what was read

**Executed**, all on 2026-12-18, on this workstation, from a worktree of `ff37cff6`:

- `docs/research/token-for-an-api-on-a-workstation/run.sh`, four times; the fourth run's output is
  `transcript.txt`. The first run created each client with an explicit scope list, which replaced
  the realm's default scopes and produced a token with no `sub`; the second corrected that and
  showed the device grant's PKCE refusal; the third was the writer's reported run, on Docker's
  default network. The fourth was the checker's, with three additions to the script: an internal
  network and a check from inside it that nothing outside answers, one request with no token
  before any other, and a count of the issuer's access log beside each filtered listing. Its
  outcomes equal the third run's line for line, the generated id of the stand-in's user apart.
  The run covers: the realm and two clients at Keycloak 26.8.3; the code grant with PKCE through
  both clients; the device grant through the second; the loopback redirect cases; the app's
  client without its secret; the mapper ladder; the three admission configurations of
  `fixtures/MockApi`; the hand-made requests, `/echo` included; and the issuer's access log.
- `docker build -f fixtures/MockApi/Dockerfile`, from the worktree.
- `ReservedHeaderProbe` through `tests/Gateway.SecurityTests` (2 cases, passed), twice: by the
  writer and again by the checker, with the same table each time. The copy under `tests/` was
  deleted after each run.
- `dotnet test` on `UpstreamResponseTests` (5, passed), on `tests/Platform.Proxy.Tests`
  `ResponseHeaderTests` and `RequestHeaderTests` (26, passed), and on
  `tests/Gateway.IntegrationTests` `InboundTraceContextTests` and `ApiTelemetryTests` (9, passed),
  by the writer and again by the checker.
- Every container and the network a run started were removed by the script's exit trap, by id. No
  host port was published, no system file or trust store was touched, and no process a run did
  not start was stopped.

**Checked**, 2026-12-18, by a second agent that did not write the finding:

- Every repository line the finding cites was opened at `ff37cff6`.
- Every phrase quoted from an outside page was searched for in that page's text, fetched with
  `curl` and stripped of markup. All were found; three only once the spaces a page puts round its
  code words were allowed for.
- The rig and the probe were re-run as above, and the existing tests cited.
- What the check changed: answer 6 and section 4.2 no longer count
  the audience as a Cognito shape or the scope format as executed; "the browser" of section 5 is
  named as the harness's HTTP client; the PingFederate row of section 3 quotes Ping's sentences
  and not an earlier finding's summary of them; one sentence about Entra ID's device grant, one
  about the G0 run and one about what tests hold were narrowed to what their sources say.

**The limits of what was executed:**

- One macOS workstation, and runs by hand, the reported ones made twice. None of it is held by a
  test, and none of it is evidence for a gate.
- One stand-in issuer, configured by the rig. Its behaviour is that issuer's at that version and
  says nothing of Cognito, Entra ID, Okta, Auth0 or PingFederate.
- No browser engine. The stand-in's sign-in pages were answered by a script, and the hermetic
  probe read the gateway's response with an HTTP client. Playwright's builds, which are not the
  shipped browsers, were present and not used.
- The mock API is a fixture. What it accepts and refuses is not what an adopter's API does.

**Not executed, and why:**

- Anything against AWS, Cognito or the deployed cell: ruled out by the map, and the connector
  failed.
- Anything against PingFederate: the repository's rule (`AGENTS.md`, and the ticket
  "[PingFederate results in a public repository: which agreement governs the evaluation licence,
  and what may be published][t-ping]").
- Entra ID, Okta and Auth0: no tenant; documentation only.
- A route from a gateway to a workstation: the ticket asks for reading only.
- A browser: the sign-in forms were answered by a script. A provider that requires a second factor
  or a script-resistant page was not modelled.
- Token expiry, and a token from a second issuer, against the mock API.
- A provider whose `scope` claim is an array, against the mock API.
- Two clients of one Cognito pool compared for the same user, scope and audience.
- The providers' own command-line tools: none was run. A token command's page was read for the
  Azure CLI and the Auth0 CLI, and none for Cognito, Okta, Keycloak or PingFederate.
- A public client and a loopback redirect at Okta and Auth0: not read.

**Read in the repository**, at `ff37cff6`, on 2026-12-18: `contracts/upstream-contract.md`;
`contracts/identity-provider-contract.md`; `contracts/http-contract.md` ("Response headers");
`contracts/runtime-contract.md` (configuration form, the environment list);
`contracts/registry.schema.json` (`$defs/api`); `contracts/platform-config.schema.json`
(`AllowedUpstreams`); `docs/runbooks/onboarding.md` (steps 1 to 3, "What the app team supplies and
gets back"); ADR-0006 (context and decision); `fixtures/MockApi` (every file);
`src/Platform.Proxy/UpstreamHeaders.cs`; `src/Platform.Registry/RegistryValidator.cs` (the two
lines cited); `infra/envs/poc/apps/main.tf:60-160` and the fragment client's lines;
`infra/envs/poc/platform/main.tf:124-145`; `infra/modules/idp-cognito/main.tf` (resource list and
the test-user lines); `tests/Platform.Proxy.Tests/RequestHeaderTests.cs`, `ResponseHeaderTests.cs`,
`PlantingUpstream.cs`; `tests/Gateway.SecurityTests/Negative/UpstreamResponseTests.cs`,
`HostileUpstream.cs`; `tests/Gateway.IntegrationTests/Functional/ApiTelemetryTests.cs` (the lines
cited); `tests/Gateway.TestHarness/TestBrowser.cs` (its summary);
`fixtures/Fixtures.Tests/MockApiTests.cs` (the test names); `contracts/test-ids.md:63`;
the file names `git grep` gives under `tests/e2e` for `whoami` and `client_not_admitted`;
`docs/dependencies.md` (headings and licence rows); `docs/plan/04-tests.md` (F-07).

**Searched in the repository**, at `ff37cff6`, on 2026-12-18, with `git grep` over tracked files,
case ignored. A search that finds nothing shows only that these words are absent:

- under `src/`, `tests/`, `fixtures/` and `client/`: `Clear-Site-Data`, `Service-Worker-Allowed`,
  `Report-To`, `NEL`. No hit.
- under `src/`: `traceparent`. No hit.
- under `contracts/`, `docs/runbooks/` and `docs/adr/`: "second client", "tooling client", "device
  grant", "device authorization grant", "loopback redirect", "stand-in issuer", "developer's
  token". One hit, `contracts/test-ids.md:63`.
- under `tests/` and `fixtures/Fixtures.Tests/`: `keycloak`, "second issuer", "another issuer",
  `IssuerOverride` (two hits, both a fault switch that changes a token's `iss` so that it is
  refused); "two clients", "claims differ" (one hit, a comment on two apps' tokens); names for a
  count of discovery or key requests (no hit).
- callers of `.Admit(`: test projects and `tests/Gateway.TestHarness` only.

**Read on the tracker**, 2026-12-18: this ticket; its map; the decision ticket "[The upstream
loop: where an API owner's token comes from, the gateway's request by hand, and whether a cell may
route to a workstation][t-loop]"; and the state of "[Strip upstream browser-control headers on
every proxy response][t-strip]" (open) and of "[Reserve site-data clearing, worker scope and
origin reporting to the gateway][t-reserve]" (closed).

**Read from earlier research branches**, 2026-12-18, and cited instead of redone:
`research/testidp-n-clients-one-host` (section 4, the claim table per client and the G0 Cognito
claim set); `research/onboarding-client-requirements` (answer in brief, "Scopes and audience",
"Ping's documentation"); `research/development-run-what-exists` (section 6, the mock API run by
hand); `research/pingfederate-test-users-and-claims` (its Method, answer 2 and section 2.6, for
the access token manager's claims; that finding is from Ping's documentation only, and it says
so). The headings of `research/local-tier-stack-for-an-external-issuer` and
`research/cognito-app-clients-one-pool` were read and neither was used.

**Read outside**, 2026-12-18. The Cognito and Entra ID pages were returned as the page's text.
Pages marked (summary) were first read through a fetch tool that summarises a page; each phrase
quoted from them in this finding was then checked against the page's own text, fetched directly
with `curl` and stripped of markup, and each was found there word for word.

- Amazon Cognito: [Understanding the access token][cog-at]; [Application-specific settings with
  app clients][cog-clients]; [The token endpoint][cog-token]; [InitiateAuth][cog-init].
- Microsoft Entra ID: [Access token claims reference][entra-claims]; [Redirect URI best practices
  and limitations][entra-reply]; [OAuth 2.0 device authorization grant][entra-device]; the Azure
  CLI's [az account][az-account] (the `get-access-token` entry only, from the page's text).
- Okta: [OAuth 2.0 and OpenID Connect overview][okta-overview] (summary); [Device authorization
  grant][okta-device] (summary).
- Auth0: [Access token profiles][auth0-profiles] (summary); [Device authorization
  flow][auth0-device] (summary); the Auth0 CLI's [auth0 test token][auth0-cli] (the description
  and flags, from the page's text).
- Keycloak: [Securing applications: OIDC layers][kc-oidc] (summary); `LICENSE.txt` at tag `26.8.3`
  of `github.com/keycloak/keycloak`; the tag list of `quay.io/keycloak/keycloak`.
- [RFC 9068][rfc9068], sections 2.1 to 2.2.3 (summary).
- PingFederate, documentation only: [Configuring OAuth clients][pf-clients], 13.1 (summary);
  [Grant types][pf-grants], 13.1 (summary); [Configuring an access token management
  instance][pf-atm], 13.1 (four field descriptions, from the page's text); and a search of
  `docs.pingidentity.com` that found the first two. No product behaviour is recorded.

[cog-at]: https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html
[cog-clients]: https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-client-apps.html
[cog-token]: https://docs.aws.amazon.com/cognito/latest/developerguide/token-endpoint.html
[cog-init]: https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html
[entra-claims]: https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference
[entra-reply]: https://learn.microsoft.com/en-us/entra/identity-platform/reply-url
[entra-device]: https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code
[okta-overview]: https://developer.okta.com/docs/api/openapi/okta-oauth/guides/overview/
[okta-device]: https://developer.okta.com/docs/guides/device-authorization-grant/main/
[auth0-profiles]: https://auth0.com/docs/secure/tokens/access-tokens/access-token-profiles
[auth0-device]: https://auth0.com/docs/get-started/authentication-and-authorization-flow/device-authorization-flow
[auth0-cli]: https://auth0.github.io/auth0-cli/auth0_test_token.html
[az-account]: https://learn.microsoft.com/en-us/cli/azure/account
[kc-oidc]: https://www.keycloak.org/securing-apps/oidc-layers
[rfc9068]: https://www.rfc-editor.org/rfc/rfc9068.html
[pf-clients]: https://docs.pingidentity.com/pingfederate/13.1/administrators_reference_guide/pf_configuring_oauth_clients.html
[pf-grants]: https://docs.pingidentity.com/pingfederate/13.1/introduction_to_pingfederate/pf_grant_types.html
[pf-atm]: https://docs.pingidentity.com/pingfederate/13.1/administrators_reference_guide/pf_configuring_access_token_management_instance.html
[t-ping]: https://github.com/adammedford/spa-platform/issues/1269
[t-reserve]: https://github.com/adammedford/spa-platform/issues/1680
[t-strip]: https://github.com/adammedford/spa-platform/issues/1681
[t-loop]: https://github.com/adammedford/spa-platform/issues/1893
