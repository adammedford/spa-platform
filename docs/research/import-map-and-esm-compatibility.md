# Import-map and ES module compatibility between an open shell and a newly activated fragment

- **Ticket**: #1859, "What WHATWG import-map and ES module rules across Chromium, Firefox, and WebKit govern compatibility between an open shell document and a newly activated fragment?", a child of wayfinder map #1857 (Wayfinder: release safety and continuity).
- **Date**: 2026-12-17
- **Branch**: `research/import-map-and-esm-compatibility`, based on `origin/main` at `ff37cff6`.
- **Method**: Read WHATWG HTML Standard sections on import maps and module script fetching, TC39 ECMAScript module loading (`HostLoadImportedModule` / `FinishLoadingImportedModule`), MDN / Can I Use browser compatibility data for Chromium, Firefox, and WebKit, and repository files (`tools/spactl/ImportMap.cs`, `contracts/http-contract.md`, `contracts/support-statement.md`, `contracts/s3-layout.md`, `src/Platform.Hosting/Assets.cs`, `docs/runbooks/fragments.md`). No browser tests, live AWS calls, or PingFederate runs were executed.

## Answer in brief

1. **Import-map immutability and multiple-map rules:** Under the current WHATWG HTML Standard, multiple `<script type="importmap">` elements are allowed in a document (shipped in Chrome/Edge 133+, Safari 18.4+, and Firefox 162+), but they are combined via `merge existing and new import maps`, which **cannot override** existing mappings or alter any specifier already recorded in the `Window`'s `resolved module set`. Independently of browser support, the SPA Platform enforces a single static import map in the shell's `index.html` (`tools/spactl/ImportMap.cs` and `contracts/http-contract.md`), rejects `'unsafe-inline'` in `script-src`, and forbids hashes/nonces in fragment `csp` additions—so a newly activated fragment loaded later via `import('/fragments/{id}/entry.js')` **cannot** inject an import map or extend/alter specifier resolution.
2. **Per-Document module map caching vs HTTP caching:** Each `Document` (`Window`) owns an in-memory **module map** keyed by `(URL, module type)` that is checked *before* any HTTP fetch or HTTP cache revalidation. A fragment's **first late mount** in an open tab misses the module map, revalidates `/fragments/{id}/entry.js` (`Cache-Control: private, no-cache`), and loads the newly activated release; **repeated `import(entryUrl)` calls** in the same open tab hit the in-memory module map and return the already-evaluated `Module Record` without making any network request. Because already-loaded chunks stay in the module map while uncached lazy chunks resolve against the live release (or 404 with `Cache-Control: private, no-store`), one open document can mix modules from two releases; reload is the recovery.
3. **Static vs declared compatibility boundaries:** Static analysis by `spactl` (without a full JS parser toolchain, using an ESM lexer / static import-export scan against the shell's import map JSON) can deterministically prove **bare specifier coverage**, **prefix-mapping target existence**, **intra-fragment relative chunk completeness**, and **static named export availability** for static `import { ... }` bindings. It **cannot** prove compatibility for computed dynamic `import(expr)` calls, host mount/lifecycle API shapes, custom DOM events, shared singleton semver/runtime semantics, or CSS/BFF contracts—all of which require a declared version/interface contract in the release manifest.

---

## 1. Per-document import-map immutability and multiple-import-map status across supported browsers

### WHATWG HTML Standard rules

In the WHATWG HTML Standard (`html.spec.whatwg.org/multipage/webappapis.html#import-maps`):

- **Resolved module set:** Each `Window` global object maintains a `resolved module set` of `(serializedBaseURL, normalizedSpecifier, asURL)` records populated whenever `resolve a module specifier` succeeds (`add module to resolved module set`). This guarantees that resolving the same `(referrer, specifier)` pair always yields the same URL for the lifetime of the `Document`.
- **Multiple import maps and merging:** Earlier revisions of the HTML Standard locked a `Document` to a single import map before any module script loaded (`acquiring import maps` became `false`). The current HTML Standard replaces that restriction with `register an import map` and `merge existing and new import maps`, allowing subsequent `<script type="importmap">` elements to add non-conflicting rules. However, the merge algorithm **discards any new `imports` or `scopes` rule that conflicts with the existing import map or that would affect a specifier already in the `resolved module set`**.
- **Consequence for an open shell:** Once the shell has started loading modules and resolved its bare specifiers (e.g., shared framework singletons), no later `<script type="importmap">` can redefine or redirect those specifiers for the shell or for fragments resolving within that scope.

### Browser status (Chromium, Firefox, WebKit)

`contracts/support-statement.md` (line 27) currently proves Chromium (Fetch Metadata and `__Host-` cookie prefix) and lists Firefox and WebKit as owed. Across those three engines, native support for merging multiple `<script type="importmap">` elements shipped as follows:

| Engine / Browser | Multiple `<script type="importmap">` support | Earlier behavior |
| --- | --- | --- |
| **Chromium** (Chrome / Edge) | Supported from **version 133** | Rejects any `<script type="importmap">` after module loading starts |
| **WebKit** (Safari) | Supported from **version 18.4** | Rejects any `<script type="importmap">` after module loading starts |
| **Gecko** (Firefox) | Supported by default from **version 162** (previously behind `dom.multiple_import_maps.enabled`) | Rejects any `<script type="importmap">` after module loading starts |

### Platform enforcement in this repository

Even where all three target browsers support multiple import maps, the SPA Platform prohibits a fragment from adding or modifying an import map:

- **Single map in shell `index.html`:** `contracts/http-contract.md` (lines 68–72) specifies: *"Shared dependencies, if any, use one static import map in the shell's `index.html`, allowed by a `'sha256-'`, `'sha384-'` or `'sha512-'` source in the shell entry's `script-src`. A fragment pins no shared version, a registry write is refused when the shell's document carries a second map or a map whose hash the policy lacks, and the gateway never transforms the document."*
- **`spactl` registry write check:** `tools/spactl/ImportMap.cs` (`ImportMap.Read`, lines 89–92) refuses any shell `index.html` with more than one `<script type="importmap">` (`"it holds more than one import map; a document has one at most."`), refuses `src=` attributes (lines 107–111), and validates that the shell's `script-src` contains a matching `'sha256-'`, `'sha384-'`, or `'sha512-'` hash (`ImportMap.Admits`, lines 133–154).
- **CSP blocks runtime injection:** `contracts/http-contract.md` (lines 240–249) rejects `'unsafe-inline'` in `script-src`, and a fragment's `csp` additions to `script-src` carry no `'strict-dynamic'`, nonce, or hash. An inline `<script type="importmap">` inserted into the DOM by a newly activated fragment is therefore blocked by CSP in every browser.

---

## 2. Module map caching and dynamic `import()` across fragment activations

### Per-Document module map vs HTTP cache

In the ECMAScript specification (TC39 ECMA-262) and WHATWG HTML Standard:

1. **ECMA-262 `HostLoadImportedModule` / `FinishLoadingImportedModule`:** When `import('/fragments/{id}/entry.js')` executes, the JS engine invokes `HostLoadImportedModule(referrer, moduleRequest, hostDefined, payload)`. The spec requires that repeated calls for the same resolved `(referrer, moduleRequest)` ultimately complete via `FinishLoadingImportedModule` with the same `Module Record`.
2. **WHATWG `module map` (`fetch a single module script`):** Each `Document` (environment settings object) owns an in-memory **module map** keyed by `(URL, module type)` (e.g., `(https://<host>/fragments/{id}/entry.js, "javascript-or-wasm")`).
3. **Cache hierarchy:** `fetch a single module script` consults the in-memory `moduleMap` **first**:
   - **Module map hit:** If `moduleMap[(entryUrl, "javascript-or-wasm")]` already holds a `module script`, the browser immediately returns that `Module Record`. **No HTTP request is issued**, so the server's `Cache-Control: private, no-cache` header (`src/Platform.Hosting/Assets.cs`, line 67; `contracts/s3-layout.md`, lines 88–89) is never consulted.
   - **Module map miss:** Only when `(entryUrl, "javascript-or-wasm")` is absent from `moduleMap` does the browser issue an HTTP fetch. There, `Cache-Control: private, no-cache` + `ETag` forces HTTP revalidation with the gateway, which serves the currently live release's `entry.js`. Its hashed imports under `/fragments/{id}/assets/*.js` are served with `Cache-Control: private, max-age=31536000, immutable` (`src/Platform.Hosting/Assets.cs`, line 62; `contracts/s3-layout.md`, lines 18, 88–89).

### When an open shell observes a midday activation, and release mixing

- **First late mount (observes new release):** If an open tab has *not* yet called `import('/fragments/{id}/entry.js')` before the midday activation, `entryUrl` is not in `moduleMap`. Calling `import(entryUrl)` hours later revalidates with the gateway and loads the newly activated release.
- **Repeated `import(entryUrl)` (does not observe new release):** If the open tab *already* imported `/fragments/{id}/entry.js` before activation, `moduleMap` returns the pre-activation `Module Record` in memory. Repeated `import(entryUrl)` calls in that tab never see the new release until the user reloads the document.
- **Mixing two fragment releases in one Document:** Yes, one open `Document` can end up executing modules from two releases of the same fragment:
  1. **Lazy chunks after activation:** `entry.js` from release A stays in `moduleMap`, while a later dynamic `import('./assets/lazy-XYZ.js')` not yet in `moduleMap` hits the gateway after activation. If release B lacks that chunk, the gateway returns `404` with `Cache-Control: private, no-store` (`contracts/http-contract.md`, line 33; `docs/runbooks/fragments.md`, lines 60–63).
  2. **Task poll skew during activation:** Gateway tasks poll the registry independently (`contracts/http-contract.md`, lines 180–183), so during the poll window one document's uncached module requests can hit tasks serving different releases.
  - As `contracts/http-contract.md` (lines 184–185) states: *"There is no one-release-per-document guarantee. Reload is the recovery."*

---

## 3. Static vs declared compatibility boundaries

### What `spactl` can prove deterministically by static analysis

Using the shell's `<script type="importmap">` JSON (already extracted and validated by `tools/spactl/ImportMap.cs`) plus a lightweight static scan of the fragment's ES module `import` / `export` syntax (no full JS AST/bundler toolchain required, provided dynamic expressions are out of scope):

1. **Bare specifier coverage:** Every static bare specifier (`import ... from 'pkg'`, `export ... from 'pkg'`, or string-literal `import('pkg')`) in the fragment's module graph can be run through the WHATWG `resolve a module specifier` algorithm against the shell import map's `imports` and `scopes`. Any unmapped bare specifier is guaranteed to throw a `TypeError` at load time.
2. **Prefix-mapping target existence:** For prefix entries (keys ending in `/`), `spactl` can resolve the mapped URL and, when it points to a shell-hosted path, verify that the target file exists in the shell's release.
3. **Intra-fragment relative chunk completeness:** Every static `./` or `../` import within the fragment's release can be checked for file presence under `apps/{appId}/fragments/{fragmentId}/releases/{release}/`.
4. **Static named-export availability:** For static `import { foo, bar } from 'pkg'` bindings where the resolved target module exposes statically enumerable `export` declarations (without opaque `export *` from non-ESM or dynamic shims), missing named exports (link-time `SyntaxError`) can be caught statically.

### What fundamentally requires a declared version/interface contract in the release manifest

Static ESM/import-map analysis cannot observe runtime values, behavioral semantics, or non-module contracts. The following require an explicit declared version or interface contract in the release manifest:

1. **Computed dynamic `import(expr)`:** Template-literal or variable specifiers (`import(\`./chunks/${name}.js\`)`) cannot be enumerated reliably without runtime execution.
2. **Shell–fragment mount and host API shapes:** `contracts/http-contract.md` (lines 57–59) notes that fragments run in the shell's single `Document` and share namespaces (`window.*`, mount/unmount entry exports, context objects passed by the shell). Parameter/return shapes and lifecycle signatures are runtime JS values, invisible to ESM export names.
3. **Custom DOM events and pub/sub contracts:** Event type strings (`CustomEvent('shell:nav', ...)`), `detail` payload schemas, and listener registration order are runtime DOM calls.
4. **Shared singleton major/minor semver and runtime semantics:** An import map maps a specifier string (e.g., `"react"` or `"@org/ui"`) to a URL with no version range or ABI guarantee. Two versions can export identical symbol names while breaking runtime invariants, hooks/context singletons, or DOM/CSS expectations.
5. **BFF, upstream API, and CSS contracts:** Expected `/bff/session` fields, `/fragments/{id}/api/*` schemas, and shared CSS custom properties or class conventions.

---

## Executed and read

- **Executed (2026-12-17):**
  - `gh issue edit 1859 --add-assignee @me` and `gh issue view 1859`
  - `git fetch origin --tags` and `git worktree add -b research/import-map-and-esm-compatibility ../spa-research-import-map-and-esm-compatibility origin/main` (at `ff37cff6`)
  - `rg -n` searches across `contracts/http-contract.md`, `tools/spactl/`, `contracts/`, and `src/`
  - `tools/check.sh` in the research worktree prior to push
- **Read only (2026-12-17, not executed in a live browser or AWS environment):**
  - Repository files: `tools/spactl/ImportMap.cs`, `contracts/http-contract.md`, `contracts/support-statement.md`, `contracts/s3-layout.md`, `src/Platform.Hosting/Assets.cs`, `docs/runbooks/fragments.md`, `docs/agents/issue-tracker.md`
  - WHATWG HTML Standard: Import maps (`https://html.spec.whatwg.org/multipage/webappapis.html#import-maps`), Module maps and `fetch a single module script` (`https://html.spec.whatwg.org/multipage/webappapis.html#module-map`)
  - TC39 ECMAScript Language Specification: `HostLoadImportedModule` and `FinishLoadingImportedModule` (`https://tc39.es/ecma262/`)
  - MDN Web Docs & Can I Use: `<script type="importmap">` / multiple import maps browser compatibility for Chromium (133+), WebKit/Safari (18.4+), and Firefox (162+) (`https://developer.mozilla.org/`, `https://caniuse.com/`)
