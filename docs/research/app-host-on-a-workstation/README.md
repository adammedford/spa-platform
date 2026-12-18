# The rig behind `docs/research/app-host-on-a-workstation.md`

A research rig, run by hand for ticket #1883. It is not a test, not part of the gateway and not a
reference for an adopter: bare listeners on loopback that send the gateway's `Set-Cookie` and
`Strict-Transport-Security` lines, and Playwright's three engines driven at them.

| File | What it is |
| --- | --- |
| `Dockerfile` | Playwright 1.63.0's Linux browsers, with `certutil` and `openssl` |
| `make-certs.sh` | Two throwaway authorities and their leaves, written to a directory outside the repository |
| `entry.sh` | Inside the container: writes the trusted authority into the stores `RIG_TRUST` names, then runs the rig |
| `rig.mjs` | The listeners, the routing proxy and the scenarios; its header lists the settings |
| `results/` | What each run printed: cookie names and attributes, outcomes and error text, never a value |

The runs, from this directory, with `$S` a scratch directory outside the repository:

```bash
docker build -t apphost-rig:1 -f Dockerfile "$S"
docker run --rm -v "$PWD":/rigsrc:ro -v "$S/certs":/certs apphost-rig:1 bash /rigsrc/make-certs.sh /certs

run() { docker run --rm -v "$PWD":/rigsrc:ro -v "$S/certs":/certs:ro -e RIG_CERTS=/certs "$@" apphost-rig:1 bash /rigsrc/entry.sh; }

# results/trust-<store>.jsonl: one store per run (none, system, nss, ffpolicy, and ffprofile with RIG_FF=profile)
run -e RIG_TRUST=system -e RIG_FF=prefs -e RIG_SCEN=resolve,probe
# results/a-localhost.jsonl
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.localhost \
    -e RIG_SCEN=probe,certerror,cookies,hsts,persist,cookies-http
# results/b-hosts.jsonl
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.estate.test -e RIG_HOSTS=1 \
    -e RIG_SCEN=resolve,probe,certerror,cookies,hsts,persist,cookies-http,switch
# results/c-proxy.jsonl
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.estate.test -e RIG_MODE=proxy \
    -e RIG_SCEN=probe,cookies,hsts,persist,switch
# results/d-rules.jsonl
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.estate.test -e RIG_MODE=rules \
    -e RIG_ENGINES=chromium -e RIG_SCEN=probe,cookies,hsts
# results/v-localhost.jsonl and results/v-hosts.jsonl: the verification's repeat, with the two scenarios
# it added (cert-base: the certificate error on the name before any entry; page-plain: what the
# plain-http port receives from requests a page makes)
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.localhost \
    -e RIG_SCEN=cert-base,page-plain,cookies,hsts
run -e RIG_TRUST=system,nss,ffprofile -e RIG_FF=profile -e RIG_NAMES=app1.estate.test -e RIG_HOSTS=1 \
    -e RIG_SCEN=cert-base,page-plain,cookies,hsts,persist
```

On the workstation itself, beside an installed `playwright@1.63.0`, with nothing written to any
store (`results/n-*.jsonl`):

```bash
export RIG_NATIVE=1 RIG_PORT_BASE=10000 RIG_ENGINES=chromium,webkit
RIG_SCEN=resolve,probe,cookies-http node rig.mjs
RIG_CERTS="$S/certs" RIG_SCEN=probe,certerror RIG_NAMES=app1.localhost node rig.mjs
RIG_CERTS="$S/certs" RIG_IGNORE=1 RIG_SCEN=cookies RIG_NAMES=app1.localhost node rig.mjs
```

The switch scenario rewrites `/etc/hosts` under every mode but `proxy`. `rig.mjs` refuses to do so
outside a container, where the file would be the workstation's.
