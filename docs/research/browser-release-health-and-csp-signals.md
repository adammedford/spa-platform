# Browser CSP violation, Reporting API, and module-load error signals under Fetch Metadata and N-16 redaction

- **Ticket**: #1860, "What browser CSP violation, Reporting API, and module-load error signals work consistently across Chromium, Firefox, and WebKit under Fetch Metadata and N-16 redaction?", a child of wayfinder map #1857 (Wayfinder: release safety and continuity).
- **Date**: 2026-12-17
- **Branch**: `research/browser-release-health-and-csp-signals`, based on `origin/main` at `ff37cff6`.
- **Method**: Primary-source specification and compatibility review (W3C Content Security Policy Level 3, W3C Reporting API, WHATWG HTML, W3C Fetch Metadata Request Headers, MDN Web Docs) combined with inspection of repository contracts and code (`contracts/telemetry.md`, `contracts/request-gate.md`, `contracts/http-contract.md`, `contracts/support-statement.md`, `src/Platform.Hosting/Assets.cs`). No code was modified or executed; no live browser or AWS runs were performed.

## Answer in brief

1. **CSP reporting parity under `UsePlatformRequestGate`:** Neither `report-to` (`Reporting-Endpoints`) nor `report-uri` alone satisfies every requirement. `Reporting-Endpoints` + `report-to` is now supported across Chromium (96+), WebKit/Safari (16.4+), and Firefox (149+), and dispatches same-origin `POST` (`application/reports+json`) with `credentials mode: same-origin` (carrying `__Host-spa-session`) and Fetch Metadata (`Sec-Fetch-Site: same-origin`, `Sec-Fetch-Dest: report`), **but** it queues and batches reports out-of-band rather than delivering them immediately. `report-uri` (`application/csp-report`) delivers immediately with `credentials mode: same-origin`, but is deprecated in CSP3 and ignored by browsers that support `report-to`. DOM `SecurityPolicyViolationEvent` (`securitypolicyviolation`) is supported across all three engines (Chrome 41+, Firefox 63+, Safari 10+), fires synchronously in the page, and can be sent immediately via `fetch(..., { keepalive: true })` or `navigator.sendBeacon()` with `__Host-spa-session`, `Sec-Fetch-Site: same-origin`, `Origin`, and (for `fetch`) `X-CSRF-TOKEN`—except when CSP blocks the shell's own boot script before the listener registers. A complete design pairs `Reporting-Endpoints` + `report-to` (with `report-uri` fallback for older engines) on a dedicated `POST /bff/...` gate row (similar to `POST /bff/logout`, without `X-CSRF-TOKEN`) with an in-page `securitypolicyviolation` listener for immediate, normalized telemetry once booted.
2. **N-16 canary and redaction hazards:** Native browser CSP reports (`application/csp-report`, `application/reports+json`, `SecurityPolicyViolationEvent`) and JS error payloads (`ErrorEvent`, `PromiseRejectionEvent`, `vite:preloadError`) are **not N-16 safe** if logged or accepted raw. W3C CSP3's *Strip URL for use in reports* removes fragments and embedded credentials, **but preserves query strings** on `document-uri` / `documentURL` (and `url`), `referrer`, same-origin `blocked-uri` / `blockedURL`, and `source-file` / `sourceFile`. On `/signin-oidc?code=...&state=...` or `/signin-oidc/{fragmentId}?code=...&state=...`, those fields carry authorization codes and `state` values; `script-sample` / `sample` and JS `message` / `error.stack` / `reason` can also carry URL query strings or attacker-reflected strings. The gateway must never log raw browser report payloads: it must parse them into a closed, bounded schema, strip every URL to `origin + pathname` (discarding query strings and fragments), drop `sample`/`message`/`stack`, and emit only fixed enum categories and registry-validated `app_id` / `fragment_id` values.
3. **Observing static bundle boot and chunk-load regressions safely:** Because `<script type="module">` network/fetch failures fire `error` on the `<script>` element (not `window.onerror`), parse/`SyntaxError`/missing-export failures fire `ErrorEvent` on `window`, dynamic `import()` failures (including fragment activation skew where `Assets.cs` / the live prefix returns `404` or `200 OK` HTML/corrupt JS) reject a Promise (`unhandledrejection` / `vite:preloadError`), and CSP blocks fire `securitypolicyviolation`, a minimal client boot/chunk observer must subscribe to all four. To separate real release regressions from user network drops and browser extensions without creating a denial-of-wallet or rollback-spoofing vector, the beacon endpoint must sit behind `UsePlatformRequestGate` (`Sec-Fetch-Site: same-origin`, `Origin` check, `__Host-spa-session`), accept only a tiny fixed-schema payload with closed error-kind enums and registry-validated `fragment_id`, filter to same-origin asset URLs, rate-limit/deduplicate per `session_ref`, correlate across distinct `session_ref`s, and **never** trigger automated rollbacks from client-supplied beacons.

