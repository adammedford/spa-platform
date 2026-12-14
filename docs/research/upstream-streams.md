# Upstream streams: a WebSocket upgrade and a server-sent events response through the gateway today

- **Ticket:** #1684, "Upstream streams: what a WebSocket upgrade or a server-sent events response does through the gateway today", a `wayfinder:research` child of map #1672 (mature-release residuals).
- **Date:** 2026-12-13
- **Branch:** `research/upstream-streams`, cut from origin/main at `df5768d8725c2012ae6969abd97ae2422583fbe2`. Every `file:line` below is at that commit.
- **Method:** I read the gateway's request gate, proxy configuration and header rules on origin/main. I read the YARP 2.3.0 sources at the `v2.3.0` tag, the version `Directory.Packages.props:27` pins, and the Microsoft Learn and AWS pages cited below. I then ran one hermetic probe: the real composition (`Program.cs` on Kestrel) inside `tests/Gateway.TestHarness`'s `GatewayHarness`, with the test identity provider, a real signed-in session, and a tiny loopback upstream that accepts a WebSocket and streams `text/event-stream`. The probe sent its requests over a raw `TcpClient` that wrote the request line and `Host` itself. The probe file was throwaway and is not committed. **Not done:** no browser was driven, so what a browser sends on a WebSocket handshake is taken from the specs and docs, not observed. No ALB was in the path. The probe's upstream was `http://`, so YARP's HTTP/2 outbound attempt for an `https://` upstream was not run. That untested branch is the deployed one: Phase 2 registers `https` upstreams only (`contracts/registry.schema.json:168`). Inbound HTTP/2 (extended CONNECT) was not run. No AWS and no PingFederate.
- **Review.** Three adversarial reviews checked this finding against the code, the YARP 2.3.0 sources and the docs. None refuted a claim. Their citation fixes, omissions and an independent bare-YARP run are folded in below, and each is marked where it is used.

## Answer in brief

1. **A WebSocket upgrade on `/api/{name}` meets the `/api/**` row of the request gate**, the same row any API call meets: `Sec-Fetch-Site` must be exactly `same-origin` (rule `gate.fetch-site`), and `Origin`, when sent, must equal the app origin (rule `gate.origin`). `Sec-Fetch-Mode: websocket` is not read. The handshake is a `GET`, so antiforgery does not apply. A session is required, as for any API call. **Whether the app's own page can open a socket at all therefore turns on its browser sending `Sec-Fetch-Site: same-origin` on the handshake.** The WebSockets standard makes the handshake an ordinary Fetch request (mode `websocket`, credentials `include`), which implies it carries Fetch Metadata like any other request, but no browser was observed. If a browser omitted the header, its own page would be refused under `gate.fetch-site` and no browser socket would open. **This is open, not settled.** Until a real browser is observed, the #1683 line should not say that WebSockets are forwarded; it should say they pass the `/api` gate only when the browser sends `Sec-Fetch-Site: same-origin` on the handshake, and are refused otherwise. One `new WebSocket(...)` from a browser to a local listener that prints the handshake headers settles it.
2. **YARP forwards the upgrade once the gate has passed it.** It proxies WebSockets by default, and nothing in `src/` switches that off. In the probe, a raw client sending `Sec-Fetch-Site: same-origin` with a session got `101 Switching Protocols`. The upstream received the upgrade with the gateway's `Authorization: Bearer` attached, with no `Cookie`, and with the browser's `Origin` passed through. Frames were echoed both ways.
3. **The gateway's own gate stands between a cross-site page and an authenticated socket.** In the probe, a cross-site handshake and a sibling app's (`same-site`) handshake were refused `403 origin_rejected` under `gate.fetch-site`. A handshake with `same-origin` but a foreign `Origin` was refused under `gate.origin`. A handshake with no `Sec-Fetch-Site` was refused under `gate.fetch-site`. None reached the upstream. No antiforgery token applies to a `GET` handshake, so those two header rules are the only CSRF-class control in front of a socket. The upstream needs no `Origin` check of its own against a cross-site page, although it does receive `Origin` unstripped if it wants to add one.
4. **A `text/event-stream` response streams.** It is not buffered: YARP turns response buffering off, and each event reached the client within a few milliseconds of the upstream writing it.
5. **The entry's `timeoutSeconds` ends both kinds of stream, as an idle limit.** It is YARP's `ActivityTimeout`, restarted on every read and write. It bounds silence, not length. A stream that keeps sending is never cut by it: the probe's stream ran 7.5 s under a 3 s limit. A stream silent for `timeoutSeconds` is cut abruptly, without a closing chunk or a close frame. An upstream that sends its headers and then nothing before its first body byte gets `502 upstream_unavailable` at `timeoutSeconds`, because YARP holds the headers until the first body byte. A client that disconnects ends the upstream call at once. In the cell, the ALB's 60 s idle default and a task roll (30 s drain, 25 s shutdown) bound streams as well (read, not run). No Kestrel or ASP.NET timer ends a stream mid-response.
6. **An open socket outlives the removal of the session that opened it.** The probe removed the app's sessions from the store (`ISessionStore.RemoveAppAsync`) while a socket was open, and the next frame was still echoed. A new handshake on the same cookie was refused 401. `/bff/logout` itself was not exercised, and an event stream was not tested this way; that both behave the same is inferred from the code, which checks the session and attaches the token once, at the start of the forward.
7. **Question 3: a fact for the Not-supported line, not a security finding.** No request a browser can produce from another origin, or from a sibling app, gets a socket or a stream. The residuals are three: a socket or stream to an HTTP/1.1 upstream probably holds one of the API's 64 upstream connections for as long as it is not silent (inferred, not measured); an open socket survives the removal of its session; and inbound HTTP/2 WebSockets would get 405. Of the three, the second is the closest to a finding: no contract accepts it, and none asks the upstream to bound a socket by the token's lifetime. Only the user who already held the session can use such a socket, so it is a session-termination limitation, not a way in for a third party. Whether a browser sends `Sec-Fetch-Site` on a handshake, and so whether an app's own page can open a socket at all, is still unobserved (point 1). Each is a fact for the support statement (#1683), and an input to the separate decision on rejecting them on purpose (#1676 Q11, Q21).

