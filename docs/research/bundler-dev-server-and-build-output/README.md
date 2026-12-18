# The rig behind `bundler-dev-server-and-build-output`

Everything the finding beside this directory executed, as the scripts stood at their last run. Nothing here is a test: a
run by hand proves nothing, and the finding says which observations a test would have to hold.

It holds no dependency tree, no build output, no certificate and no key. To run it, copy this
directory to a scratch directory outside the repository and work there.

```bash
cp -R docs/research/bundler-dev-server-and-build-output "$SCRATCH" && cd "$SCRATCH"

# The versions the finding ran. Playwright 1.63.0 matches the browser builds the repository's own
# Microsoft.Playwright 1.63.0 installs.
npm init -y
npm install playwright@1.63.0 vite@8.4.4 webpack@5.114.1 webpack-cli@7.3.3 webpack-dev-server@6.4.1 \
  html-webpack-plugin@5.6.8 css-loader@7.1.5 style-loader@4.0.0 mini-css-extract-plugin@2.10.2 \
  copy-webpack-plugin@14.0.0 @vitejs/plugin-react@6.3.1 react@19.3.1 react-dom@19.3.1 \
  @vitejs/plugin-legacy@8.2.5 terser@5.51.4

# A certificate for the run, trusted by no store. The browsers are told to ignore certificate errors.
mkdir -p tls out
printf '%s\n' '[req]' 'distinguished_name = dn' 'x509_extensions = v3' 'prompt = no' \
  '[dn]' 'CN = app1.spa-rig.test' '[v3]' 'subjectAltName = DNS:app1.spa-rig.test' \
  'basicConstraints = CA:FALSE' 'keyUsage = digitalSignature, keyEncipherment' \
  'extendedKeyUsage = serverAuth' > tls/openssl.cnf
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -keyout tls/key.pem -out tls/cert.pem \
  -config tls/openssl.cnf

# The fixture's binary inputs, and the reference client, copied from the repository.
python3 -I fx/gen-assets.py fx
cp "$REPO/client/bff-client.js" fx/public/bff-client.js
mkdir -p fx-client/public
cp "$REPO/client/bff-client.js" fx-client/public/bff-client.js
cp "$REPO/client/bff-client.js" fx-client/src/bff-client.js
```

| Run | What it does | Finding section |
| --- | --- | --- |
| `node rig/control.mjs` | Each engine reaches a stand-in under the app's name, is a secure context, opens a `wss` socket | Method |
| `node rig/dev.mjs <scenario>` | A dev server behind the front, with and without the gateway's headers; hot reload exercised | 1, 2 |
| `node rig/builds.mjs` | Builds compared file by file by SHA-256; source maps; base paths | 3, 5 |
| `RIG_PROXY_PORT=9082 node rig/served.mjs <scenario>` | A build under the stand-in, in three engines | 3, 4, 5 |
| `RIG_PROXY_PORT=9082 node rig/client.mjs build`, `node rig/client.mjs dev` | The reference client, six ways | 6 |
| `node rig/proxy.mjs vite`, `node rig/proxy.mjs webpack` | A stock proxy table in front of the echo server | 7 |
| `node rig/ws-direct.mjs` | The second pass: a bare WebSocket per engine with no forward proxy, Chromium as headless shell and as full build | 1 |
| `node rig/builds-more.mjs` | The second pass: six more changes of one file each, built and compared | 3 |
| the content-type program below | The content type ASP.NET Core derives from an extension | 3 |

`dev.mjs` and `served.mjs` print their scenario names when given none. Each run starts its own
processes on loopback ports 5173, 8080, 8443, 8444, 9080 to 9082 and stops them when it ends.

The pieces: `rig/front.mjs` is the plain TLS reverse proxy; `rig/standin.mjs` is the static server
that answers as `src/Platform.Hosting/Assets.cs` does; `rig/echo.mjs` is the echo server;
`rig/connect-proxy.mjs` lets a browser reach `https://app1.spa-rig.test` on loopback with no
hosts-file line; `rig/gateway-headers.mjs` holds the response headers of
`contracts/http-contract.md`; `fx/` is the fixture both bundlers build, `fx-react/` adds
`@vitejs/plugin-react`, and `fx-client/` takes the reference client six ways.

The content-type table (`rig/content-types.json`) came from a scratch console project that
references the `Microsoft.AspNetCore.App` framework and holds this program, run with file names as
its arguments:

```csharp
using Microsoft.AspNetCore.StaticFiles;
var p = new FileExtensionContentTypeProvider();
foreach (var name in args)
    Console.WriteLine($"{name}\t{(p.TryGetContentType(name, out var t) ? t : "application/octet-stream (unknown extension)")}");
```

With Playwright's Firefox build the rig sets `CFFIXED_USER_HOME` to a scratch directory
(`rig/lib.mjs`): on the workstation the finding ran on, that build would not start against the
workstation's own Firefox application-data directory.