---

## 1. Cross-browser parity of CSP `report-uri` vs `report-to` vs `SecurityPolicyViolationEvent` under `UsePlatformRequestGate`

### Primary specification and compatibility findings

| Mechanism | Standard & payload | Delivery timing | Credentials & Fetch Metadata | Cross-browser parity (Chromium, Firefox, WebKit) |
| --- | --- | --- | --- | --- |
| `report-to` + `Reporting-Endpoints` | W3C CSP3 + W3C Reporting API; `POST` `application/reports+json` array of `CSPViolationReportBody` | **Queued & batched out-of-band** (delayed, e.g. timer or page hide/unload; not immediate) | Fetch `credentials mode: same-origin` (sends `SameSite=Lax` cookies like `__Host-spa-session` to same-origin endpoint); `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Dest: report` | Chrome 96+, Safari 16.4+, Firefox 149+ (March 2026). Older Firefox/Safari ignore `report-to`. |
| `report-uri` | W3C CSP2 / deprecated in CSP3; `POST` `application/csp-report` | **Immediate** async `POST` per violation | Fetch `credentials mode: same-origin` (sends `__Host-spa-session` to same-origin endpoint) | Broadly supported across Chrome, Firefox, and Safari, **but ignored** by browsers that support `report-to` per CSP3. |
| DOM `SecurityPolicyViolationEvent` (`securitypolicyviolation`) + `fetch()` / `navigator.sendBeacon()` | W3C CSP3 DOM event; client constructs JSON `POST` | **Immediate** synchronous DOM event; `fetch(..., { keepalive: true })` or `sendBeacon()` dispatches immediately | Same-origin `fetch` / `sendBeacon` sends `__Host-spa-session`, `Sec-Fetch-Site: same-origin`, `Origin: <app-origin>`, `Sec-Fetch-Dest: empty`; `fetch` can also send `X-CSRF-TOKEN` | Chrome 41+, Firefox 63+, Safari 10+. **Blind spot:** cannot run if CSP blocks the script that registers the listener. |

### Fit with `UsePlatformRequestGate` (`contracts/request-gate.md`)

- `contracts/request-gate.md` ("Rules by path") currently defines rows for `/api/**`, `/fragments/{seg}/api/**`, `/bff/session`, `/bff/fragments`, `/bff/login`, `/bff/chain`, `/bff/logout`, OIDC callbacks, and `"Everything else"` (`GET`, `HEAD` only). Any `POST` to an unlisted `/bff/...` path is currently rejected with `405` (`gate.method`) or `404`.
- Adding a browser health/CSP reporting endpoint requires a dedicated `POST` `/bff/...` route (rather than `/api/**`) because:
  1. Native browser CSP reports (`report-to` and `report-uri`) **cannot attach custom headers such as `X-CSRF-TOKEN`**, just as `POST /bff/logout` cannot (`contracts/request-gate.md`, line 28).
  2. Under `UsePlatformRequestGate`, a `POST /bff/...` reporting route can require `Sec-Fetch-Site: same-origin` and `Origin` equal to the app origin (and `__Host-spa-session` authentication), matching `POST /bff/logout`'s CSRF defense while rejecting cross-site and `same-site` sibling-SPA submissions (`gate.fetch-site`, `gate.origin`).
  3. By contrast, an in-page client beacon sent via `fetch()` after `GET /bff/session` *can* also carry `X-CSRF-TOKEN` if desired, whereas `navigator.sendBeacon()` cannot set custom headers.

---

## 2. Redaction and `N-16` canary hazards in native browser CSP and error payloads