## 1. A browser `GET` with `Upgrade: websocket` to `/api/{name}`

### Which request-gate rule it meets

- The gate classifies the path by shape. Any `/api/**` path, or `/fragments/{seg}/api/**` path, is `Row.Api` (`src/Platform.Security/RequestGate.cs:145-151`, `src/Platform.Security/ApiPaths.cs:19-21`). The gate reads no `Upgrade`, `Connection` or `Sec-Fetch-Mode` header for this row. `Sec-Fetch-Mode` is read only by `IsDocumentNavigation`, for `/bff/login` and `/bff/chain` (`RequestGate.cs:348-350`).
- No path reaches YARP without meeting this row. Every generated route is `{apiPrefix}/{name}/{**rest}`, with the prefix `/api` or `/fragments/{id}/api` (`src/Platform.Proxy/RegistryProxyConfig.cs:102`, `:114`). `ApiPaths.IsApi` matches both shapes case-insensitively (`ApiPaths.cs:19-21`; `src/Platform.Security/PlatformPaths.cs:81-99`), a superset of the route patterns. The gate runs before routing (`src/Gateway/Program.cs:54-58`), and the method allowlist runs before the gate (`Program.cs:40`; `src/Platform.Security/PlatformSecurityExtensions.cs:61-62`).
- On that row, `Sec-Fetch-Site` must be present once and equal `same-origin`. Absent, `same-site` and `cross-site` are all `gate.fetch-site` (`RequestGate.cs:116-120`, `RequestGate.cs:322-325`; `contracts/request-gate.md:22`, `:33-35`, `:74`).
- `Origin`, when sent, must equal `request.Scheme + "://" + app.Host`, or the rule is `gate.origin` (`RequestGate.cs:122-125`, `:332-338`, `:345`; `contracts/request-gate.md:75`). Both rules answer `403` with code `origin_rejected` (`contracts/request-gate.md:74-75`).
- After both checks, `/api` passes on whatever method the allowlist let through (`RequestGate.cs:141-142`). The allowlist holds `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`, and not `CONNECT` (`src/Platform.Security/MethodAllowlist.cs:34-38`).
- Antiforgery skips safe methods, and `GET` is safe (`src/Platform.Security/PlatformAntiforgery.cs:124`, `:149-150`). An HTTP/1.1 WebSocket handshake therefore needs no `X-CSRF-TOKEN`, and CSRF protection for a socket rests on the gate's two header rules alone.
- The proxy's token step answers 401 when there is no session, before anything is forwarded (no source is `Unauthenticated` at `src/Platform.Proxy/AccessTokenStep.cs:44-46`, and the 401 is written at `:70-72`; the step order is at `src/Platform.Proxy/PlatformProxyExtensions.cs:48-54`).

### Whether the proxy forwards the upgrade

- The gateway registers YARP with `AddReverseProxy()` and maps it with `MapReverseProxy` (`src/Platform.Proxy/PlatformProxyExtensions.cs:30`, `:48-54`). No route or cluster in `RegistryProxyConfig` sets anything about upgrades or WebSockets (`src/Platform.Proxy/RegistryProxyConfig.cs:110-132`). A case-insensitive grep of `src/**/*.cs` for `WebSocket`, `Upgrade`, `IHttpUpgradeFeature` and `ExtendedConnect` finds only two comments about package upgrades (`src/Platform.Proxy/ProxyTimeout.cs:7`, `src/Platform.Security/PlatformSecurityLimits.cs:12`). There is no `UseWebSockets` and no Kestrel `Protocols` setting in `src/`.
- YARP proxies WebSockets by default: "YARP enables proxying WebSocket and SPDY connections by default" (https://learn.microsoft.com/aspnet/core/fundamentals/servers/yarp/websockets; the Learn page is not pinned to a YARP version).
- The code at v2.3.0 matches the page:
  - An incoming HTTP/1.1 request whose `Upgrade` is `websocket` is an upgrade (`HttpForwarder.cs#L351-L358`).
  - For an `http://` destination it goes out as an HTTP/1.1 upgrade (the default branch, `#L398-L401`). For an `https://` destination under the defaults, HTTP/2 and `RequestVersionOrLower` (`#L31-L32`), YARP first tries HTTP/2 extended CONNECT (`#L389-L395`). It retries as HTTP/1.1 only when the failure says the server lacks extended CONNECT or ALPN gave HTTP/1.x; any other failure is rethrown (`#L164-L195`). **This is the deployed branch**, because Phase 2 registers `https` upstreams only (`contracts/registry.schema.json:168`), and neither the probe nor the reviewers' run exercised it. The gate result does not depend on it; the outbound behaviour and the connection accounting under section 3 do.
  - `Connection` and `Upgrade` are re-added after the header transforms (`#L476-L509`).
  - A `101` from the destination upgrades the client connection and copies both directions as opaque streams (`#L257-L270`, `#L736-L787`). YARP also calls `IHttpRequestTimeoutFeature.DisableTimeout()` after the upgrade (`#L767-L772`), which is moot here: the gateway registers no request-timeout middleware.
  - Source: https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/HttpForwarder.cs
- The gateway's header rules still apply to the handshake. `Cookie`, any browser `Authorization`, `X-CSRF-TOKEN` and forwarding headers are removed, and the session's bearer token is attached (`src/Platform.Proxy/UpstreamHeaders.cs:19-27`, `:84-114`). `Origin` is on no removal list, so the upstream receives it.
- **Executed.** The same-origin handshake with a session (probe record, case 1) went through: the gateway answered `HTTP/1.1 101 Switching Protocols` in 16 ms. The upstream logged `GET /ws protocol=HTTP/1.1 Origin=https://app1.spa-poc.test:8443 Authorization present=True Cookie present=False Upgrade=websocket IsWebSocketRequest=True`. A masked text frame `ping-1` came back as `ping-1`.

### Which `Origin` check stands between a cross-site page and an authenticated socket

**The gateway's.** A page on another site or on a sibling app cannot produce a handshake that passes `/api`'s row. Its `Sec-Fetch-Site` is `cross-site` or `same-site`, and its `Origin` is not the app origin. Either one refuses the handshake.

- No antiforgery token applies to the `GET` handshake (above), so these two header rules are the only CSRF-class control. The upstream receives `Origin` unstripped and could add a check of its own.
- **Cross-site page:** a possible third layer is the session cookie, which is `__Host-`, `HttpOnly` and `SameSite=Lax` (`src/Platform.Identity/CookieOptionsSetup.cs:36-43`). A Lax cookie should not be sent on a cross-site subresource request. Whether browsers apply that to a WebSocket handshake was not verified, and the answer does not rest on it.
- **Sibling app:** a sibling SPA is same-site, so the Lax cookie is sent and `SameSite` gives nothing. The gate's `Sec-Fetch-Site` and `Origin` rules are the only defence there. Each refuses the sibling independently; the composed test N-07 `The_app_origin_is_the_apps_own_host_and_not_a_sibling` holds the `Origin` half.
- A reviewer re-ran `tests/Gateway.SecurityTests` `ApiOriginTests` (N-07): 14 of 14 passed, covering `/api` with `Sec-Fetch-Site` cross-site, same-site and absent, a foreign `Origin`, a sibling `Origin` and a cross-site preflight. Those are not upgrade requests, but the `/api` row reads nothing that distinguishes one.

- Browsers send `Origin` on a WebSocket handshake. RFC 6455 section 4.1 requires it of a browser client (https://www.rfc-editor.org/rfc/rfc6455#section-4.1), and Microsoft Learn: "browsers do send the `Origin` header when issuing WebSocket requests" (https://learn.microsoft.com/aspnet/core/fundamentals/websockets#websocket-origin-restriction). The same page notes that CORS does not apply to WebSockets.
- Whether a browser also sends `Sec-Fetch-Site` on the handshake was not observed. The WHATWG WebSockets standard builds the handshake as a Fetch request ("mode is "`websocket`", credentials mode is "`include`"") and then fetches it (https://websockets.spec.whatwg.org/, "establish a WebSocket connection", steps 2 and 11), which implies Fetch's own header steps apply to it. The W3C Fetch Metadata draft lists `websocket` as a `Sec-Fetch-Mode` value (https://www.w3.org/TR/fetch-metadata/). The Fetch Metadata draft does not itself say that a WebSocket handshake carries `Sec-Fetch-Site`. The security answer does not depend on it, because an absent `Sec-Fetch-Site` is refused like a cross-site one, so the gate fails closed. The functional answer does: a browser that omitted it could not open a socket to its own app, and the #1683 line would have to say "refused" for that browser, not "forwarded". **Unverified.**

**Executed.** Each refused case below got `403 origin_rejected`, and the upstream logged no request for any of them. The rule ids come from the gateway's request log lines:

| Case | Status | Rule |
| --- | --- | --- |
| `Sec-Fetch-Site: cross-site`, `Origin: https://evil.example` | 403 `origin_rejected` | `gate.fetch-site` |
| `Sec-Fetch-Site: same-site`, `Origin` of sibling app2 | 403 `origin_rejected` | `gate.fetch-site` |
| `Sec-Fetch-Site: same-origin`, `Origin: https://evil.example` | 403 `origin_rejected` | `gate.origin` |
| No `Sec-Fetch-Site`, `Origin: https://evil.example` | 403 `origin_rejected` | `gate.fetch-site` |
| `Sec-Fetch-Site: same-origin`, no `Origin` | 101, forwarded | none |
| `Sec-Fetch-Site: same-origin`, app `Origin`, no cookie | 401 `unauthenticated` | none (no cookie is an answer, not a rejection) |

The `same-origin`, no-`Origin` row is not reachable from another page: a page cannot set `Sec-Fetch-Site` or suppress `Origin`.

**Inbound HTTP/2 (read, not run).** An HTTP/2 WebSocket is an extended `CONNECT`: "HTTP/2 WebSockets use CONNECT requests rather than GET" (https://learn.microsoft.com/aspnet/core/fundamentals/websockets#http2-websockets-support). `CONNECT` is not in the method allowlist (`MethodAllowlist.cs:34-38`, `:40-60`), so such a handshake would get 405 `gate.method` before the gate. In the cell it does not arise. The target group is `protocol = "HTTP"` (`infra/modules/cell/alb.tf:89`, in the resource at `:84-92`) and sets no `protocol_version`, so the gateway receives HTTP/1.1 from the ALB. The provider's default is `HTTP1`: "The default is `HTTP1`, which sends requests to targets using HTTP/1.1" (terraform-provider-aws, `website/docs/r/lb_target_group.html.markdown`, checked by a reviewer). Whether Kestrel presents an inbound extended `CONNECT` as method `CONNECT` with no `UseWebSockets` registered was not tested.

## 2. An upstream answering `text/event-stream`

### Streams or buffers

- **It streams.** Unless a cluster sets `AllowResponseBuffering`, YARP calls `IHttpResponseBodyFeature.DisableBuffering()` (https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/HttpForwarder.cs#L468-L471). YARP's own doc comment says enabling buffering "can break SSE (server side event) scenarios" (https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/ForwarderRequestConfig.cs#L41-L46). `RegistryProxyConfig` sets only `ActivityTimeout` and `MaxConnectionsPerServer` (`src/Platform.Proxy/RegistryProxyConfig.cs:127`, `:131`).
- The body is copied read by read: one write per read, through `StreamCopier` (https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/StreamCopier.cs#L42-L114).
- No gateway stage wraps or buffers the response body. A case-insensitive grep of `src/**/*.cs` for `Response.Body`, `ResponseCompression` and `IHttpResponseBodyFeature` finds only the health endpoint's own write (`src/Platform.Hosting/Health.cs:73`) and the asset endpoint's (`src/Platform.Hosting/Assets.cs:238`). On Kestrel, which does not buffer response bodies by default, YARP's `DisableBuffering()` is effectively a no-op; the real guarantee is that no middleware buffers.
- Corroborated independently: a reviewer's bare YARP 2.3.0 forwarder (no gateway stages, `http://` loopback upstream) delivered events written 1.5 s apart at 44, 1544, 3045, 4546, 6048 and 7548 ms.
- **Executed.** The upstream wrote six events 1.5 s apart, and the client received each one within a few milliseconds of the write. The response was `HTTP/1.1 200 OK`, `Content-Type: text/event-stream`, `Transfer-Encoding: chunked`. Arrival times were 1, 1504, 3006, 4513, 6008 and 7511 ms.

### Which timeout ends it

- **The entry's `timeoutSeconds`, as an idle limit.**
  - `RegistryProxyConfig` sets `ForwarderRequestConfig.ActivityTimeout = api.Timeout` (`RegistryProxyConfig.cs:125-127`). The contract calls it an idle limit (`contracts/upstream-contract.md:58-63`; `contracts/registry.schema.json:170-174`).
  - YARP rents one activity timer per forward (`HttpForwarder.cs#L129`) and resets it after every successful read and write (`StreamCopier.cs#L84-L85`, `#L111-L113`). The YARP doc comment says it resets on "streaming data like gRPC or WebSockets" and on WebSocket pings (`ForwarderRequestConfig.cs#L22-L27`).
  - The Learn page says the same of WebSockets after the handshake: "If no data or WebSocket keep-alive frames are sent in either direction for that duration, YARP closes the connection" (https://learn.microsoft.com/aspnet/core/fundamentals/servers/yarp/websockets#timeout).
- **Executed, event stream.** With `timeoutSeconds: 3`, the stream outlived the limit while it was sending: it ran 7.5 s. After the last event (written at 16.69 s on the probe clock), the upstream went silent. The gateway cancelled the upstream call at 19.70 s, 3.0 s later, and the client's read failed with `IOException` at 10,522 ms from its request. The gateway's request line recorded `status=200`. The response ended without a terminating chunk, which a browser's `EventSource` sees as a dropped connection.
- **Executed, headers then silence.** An upstream that sent `200` with `text/event-stream` headers, flushed them, and then said nothing was answered `HTTP/1.1 502 Bad Gateway` with `application/problem+json`, code `upstream_unavailable`, at 3012 ms. YARP holds the response headers until the first body byte (`HttpForwarder.cs#L272-L281`), so the response has not started and `UpstreamFailure` writes the 502 body (`src/Platform.Proxy/UpstreamFailure.cs:32-49`). This is the contract's T-C18 row (`contracts/upstream-contract.md:60-62`). The practical consequence is that an SSE upstream must send a first byte, such as a comment line, within `timeoutSeconds`. The upstream must also flush its headers: a reviewer's bare-YARP run whose upstream started the response without flushing got `504` (`RequestTimedOut`, silence before the headers, `upstream_timeout` in the gateway per `contracts/registry.schema.json:173`), and `502` once it flushed.
- **Executed, WebSocket.** Each forwarded socket was closed by the gateway after 3.0 s of silence in both directions (`read returned 0 bytes after 3003 ms`, `3009 ms` and `2998 ms`). The request lines recorded `status=101` with durations of 3,020, 3,012 and 3,002 ms. A reviewer's bare-YARP run matched: an idle socket closed after 3001 ms with no close frame, and a socket whose client sent a frame every 2 s stayed open until 3 s after the last frame, so traffic in either direction resets the timer.
- **Nothing bounds a stream that keeps sending.** The contract already says so: "Nothing bounds a call whose upstream keeps sending" (`contracts/upstream-contract.md:69-70`). The 30,000,000-byte `MaxRequestBodySize` bounds request bodies only (`src/Platform.Security/PlatformSecurityLimits.cs`).
- **No Kestrel or ASP.NET timer ends a stream mid-response.** `RequestHeadersTimeout` (30 s) covers only the request headers, and `KeepAliveTimeout` (130 s) only idle time between requests (`PlatformSecurityLimits.cs:46`, `:54`, `:62-63`). Nothing in `src/` registers request-timeout middleware (`UseRequestTimeouts`, `AddRequestTimeouts`). Kestrel's `MinResponseDataRate` applies only while data waits on a slow reader (from knowledge, not checked).
- **A client disconnect ends it.** `context.RequestAborted` is linked into the activity token (`HttpForwarder.cs#L129`), so a browser closing its `EventSource` or socket cancels the upstream side at once (read, not run).
- **Outside the gateway, in the cell (read, not run):**
  - `alb.tf` sets no `idle_timeout` (`infra/modules/cell/alb.tf:37-40`; grep of `infra/` finds none), so the ALB's default applies: "By default, Elastic Load Balancing sets the idle timeout value for your load balancer to 60 seconds" (https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#connection-idle-timeout). An `/api` entry with `timeoutSeconds` above 60 is in practice bounded at 60 s of silence by the ALB, for streams as for any call. The ALB's HTTP client keepalive duration (default 3600 s, same page) is not a mid-stream bound: after it, the ALB answers one more request and then closes the connection gracefully.
  - A task roll drains for `deregistration_delay = 30` (`alb.tf:116`). The comment above it already says that an `/api` call running past that window can be cut by a roll. Then the host's `ShutdownTimeout` is 25 s (`src/Platform.Hosting/PlatformHostingLimits.cs:22`; also `contracts/pipeline.md:107-109`), inside the container's 30 s `stopTimeout` (`infra/modules/cell/ecs.tf:238-243`).

## 3. Security finding, or a fact for the Not-supported line

**A fact for the Not-supported line (#1683), not a security finding.**

**Cross-site socket hijacking is closed by the gateway.** It is the attack a WebSocket adds over an ordinary API call, because CORS does not apply and a `GET` needs no CSRF token. The gate's `/api` row refuses any handshake whose `Sec-Fetch-Site` is not `same-origin`, or whose `Origin` is not the app's, before routing, authentication or the proxy run. The probe showed this for cross-site, sibling-app, foreign-`Origin` and missing-metadata handshakes. ADR-0007's reason for judging `Sec-Fetch-Site` rather than `SameSite`, a sibling SPA being same-site, holds for sockets too: the sibling case was refused.

**SSE adds no new exposure.** An event stream is an ordinary `GET` through the same gate. A streamed body changes only how long the response lasts. A cross-origin page also could not read one if the gate let it through: the proxy strips every `Access-Control-*` response header unconditionally (`src/Platform.Proxy/UpstreamHeaders.cs:65-78`), and `UsePlatformSecurityHeaders` strips the prefix again, so no upstream can grant a cross-origin read.

**No contract mentions WebSockets or event streams.** A grep of `contracts/` and `docs/gaps.md` for websocket, event-stream and server-sent finds nothing. The behaviour below is unstated, not accepted, which is why it belongs on the Not-supported line rather than in a finding against a stated guarantee.

The residuals belong in the support statement, and in the separate decision on rejecting them on purpose (#1676 Q11, Q21). None is a way for another origin to reach the socket.

1. **A connection held indefinitely (inferred).** A socket or stream that is never silent for `timeoutSeconds` stays open indefinitely; that much ran. That it holds one of the API's 64 HTTP/1.1 upstream connections (`src/Platform.Proxy/ProxyLimits.cs:52`) for that time is inferred, not measured: an upgraded HTTP/1.1 connection cannot carry another request, but the runtime pool's accounting for it was not read. By `ProxyLimits`' own comment, an `https` upstream that negotiates HTTP/2 is not bounded by the 64 at all (GAP-29). Since Phase 2 upstreams are `https` only and YARP tries HTTP/2 extended CONNECT first for them, the deployed case may not hold an HTTP/1.1 connection at all; neither case was measured. The contract already accepts an unbounded sending call (`contracts/upstream-contract.md:69-70`). What is new is that a browser can hold many such calls cheaply, which is the per-client limit the contract defers in the same sentence.
2. **A socket survives the removal of its session.** The token is attached once, at the handshake (`UpstreamHeaders.cs:110-114`), and the gateway does not watch the session afterwards. Executed: after the app's sessions were removed from the store, `ping-2` was still echoed on the open socket, and only a new handshake was refused 401. `/bff/logout` was not exercised; that it behaves the same is inferred from the code. An upstream that keeps a socket open has to bound it by the token's lifetime itself, which the upstream contract does not currently ask of it. An event stream, or any long `GET`, has the same property for its own duration (inferred, not run). It is wider than session removal: neither the session's fixed absolute lifetime (`src/Platform.Identity/CookieOptionsSetup.cs:47-48`, no sliding expiry) nor the access token's expiry is enforced on an open socket or stream, because the upstream validated the bearer once, at the handshake. In the realistic logout case, `/bff/logout` is a form `POST` navigation, so the tab that logs out unloads and its socket closes; the surviving socket belongs to another tab of the same app, or outlives a server-side removal or expiry. Only the user who already held the session can use it; no third party can reach it. This is distinct from what `contracts/upstream-contract.md:69-70` accepts, which is unbounded *duration*, not authority that outlives the session. No contract promises that an established upstream call ends at logout (`contracts/http-contract.md:19` revokes refresh tokens and removes the session; `contracts/identity-provider-contract.md:67` says tokens stay valid at the provider until they expire), and none forbids it. It is a low-severity session-termination limitation and a design gap, not a contract violation; this is the residual closest to a finding.
3. **Inbound HTTP/2 WebSockets are refused.** A browser that negotiated HTTP/2 to the gateway directly would get 405 for an extended `CONNECT`. In the cell the ALB speaks HTTP/1.1 to the gateway, so this is read, not run.

## What was executed and what was only read

### Executed (2026-12-13)

- **The probe.** A throwaway xUnit test at `tests/Gateway.IntegrationTests/ScratchProbe/UpstreamStreamsProbe.cs` in this worktree; deleted before commit and never committed. It was built with `-p:TreatWarningsAsErrors=false -p:RunAnalyzers=false` and run with `dotnet test --project tests/Gateway.IntegrationTests --no-build -- --filter-class "*UpstreamStreamsProbe"`, and it passed. It had these parts:
  - `GatewayHarness` with its defaults: the gateway's own `Program.cs` on Kestrel, `fixtures/TestIdp`, and an in-memory registry and session store.
  - `Policy:AllowedUpstreams:9` set to the probe upstream's origin, and app1 given one more API, `stream`, with `timeoutSeconds: 3`. The registry swap was asserted `Swapped`.
  - A real sign-in of app1 through the test identity provider. The cookie was passed to the raw socket and never printed.
  - Raw `TcpClient` requests to the gateway. Each wrote its own request line, `Host: app1.spa-poc.test:8443`, `X-Forwarded-Proto: https` and `X-Forwarded-For`, as the harness's load-balancer transport does.
  - An upstream on `http://127.0.0.1:{port}` with `UseWebSockets` (`KeepAliveInterval = 0`, so it sends no pings): `/ws` echoes, `/sse` writes six events 1.5 s apart and then stays silent for 10 s, and `/late` flushes headers and then stays silent. It recorded `Origin` and whether `Authorization` and `Cookie` were present, never their values.
  - The rule ids and statuses quoted above come from the gateway's own request log lines, captured by the harness.
- The probe ran twice with the same outcomes. The second run added rule-id capture. Only its record survives, and every status, timing and rule id quoted here is from it.

The probe's record, second run, verbatim. It holds no cookie, token or state value:

```text
[   0.00s] registry update: Swapped; app origin https://app1.spa-poc.test:8443/; sibling origin https://app2.spa-poc.test:8443/; upstream http://127.0.0.1:61335; timeoutSeconds 3
[   0.12s] --- WS case: same-origin page, session cookie
[   0.14s] UPSTREAM saw GET /ws protocol=HTTP/1.1 Origin=https://app1.spa-poc.test:8443 Authorization present=True Cookie present=False Upgrade=websocket IsWebSocketRequest=True
[   0.14s] GATEWAY answered: HTTP/1.1 101 Switching Protocols after 16 ms; Upgrade header in reply: True; problem code: (none)
[   0.14s] UPSTREAM ws got 'ping-1', echoing
[   0.14s] CLIENT got frame back: opcode=0x1 text='ping-1'
[   3.13s] UPSTREAM ws ended: WebSocketException
[   3.14s] CLIENT idle socket: read returned 0 bytes after 3003 ms (0 = closed by the gateway)
[   3.14s] --- WS case: cross-site page (Sec-Fetch-Site cross-site, foreign Origin)
[   3.15s] GATEWAY answered: HTTP/1.1 403 Forbidden after 2 ms; Upgrade header in reply: False; problem code: origin_rejected
[   3.15s] --- WS case: sibling app page (Sec-Fetch-Site same-site, sibling Origin)
[   3.15s] GATEWAY answered: HTTP/1.1 403 Forbidden after 0 ms; Upgrade header in reply: False; problem code: origin_rejected
[   3.15s] --- WS case: same-origin Sec-Fetch-Site but foreign Origin
[   3.15s] GATEWAY answered: HTTP/1.1 403 Forbidden after 0 ms; Upgrade header in reply: False; problem code: origin_rejected
[   3.15s] --- WS case: no Sec-Fetch-Site (older browser), foreign Origin
[   3.16s] GATEWAY answered: HTTP/1.1 403 Forbidden after 5 ms; Upgrade header in reply: False; problem code: origin_rejected
[   3.16s] --- WS case: same-origin page, no Origin header
[   3.16s] UPSTREAM saw GET /ws protocol=HTTP/1.1 Origin=(none) Authorization present=True Cookie present=False Upgrade=websocket IsWebSocketRequest=True
[   3.16s] GATEWAY answered: HTTP/1.1 101 Switching Protocols after 2 ms; Upgrade header in reply: True; problem code: (none)
[   3.16s] UPSTREAM ws got 'ping-1', echoing
[   3.16s] CLIENT got frame back: opcode=0x1 text='ping-1'
[   6.17s] UPSTREAM ws ended: WebSocketException
[   6.17s] CLIENT idle socket: read returned 0 bytes after 3009 ms (0 = closed by the gateway)
[   6.17s] --- WS case: same-origin page, no session cookie
[   6.17s] GATEWAY answered: HTTP/1.1 401 Unauthorized after 2 ms; Upgrade header in reply: False; problem code: unauthenticated
[   6.17s] --- WS case: socket open, then the app's sessions are removed
[   6.17s] UPSTREAM saw GET /ws protocol=HTTP/1.1 Origin=https://app1.spa-poc.test:8443 Authorization present=True Cookie present=False Upgrade=websocket IsWebSocketRequest=True
[   6.17s] GATEWAY answered: HTTP/1.1 101 Switching Protocols after 2 ms; Upgrade header in reply: True; problem code: (none)
[   6.18s] UPSTREAM ws got 'ping-1', echoing
[   6.18s] CLIENT got frame back: opcode=0x1 text='ping-1'
[   6.18s] TEST removed app1's sessions from the store
[   6.18s] UPSTREAM ws got 'ping-2', echoing
[   6.18s] CLIENT after session removal got frame back: opcode=0x1 text='ping-2'
[   9.17s] UPSTREAM ws ended: WebSocketException
[   9.17s] CLIENT idle socket: read returned 0 bytes after 2998 ms (0 = closed by the gateway)
[   9.17s] --- WS case: same request again after the removal (new handshake)
[   9.18s] GATEWAY answered: HTTP/1.1 401 Unauthorized after 1 ms; Upgrade header in reply: False; problem code: unauthenticated
[   9.18s] --- SSE case: same-origin fetch of /api/stream/sse
[   9.18s] UPSTREAM saw GET /sse protocol=HTTP/1.1 Origin=https://app1.spa-poc.test:8443 Authorization present=True Cookie present=False Upgrade=(none) IsWebSocketRequest=False
[   9.18s] UPSTREAM sse wrote event 1
[   9.19s] CLIENT stream: first bytes at 1 ms: HTTP/1.1 200 OK; Content-Type: text/event-stream; Transfer-Encoding: chunked; problem code: (none)
[   9.19s] CLIENT stream: received 'data: event 1' at 1 ms
[  10.69s] UPSTREAM sse wrote event 2
[  10.69s] CLIENT stream: received 'data: event 2' at 1504 ms
[  12.19s] UPSTREAM sse wrote event 3
[  12.19s] CLIENT stream: received 'data: event 3' at 3006 ms
[  13.69s] UPSTREAM sse wrote event 4
[  13.70s] CLIENT stream: received 'data: event 4' at 4513 ms
[  15.19s] UPSTREAM sse wrote event 5
[  15.19s] CLIENT stream: received 'data: event 5' at 6008 ms
[  16.69s] UPSTREAM sse wrote event 6
[  16.70s] CLIENT stream: received 'data: event 6' at 7511 ms
[  18.20s] UPSTREAM sse now silent for 10 s
[  19.70s] UPSTREAM sse ended: TaskCanceledException
[  19.71s] CLIENT stream: IOException at 10522 ms
[  19.71s] --- SSE case: headers then silence, /api/stream/late
[  19.71s] UPSTREAM saw GET /late protocol=HTTP/1.1 Origin=https://app1.spa-poc.test:8443 Authorization present=True Cookie present=False Upgrade=(none) IsWebSocketRequest=False
[  19.71s] UPSTREAM late sent headers, now silent for 10 s
[  22.72s] UPSTREAM late ended: TaskCanceledException
[  22.72s] CLIENT stream: first bytes at 3012 ms: HTTP/1.1 502 Bad Gateway; Content-Type: application/problem+json; Transfer-Encoding: chunked; problem code: upstream_unavailable
[  22.72s] CLIENT stream: connection closed by the gateway at 3013 ms
[  23.23s] GATEWAY request line: route=api status=101 rule=(none) duration_ms=3020.43
[  23.23s] GATEWAY request line: route=api status=403 rule=gate.fetch-site duration_ms=1.67
[  23.23s] GATEWAY request line: route=api status=403 rule=gate.fetch-site duration_ms=0.23
[  23.23s] GATEWAY request line: route=api status=403 rule=gate.origin duration_ms=0.15
[  23.23s] GATEWAY request line: route=api status=403 rule=gate.fetch-site duration_ms=0.15
[  23.23s] GATEWAY request line: route=api status=101 rule=(none) duration_ms=3011.6
[  23.23s] GATEWAY request line: route=api status=401 rule=(none) duration_ms=0.97
[  23.23s] GATEWAY request line: route=api status=101 rule=(none) duration_ms=3002.26
[  23.23s] GATEWAY request line: route=api status=401 rule=auth.session duration_ms=0.47
[  23.23s] GATEWAY request line: route=api status=200 rule=(none) duration_ms=10522.68
[  23.23s] GATEWAY request line: route=api status=502 rule=(none) duration_ms=3010.69
```

### Run by the reviewers (2026-12-13)

- `dotnet test --project tests/Platform.Proxy.Tests`: 87 of 87 passed, including `UpstreamFailureTests` for T-C17 and T-C18.
- `dotnet test --project tests/Gateway.SecurityTests -- --filter-class "*ApiOriginTests"` (N-07): 14 of 14 passed.
- A standalone YARP 2.3.0 app using `IHttpForwarder` with `ActivityTimeout` 3 s, an `http://` loopback upstream and a raw-socket client. It is not the gateway: no gate, no token step, no `UpstreamFailure`. It corroborates the library half of the SSE streaming, SSE idle cut (abort 3 s after the last write, `ResponseBodyDestination`), headers-then-silence (504 unflushed, 502 flushed) and WebSocket idle-close results. Its files stayed in the reviewer's scratch directory and are not committed.

### Read only (each read on 2026-12-13)

- **Gateway code and contracts on origin/main `df5768d8`.**
  - Code: `src/Gateway/Program.cs`, `src/Platform.Security/RequestGate.cs`, `MethodAllowlist.cs`, `PlatformAntiforgery.cs`, `PlatformSecurityLimits.cs` and `ApiPaths.cs`; `src/Platform.Proxy/RegistryProxyConfig.cs`, `PlatformProxyExtensions.cs`, `UpstreamHeaders.cs`, `UpstreamFailure.cs`, `ProxyLimits.cs` and `AccessTokenStep.cs`; `src/Platform.Hosting/PlatformHostingLimits.cs`.
  - Added after review: `src/Platform.Security/PlatformPaths.cs`, `PlatformSecurityExtensions.cs`; `src/Platform.Identity/CookieOptionsSetup.cs`; `src/Platform.Hosting/Health.cs`, `Assets.cs`; `contracts/http-contract.md`, `contracts/identity-provider-contract.md`, `contracts/pipeline.md`; `infra/modules/cell/ecs.tf`.
  - Contracts and infrastructure: `contracts/request-gate.md`, `contracts/upstream-contract.md`, `contracts/registry.schema.json`, `infra/modules/cell/alb.tf`, and `Directory.Packages.props:27` (`Yarp.ReverseProxy` 2.3.0).
- **YARP 2.3.0 sources**, fetched with `gh api` at ref `v2.3.0`:
  - https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/HttpForwarder.cs
  - https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/StreamCopier.cs
  - https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/ForwarderRequestConfig.cs
- **Documentation and specs:**
  - YARP WebSockets, Microsoft Learn (not version-pinned; page dated 2026-12-03): https://learn.microsoft.com/aspnet/core/fundamentals/servers/yarp/websockets
  - WebSockets in ASP.NET Core, Microsoft Learn (aspnetcore-10.0): https://learn.microsoft.com/aspnet/core/fundamentals/websockets
  - ALB attributes, connection idle timeout: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html
  - W3C Fetch Metadata Request Headers: https://www.w3.org/TR/fetch-metadata/
  - WHATWG WebSockets Standard, "establish a WebSocket connection": https://websockets.spec.whatwg.org/
  - RFC 6455 section 4.1: https://www.rfc-editor.org/rfc/rfc6455#section-4.1 (cited for the browser `Origin` requirement; not re-fetched in this run)
- **Not verified:**
  - What a real browser sends on a WebSocket handshake for `Sec-Fetch-Site`, `Sec-Fetch-Mode` and `Sec-Fetch-Dest`. The WebSockets standard was read; the step in the Fetch standard that appends Fetch Metadata was not reached in the fetched text, and no browser was driven.
  - `/bff/logout` with a socket open, and session removal with an event stream open.
  - Whether an upgraded connection counts against `MaxConnectionsPerServer` in the runtime's connection pool.
  - YARP's outbound HTTP/2 WebSocket attempt to an `https://` upstream, which is the deployed case (`contracts/registry.schema.json:168`).
  - Whether browsers withhold a `SameSite=Lax` cookie from a cross-site WebSocket handshake.
  - The client-disconnect cancellation and the absence of a Kestrel mid-response timer were read, not run.
  - Kestrel's inbound extended `CONNECT`.