`contracts/telemetry.md` (line 21 and lines 185–199) specifies that `Authorization`, `Cookie`, `Set-Cookie`, query strings, tokens, authorization codes, state, client secrets, and session keys are **never logged**, and test `N-16` searches every log line for canary values.

### Field-by-field hazard analysis

1. **CSP report URL fields (`document-uri` / `documentURL`, `url`, `referrer`, `blocked-uri` / `blockedURL`, `source-file` / `sourceFile`):**
   - W3C CSP3's *Strip URL for use in reports* algorithm removes URL fragments (`#...`) and embedded `username:password` credentials, and truncates non-HTTP(S) schemes and cross-origin `blocked-uri`s to their origin.
   - **It does NOT strip query strings** from `document-uri` / `documentURL` (or `application/reports+json`'s `url` envelope field), `referrer`, same-origin `blocked-uri` / `blockedURL`, or `source-file` / `sourceFile`.
   - **Canary hazard:** If a CSP violation occurs on `/signin-oidc?code=...&state=...` or `/signin-oidc/{fragmentId}?code=...&state=...` (or any authenticated route carrying sensitive query parameters), `document-uri` / `documentURL` / `url` directly contains the authorization code and `state`. Same-origin `referrer` also preserves query strings under `Referrer-Policy: strict-origin-when-cross-origin` (`contracts/http-contract.md`, line 222).
2. **`script-sample` / `sample`:**
   - Populated (up to 40 characters) when `'report-sample'` is used in a directive. Can capture reflected attacker-controlled input or inline script/style fragments.
3. **`original-policy` / `originalPolicy`:**
   - Reflects the response's `Content-Security-Policy` header (`contracts/http-contract.md`, lines 230–234), which contains the identity provider's browser origin in `form-action` but no secrets or per-request values. Still redundant to log per event because the gateway already knows the app's policy.
4. **JS error and module-failure payloads (`ErrorEvent.message`, `ErrorEvent.filename`, `Error.stack`, `PromiseRejectionEvent.reason`, `vite:preloadError`):**
   - `filename` and `stack` frames contain full script URLs (including query strings if present).
   - `message` and `reason` are arbitrary strings: failed `fetch()` or `import()` errors can embed full URLs with query strings, and unhandled rejections or thrown errors can include arbitrary attacker-reflected strings or API error text.

### Required redaction boundary

The gateway **must never** log raw `application/csp-report`, `application/reports+json`, or client error payloads. Before any log line or metric is emitted:
- Parse into a strict, bounded DTO and discard unknown fields.
- Strip every URL field (`documentURI`, `blockedURI`, `sourceFile`, `filename`) to `origin + pathname` (removing query strings and fragments), or map it to a closed route/fragment classification (`shell` vs `fragment_id` matched against the registry, following `contracts/telemetry.md` lines 41–48).
- Drop `referrer`, `script-sample` / `sample`, `original-policy`, `error.message`, `error.stack`, and `reason` completely; represent the failure using a closed enum only.

---

## 3. Observing static bundle boot and chunk-load regressions

When `src/Platform.Hosting/Assets.cs` serves `200 OK` from S3 (or returns `404` during fragment activation skew, `contracts/http-contract.md` lines 177–185), browser failures surface through distinct DOM/JS channels across Chromium, Firefox, and WebKit:

### Browser signal matrix for module and boot failures

| Failure mode | Chromium / Firefox / WebKit behavior | How to capture consistently |
| --- | --- | --- |
| `<script type="module">` network/HTTP error (404/5xx) or static import fetch failure | Per WHATWG HTML, fires an `error` event on the `<script>` element; **does not** fire `window.onerror`. | `window.addEventListener('error', handler, true)` (capture phase catches non-bubbling element `error` events where `event.target instanceof HTMLScriptElement`). |
| `<script type="module">` parse/`SyntaxError`, missing ESM export, or top-level throw | Per WHATWG HTML, fires `ErrorEvent` on `window` (`window.onerror`), **not** on the `<script>` element. | `window.addEventListener('error', handler)` checking `event instanceof ErrorEvent`. |
| Dynamic `import(entryUrl)` / lazy chunk `import()` failure (404, 5xx, `SyntaxError`, missing export, CSP block) | Rejects the returned `Promise`. Error messages vary by engine (Chromium: `Failed to fetch dynamically imported module`; Firefox: `error loading dynamically imported module`; WebKit: `Importing a module script failed`). Vite apps also emit `vite:preloadError`. | `window.addEventListener('unhandledrejection', handler)` (plus `vite:preloadError` if Vite is used, or explicit `.catch()` around `import(entryUrl)`). |
| CSP `script-src` / `connect-src` block | Fires `securitypolicyviolation` (`SecurityPolicyViolationEvent`) on `document`/`window`, plus `report-to` / `report-uri` network reports. | `document.addEventListener('securitypolicyviolation', ...)` + server `report-to` / `report-uri` endpoint for pre-boot blocks. |

### Minimal bounded, session-authenticated beacon contract

To distinguish genuine release regressions from user network drops or noisy browser extensions without creating a denial-of-wallet or rollback-spoofing vector:

1. **Authentication and Fetch Metadata gate:** Require `__Host-spa-session`, `Sec-Fetch-Site: same-origin`, and `Origin` equal to the app origin (plus `X-CSRF-TOKEN` when sent via `fetch()` after `GET /bff/session`). Unauthenticated or cross-site requests are rejected at `UsePlatformRequestGate` / session resolution without writing telemetry.
2. **Closed, bounded schema (≤ 1–2 KiB):**
   - `kind`: closed enum (`module_fetch_failed`, `module_syntax_or_export`, `chunk_preload_failed`, `csp_violation`, `boot_timeout`).
   - `target_type`: `shell` or `fragment`.
   - `fragment_id`: optional string, **accepted only if it matches a `fragmentId` on the resolved app's registry entry** (`contracts/telemetry.md` lines 41–48); otherwise rejected or dropped.
   - `directive`: optional closed enum of the 10 CSP directives in `contracts/http-contract.md` (lines 230–234) when `kind == csp_violation`.
   - `online`: boolean (`navigator.onLine`), to separate offline/dropped client connections from server-served `200 OK` / `404` regressions.
   - No free-text `message`, no `stack`, no raw URLs, no query strings.
3. **Client-side extension filtering:** Ignore errors whose `filename` / `sourceFile` / `blockedURI` does not share `window.location.origin` (drops `chrome-extension://`, `moz-extension://`, `safari-extension://`, `safari-web-extension://`, and injected third-party scripts).
4. **Denial-of-wallet protection:** Enforce a strict body size limit, reject malformed/oversized payloads early, and rate-limit / deduplicate per `(session_ref, fragment_id, kind)` so a single tab or loop cannot flood logs or metrics.
5. **No automated rollback from client beacons (anti-spoofing):** Any authenticated user can craft a valid same-origin `POST` claiming `module_syntax_or_export`. Client beacons must be treated strictly as **corroborating observability signals** (aggregated across distinct `session_ref`s alongside server-side HTTP status/latency metrics), never as an automated rollback trigger.

---

## Executed and read

- **Executed:** None (read-only specification, compatibility, and repository contract investigation; no live browser, Docker, or AWS calls were run).
- **Read (2026-12-17):**
  - Repository contracts and code:
    - `contracts/telemetry.md`
    - `contracts/request-gate.md`
    - `contracts/http-contract.md`
    - `contracts/support-statement.md`
    - `src/Platform.Hosting/Assets.cs`
  - Primary web specifications and documentation:
    - W3C Content Security Policy Level 3 (`https://www.w3.org/TR/CSP3/`): `report-uri`, `report-to`, `SecurityPolicyViolationEvent`, `CSPViolationReportBody`, and *Strip URL for use in reports*.
    - W3C Reporting API (`https://www.w3.org/TR/reporting-1/`): `Reporting-Endpoints`, `application/reports+json`, `credentials mode: same-origin`, and out-of-band batched delivery.
    - W3C Fetch Metadata Request Headers (`https://www.w3.org/TR/fetch-metadata/`): `Sec-Fetch-Site` (`same-origin`, `same-site`, `cross-site`, `none`) and `Sec-Fetch-Dest` (`report`, `empty`).
    - WHATWG HTML Standard (`https://html.spec.whatwg.org/`): module script fetching vs parse/evaluation error reporting (`<script>` `error` event vs `Window` `ErrorEvent`).
    - MDN Web Docs (`https://developer.mozilla.org/`): browser compatibility for `Reporting-Endpoints`, `report-to`, `report-uri`, `SecurityPolicyViolationEvent`, and `navigator.sendBeacon()`.
