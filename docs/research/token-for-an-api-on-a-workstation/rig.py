"""The rig for the finding beside this directory: a stand-in issuer, the mock API, and the
gateway's request sent by hand.

It runs inside a container that shares the issuer container's network namespace (run.sh starts
it), so the issuer is http://127.0.0.1:8080 and the mock API's two loopback listeners are
127.0.0.1:5080 and :5081, from this process and from the mock API alike. Standard library only.

What it never does: print, log or write a token, an authorization code, a device code, a
client secret, a password or a cookie value. It prints claim NAMES, the values of a short list of
claims that name no person and hold no credential (SHOWN), header names, status codes and the
mock API's own JSON answers, whose /echo redacts Authorization itself.

Phases (argv[1]):
  setup    the realm, the scope, the two clients and the user, with no protocol mapper
  isolation whether this network namespace has a route out (run.sh uses an internal network)
  notoken  one request with no Authorization header, before any token reached the listener
  ladder   the app's own client against a listener that admits it: the stock token, then one
           mapper at a time, calling GET /whoami after each
  calls    both clients' tokens against whatever the mock API admits right now (argv[2] labels it)
  device   the device authorization grant through the tooling client, then GET /whoami
  loopback whether the tooling client's loopback redirect matches on a port it did not register
"""

import base64
import hashlib
import html
import json
import os
import re
import secrets
import socket
import sys
import time
import urllib.parse

ISSUER_HOST = "127.0.0.1"
ISSUER_PORT = 8080
REALM = "workstation"
BASE = f"http://{ISSUER_HOST}:{ISSUER_PORT}"
ISSUER = f"{BASE}/realms/{REALM}"
OIDC = f"/realms/{REALM}/protocol/openid-connect"

# The identifiers the mock API's two listeners are built with (fixtures/MockApi/MockApiOptions.cs).
ORDERS_AUDIENCE = "https://orders.spa-poc.test"
ORDERS_READ = "https://orders.spa-poc.test/read"

# The app's client, as the gateway would hold it: confidential, the code grant with PKCE, one
# callback on the app's host. The rig holds its secret only because the rig is its issuer.
APP_CLIENT = "app1-gateway"
APP_REDIRECT = "https://app1.spa-poc.test:8443/signin-oidc"

# The second client, for tooling: public, PKCE, a loopback redirect, the device grant.
TOOL_CLIENT = "orders-tooling"
TOOL_REDIRECT_REGISTERED = "http://127.0.0.1/callback"
TOOL_REDIRECT_USED = "http://127.0.0.1:53682/callback"

USER = "alice"
RIG_AGENT = "r1885-rig"

# Claims whose values may be printed: none names a person and none is a credential.
SHOWN = ("iss", "aud", "azp", "client_id", "scope", "token_use", "typ")


def say(line=""):
    print(line, flush=True)


# --- a small HTTP/1.1 client over a socket ------------------------------------------------------


def raw(host, port, method, target, headers, body=b""):
    """One request on one connection, written byte for byte. Returns (status, headers, body)."""
    head = [f"{method} {target} HTTP/1.1"]
    head += [f"{name}: {value}" for name, value in headers]
    if body:
        head.append(f"Content-Length: {len(body)}")
    head.append("Connection: close")
    with socket.create_connection((host, port), timeout=30) as conn:
        conn.sendall(("\r\n".join(head) + "\r\n\r\n").encode("latin-1") + body)
        data = b""
        while True:
            chunk = conn.recv(65536)
            if not chunk:
                break
            data += chunk
    head_bytes, _, rest = data.partition(b"\r\n\r\n")
    lines = head_bytes.decode("latin-1").split("\r\n")
    status = int(lines[0].split(" ")[1])
    response_headers = [tuple(part.strip() for part in line.split(":", 1)) for line in lines[1:]]
    if any(n.lower() == "transfer-encoding" and "chunked" in v.lower() for n, v in response_headers):
        rest = dechunk(rest)
    return status, response_headers, rest


def dechunk(data):
    out = b""
    while data:
        size_line, _, data = data.partition(b"\r\n")
        size = int(size_line.split(b";")[0] or b"0", 16)
        if size == 0:
            break
        out += data[:size]
        data = data[size + 2:]
    return out


class Session:
    """The issuer's side of a browser: a cookie jar by name, and nothing else."""

    def __init__(self):
        self.cookies = {}

    def request(self, method, target, form=None, bearer=None, json_body=None):
        headers = [("Host", f"{ISSUER_HOST}:{ISSUER_PORT}"), ("User-Agent", RIG_AGENT), ("Accept", "*/*")]
        body = b""
        if form is not None:
            body = urllib.parse.urlencode(form).encode()
            headers.append(("Content-Type", "application/x-www-form-urlencoded"))
        if json_body is not None:
            body = json.dumps(json_body).encode()
            headers.append(("Content-Type", "application/json"))
        if bearer:
            headers.append(("Authorization", "Bearer " + bearer))
        if self.cookies:
            headers.append(("Cookie", "; ".join(f"{k}={v}" for k, v in self.cookies.items())))
        status, response_headers, response_body = raw(ISSUER_HOST, ISSUER_PORT, method, target, headers, body)
        for name, value in response_headers:
            if name.lower() == "set-cookie":
                pair = value.split(";", 1)[0]
                key, _, val = pair.partition("=")
                if val == "" or "max-age=0" in value.lower():
                    self.cookies.pop(key, None)
                else:
                    self.cookies[key] = val
        return status, dict((n.lower(), v) for n, v in response_headers), response_body

    def follow(self, target, stop_at):
        """GET, following redirects that stay on the issuer. Stops at a Location starting stop_at."""
        for _ in range(12):
            status, headers, body = self.request("GET", target)
            location = headers.get("location")
            if status in (301, 302, 303) and location:
                if stop_at and location.startswith(stop_at):
                    return status, location, body
                target = location[len(BASE):] if location.startswith(BASE) else location
                continue
            return status, None, body
        raise RuntimeError("too many redirects at the issuer")


def form_action(page, marker):
    """The action of the first form on the page whose tag or body contains marker."""
    for match in re.finditer(r"<form\b([^>]*)>(.*?)</form>", page, re.S | re.I):
        if marker in match.group(0):
            action = re.search(r'action="([^"]+)"', match.group(1))
            if action:
                url = html.unescape(action.group(1))
                return url[len(BASE):] if url.startswith(BASE) else url
    return None


# --- the issuer's admin API, used once to make the stand-in ------------------------------------


class Admin:
    def __init__(self):
        self.http = Session()
        status, _, body = self.http.request(
            "POST", "/realms/master/protocol/openid-connect/token",
            form={"grant_type": "password", "client_id": "admin-cli",
                  "username": os.environ["RIG_ADMIN_USER"], "password": os.environ["RIG_ADMIN_PASSWORD"]})
        if status != 200:
            raise RuntimeError(f"the issuer's admin sign-in answered {status}")
        self.token = json.loads(body)["access_token"]

    def call(self, method, path, payload=None, ok=(200, 201, 204)):
        status, headers, body = self.http.request(method, "/admin/realms" + path, bearer=self.token, json_body=payload)
        if status not in ok:
            raise RuntimeError(f"{method} /admin/realms{path} answered {status}: {body[:300]!r}")
        return json.loads(body) if body.strip() else None

    def client_uuid(self, client_id):
        found = self.call("GET", f"/{REALM}/clients?clientId={urllib.parse.quote(client_id)}")
        return found[0]["id"]

    def add_mapper(self, client_id, name, mapper, config):
        self.call("POST", f"/{REALM}/clients/{self.client_uuid(client_id)}/protocol-mappers/models", {
            "name": name, "protocol": "openid-connect", "protocolMapper": mapper, "config": config})


def wait_for_issuer():
    deadline = time.time() + 180
    while time.time() < deadline:
        try:
            status, _, _ = raw(ISSUER_HOST, ISSUER_PORT, "GET", "/realms/master/.well-known/openid-configuration",
                               [("Host", f"{ISSUER_HOST}:{ISSUER_PORT}"), ("User-Agent", RIG_AGENT)])
            if status == 200:
                return
        except OSError:
            pass
        time.sleep(2)
    raise RuntimeError("the issuer did not answer its discovery document in 180 s")


def setup():
    wait_for_issuer()
    admin = Admin()
    admin.call("POST", "", {"realm": REALM, "enabled": True})

    # The issuer's default asks a new user to complete a profile at first sign-in. The stand-in's
    # one user has no email, so that step is switched off instead of giving it one.
    action = admin.call("GET", f"/{REALM}/authentication/required-actions/VERIFY_PROFILE")
    action["enabled"] = False
    admin.call("PUT", f"/{REALM}/authentication/required-actions/VERIFY_PROFILE", action)

    admin.call("POST", f"/{REALM}/client-scopes", {
        "name": ORDERS_READ, "protocol": "openid-connect",
        "attributes": {"include.in.token.scope": "true", "display.on.consent.screen": "false"}})

    common = {
        "protocol": "openid-connect", "enabled": True, "standardFlowEnabled": True,
        "implicitFlowEnabled": False, "directAccessGrantsEnabled": False, "serviceAccountsEnabled": False,
    }
    admin.call("POST", f"/{REALM}/clients", dict(common, **{
        "clientId": APP_CLIENT, "publicClient": False, "secret": os.environ["RIG_APP_CLIENT_SECRET"],
        "redirectUris": [APP_REDIRECT],
        "attributes": {"pkce.code.challenge.method": "S256"}}))
    admin.call("POST", f"/{REALM}/clients", dict(common, **{
        "clientId": TOOL_CLIENT, "publicClient": True,
        "redirectUris": [TOOL_REDIRECT_REGISTERED],
        "attributes": {"pkce.code.challenge.method": "S256",
                       "oauth2.device.authorization.grant.enabled": "true"}}))

    # The scope is attached afterwards, as an optional scope. Naming scopes in the client's own
    # representation would replace the realm's default scopes, and the token would then lack what
    # a stock client's carries (sub among them).
    scope_id = next(s["id"] for s in admin.call("GET", f"/{REALM}/client-scopes") if s["name"] == ORDERS_READ)
    for client in (APP_CLIENT, TOOL_CLIENT):
        admin.call("PUT", f"/{REALM}/clients/{admin.client_uuid(client)}/optional-client-scopes/{scope_id}")

    admin.call("POST", f"/{REALM}/users", {
        "username": USER, "enabled": True, "firstName": "Alice", "lastName": "Example",
        "credentials": [{"type": "password", "value": os.environ["RIG_USER_PASSWORD"], "temporary": False}]})

    say(f"setup: realm {REALM}; scope {ORDERS_READ}; user {USER}")
    say(f"setup: client {APP_CLIENT}: confidential, code grant, PKCE S256, redirect {APP_REDIRECT}")
    say(f"setup: client {TOOL_CLIENT}: public, code grant, PKCE S256, redirect {TOOL_REDIRECT_REGISTERED}, device grant on")
    say("setup: no protocol mapper added to either client")

    status, _, body = raw(ISSUER_HOST, ISSUER_PORT, "GET", f"/realms/{REALM}/.well-known/openid-configuration",
                          [("Host", f"{ISSUER_HOST}:{ISSUER_PORT}"), ("User-Agent", RIG_AGENT)])
    document = json.loads(body)
    say(f"discovery: issuer {document['issuer']}")
    for key in ("jwks_uri", "device_authorization_endpoint", "grant_types_supported",
                "code_challenge_methods_supported"):
        say(f"discovery: {key} {document.get(key)}")


# --- tokens ------------------------------------------------------------------------------------


def sign_in_if_asked(browser, page_body):
    """Answers the issuer's sign-in page when it shows one. Returns the response after the POST."""
    action = form_action(page_body.decode("utf-8", "replace"), "kc-form-login")
    if action is None:
        return None
    return browser.request("POST", action, form={
        "username": USER, "password": os.environ["RIG_USER_PASSWORD"], "credentialId": ""})


def code_flow(browser, client_id, redirect_uri, secret=None, scope="openid " + ORDERS_READ):
    """The authorization code grant with PKCE (S256). Returns the token response as a dict."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    query = urllib.parse.urlencode({
        "response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri, "scope": scope,
        "state": secrets.token_urlsafe(16), "code_challenge": challenge, "code_challenge_method": "S256"})
    status, location, body = browser.follow(f"{OIDC}/auth?{query}", stop_at=redirect_uri)
    if location is None:
        answered = sign_in_if_asked(browser, body)
        if answered is None:
            return {"refused_at": "authorize", "status": status, "page": page_error(body)}
        status, headers, body = answered
        location = headers.get("location")
        while location and not location.startswith(redirect_uri):
            status, location, body = browser.follow(location[len(BASE):], stop_at=redirect_uri)
        if location is None:
            return {"refused_at": "sign-in", "status": status, "page": page_error(body)}
    returned = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)
    if "code" not in returned:
        return {"refused_at": "redirect", "error": returned.get("error", ["?"])[0]}
    form = {"grant_type": "authorization_code", "code": returned["code"][0], "redirect_uri": redirect_uri,
            "client_id": client_id, "code_verifier": verifier}
    if secret:
        form["client_secret"] = secret
    status, _, body = Session().request("POST", f"{OIDC}/token", form=form)
    answer = json.loads(body)
    answer["status"] = status
    return answer


def page_error(body):
    text = re.sub(r"<[^>]+>", " ", body.decode("utf-8", "replace"))
    text = re.sub(r"\s+", " ", text)
    for needle in ("Invalid parameter", "invalid", "error", "Error"):
        at = text.find(needle)
        if at >= 0:
            return text[max(0, at - 40):at + 120].strip()
    return text[:160].strip()


def claims_of(token):
    payload = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


def describe(label, answer):
    """Claim names, and the SHOWN values, of a token response's access token. Never the token."""
    if "access_token" not in answer:
        shown = {k: v for k, v in answer.items() if k in ("refused_at", "status", "error", "page")}
        say(f"{label}: no token: {json.dumps(shown, sort_keys=True)}")
        return
    claims = claims_of(answer["access_token"])
    say(f"{label}: token response fields {sorted(answer.keys())}")
    say(f"{label}: access token claim names {sorted(claims.keys())}")
    for name in SHOWN:
        say(f"{label}:   {name} = {json.dumps(claims[name]) if name in claims else '(absent)'}")
    say(f"{label}:   lifetime {claims['exp'] - claims['iat']} s")


def mint(client):
    """A fresh sign-in and a fresh token through one of the two clients."""
    browser = Session()
    if client == APP_CLIENT:
        return code_flow(browser, APP_CLIENT, APP_REDIRECT, secret=os.environ["RIG_APP_CLIENT_SECRET"])
    return code_flow(browser, TOOL_CLIENT, TOOL_REDIRECT_USED)


# --- the gateway's request, by hand ------------------------------------------------------------


def gateway_request(port, method, path, token, body=b"", extra=()):
    """What contracts/upstream-contract.md says the gateway sends: the path with /api/{name} already
    removed, the bearer token, the three forwarding headers and traceparent. Host is the upstream's
    own authority."""
    trace = f"00-{secrets.token_hex(16)}-{secrets.token_hex(8)}-01"
    headers = [("Host", f"127.0.0.1:{port}"), ("Accept", "application/json")]
    if token:
        headers.append(("Authorization", "Bearer " + token))
    headers += [("X-Forwarded-For", "203.0.113.7"), ("X-Forwarded-Proto", "https"),
                ("X-Forwarded-Host", "app1.spa-poc.test:8443"), ("traceparent", trace)]
    headers += list(extra)
    status, response_headers, response_body = raw("127.0.0.1", port, method, path, headers, body)
    return status, response_headers, response_body.decode("utf-8", "replace")


def call(label, port, path, token, method="GET"):
    status, response_headers, body = gateway_request(port, method, path, token)
    names = sorted(name for name, _ in response_headers)
    say(f"{label}: {method} {path} on :{port} -> {status} {body.strip() or '(no body)'}")
    say(f"{label}:   response header names {names}")
    return status, body


def isolation():
    """Whether anything in this network namespace can reach outside it. run.sh puts the issuer on
    an internal Docker network and the mock API shares the issuer's namespace, so what holds for
    this process holds for the mock API."""
    for label, host in (("a public address", "1.1.1.1"), ("a public name", "example.com")):
        try:
            socket.create_connection((host, 80), timeout=5).close()
            say(f"isolation: {label}, port 80 -> CONNECTED; the namespace has a route out")
        except OSError as error:
            say(f"isolation: {label}, port 80 -> no connection ({type(error).__name__})")


def notoken():
    """One request with no Authorization header, before any token has been sent to the listener."""
    call("notoken", 5080, "/whoami", None)


def ladder():
    """The app's own client against a listener that admits it. A stock token first, then one
    mapper at a time: what the mock API needs of a token beyond what this issuer sends."""
    admin = Admin()
    steps = [
        ("stock", None),
        ("+ aud", lambda c: admin.add_mapper(c, "orders-audience", "oidc-audience-mapper", {
            "included.custom.audience": ORDERS_AUDIENCE, "access.token.claim": "true", "id.token.claim": "false"})),
        ("+ token_use", lambda c: admin.add_mapper(c, "token-use", "oidc-hardcoded-claim-mapper", {
            "claim.name": "token_use", "claim.value": "access", "jsonType.label": "String",
            "access.token.claim": "true", "id.token.claim": "false", "userinfo.token.claim": "false"})),
        ("+ client_id", lambda c: admin.add_mapper(c, "client-id", "oidc-hardcoded-claim-mapper", {
            "claim.name": "client_id", "claim.value": c, "jsonType.label": "String",
            "access.token.claim": "true", "id.token.claim": "false", "userinfo.token.claim": "false"})),
    ]
    say("ladder: no token at all")
    call("ladder none", 5080, "/whoami", None)
    for name, add in steps:
        if add:
            add(APP_CLIENT)
            add(TOOL_CLIENT)
        answer = mint(APP_CLIENT)
        describe(f"ladder {name}", answer)
        if "access_token" in answer:
            call(f"ladder {name}", 5080, "/whoami", answer["access_token"])


def calls(label):
    app = mint(APP_CLIENT)
    tool = mint(TOOL_CLIENT)
    describe(f"{label} app-client", app)
    describe(f"{label} tooling-client", tool)
    if "access_token" in app and "access_token" in tool:
        app_claims, tool_claims = claims_of(app["access_token"]), claims_of(tool["access_token"])
        differing = sorted(k for k in set(app_claims) | set(tool_claims)
                           if app_claims.get(k) != tool_claims.get(k))
        say(f"{label}: claim names whose values differ between the two tokens {differing}")
        say(f"{label}: claim names in one token only "
            f"{sorted(set(app_claims) ^ set(tool_claims))}")
    for who, answer in (("app-client", app), ("tooling-client", tool)):
        if "access_token" not in answer:
            continue
        token = answer["access_token"]
        call(f"{label} {who}", 5080, "/whoami", token)
        call(f"{label} {who}", 5080, "/pad?bytes=1", token)
        call(f"{label} {who}", 5080, "/admin", token)
        call(f"{label} {who}", 5081, "/whoami", token)
    if "access_token" in tool:
        say(f"{label}: POST /echo with the tooling client's token, to read what arrived")
        status, _, body = gateway_request(5080, "POST", "/echo?page=2", tool["access_token"],
                                          body=b'{"probe":true}', extra=[("Content-Type", "application/json")])
        if status == 200:
            echoed = json.loads(body)
            say(f"{label}:   -> 200 method {echoed['method']} path {echoed['path']} query {echoed['query']} body {echoed['body']}")
            for name in sorted(echoed["headers"]):
                value = echoed["headers"][name]
                say(f"{label}:   arrived {name}: {value if name.lower() != 'traceparent' else ['(a trace context)']}")
        else:
            say(f"{label}:   -> {status} {body.strip()}")
        say(f"{label}: an ID token as the bearer, and a token with one character of its signature changed")
        if "id_token" in tool:
            call(f"{label} tooling id-token", 5080, "/whoami", tool["id_token"])
        token = tool["access_token"]
        broken = token[:-2] + ("A" if token[-2] != "A" else "B") + token[-1]
        call(f"{label} tooling broken-signature", 5080, "/whoami", broken)


def device():
    """The device authorization grant (RFC 8628) through the tooling client."""
    request = {"client_id": TOOL_CLIENT, "scope": "openid " + ORDERS_READ}
    status, _, body = Session().request("POST", f"{OIDC}/auth/device", form=request)
    answer = json.loads(body)
    verifier = None
    if status == 400:
        # The client requires PKCE, and this issuer applies that to the device grant too.
        say(f"device: device authorization with no PKCE -> {status} {answer.get('error')}: {answer.get('error_description')}")
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        request.update({"code_challenge": challenge, "code_challenge_method": "S256"})
        status, _, body = Session().request("POST", f"{OIDC}/auth/device", form=request)
        answer = json.loads(body)
    say(f"device: device authorization -> {status}, fields {sorted(answer.keys())}")
    if status != 200:
        say(f"device:   {answer.get('error')}: {answer.get('error_description')}")
        return
    say(f"device: verification_uri {answer['verification_uri']}; interval {answer.get('interval')} s; "
        f"expires_in {answer.get('expires_in')} s")

    poll = {"grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": answer["device_code"], "client_id": TOOL_CLIENT}
    if verifier:
        poll["code_verifier"] = verifier
    status, _, body = Session().request("POST", f"{OIDC}/token", form=poll)
    say(f"device: token poll before the user approves -> {status} {json.loads(body).get('error')}")

    # The user's half, in a browser: the verification page, sign-in, and the grant page.
    browser = Session()
    target = answer["verification_uri_complete"][len(BASE):]
    status, _, body = browser.follow(target, stop_at=None)
    for _ in range(6):
        page = body.decode("utf-8", "replace")
        answered = sign_in_if_asked(browser, body)
        if answered is not None:
            say("device: the browser was shown the sign-in page and signed in")
        else:
            action = form_action(page, 'name="accept"')
            if action is None:
                break
            say("device: the browser was shown the grant page and accepted")
            answered = browser.request("POST", action, form={"accept": "Yes"})
        status, headers, body = answered
        if headers.get("location"):
            status, _, body = browser.follow(headers["location"][len(BASE):], stop_at=None)
    say(f"device: the browser's last page -> {status}: {page_title(body)}")

    time.sleep(int(answer.get("interval", 5)) + 1)
    status, _, body = Session().request("POST", f"{OIDC}/token", form=poll)
    tokens = json.loads(body)
    tokens["status"] = status
    describe("device", tokens)
    if "access_token" in tokens:
        call("device", 5080, "/whoami", tokens["access_token"])


def page_title(body):
    match = re.search(r"<title>(.*?)</title>", body.decode("utf-8", "replace"), re.S | re.I)
    return re.sub(r"\s+", " ", match.group(1)).strip() if match else "(no title)"


def loopback():
    """RFC 8252 section 7.3 says an issuer must allow any port on a loopback redirect. The client
    registered http://127.0.0.1/callback and every run above used port 53682; this asks for a
    redirect on another host, to see a refusal, and on the registered form with no port."""
    for label, redirect in (("another port", "http://127.0.0.1:40123/callback"),
                            ("no port, as registered", TOOL_REDIRECT_REGISTERED),
                            ("another path", "http://127.0.0.1:53682/elsewhere"),
                            ("localhost by name", "http://localhost:53682/callback")):
        answer = code_flow(Session(), TOOL_CLIENT, redirect)
        outcome = "a token" if "access_token" in answer else json.dumps(
            {k: v for k, v in answer.items() if k in ("refused_at", "status", "error", "page")}, sort_keys=True)
        say(f"loopback: {label} ({redirect}) -> {outcome}")
    # And the app's confidential client without its secret, which is the team's position.
    answer = code_flow(Session(), APP_CLIENT, APP_REDIRECT, secret=None)
    say(f"loopback: the app's client, code exchange with no secret -> {answer.get('status')} {answer.get('error')}")
    answer = code_flow(Session(), APP_CLIENT, TOOL_REDIRECT_USED, secret=None)
    outcome = {k: v for k, v in answer.items() if k in ("refused_at", "status", "error", "page")}
    say(f"loopback: the app's client, a loopback redirect it never registered -> {json.dumps(outcome, sort_keys=True)}")


if __name__ == "__main__":
    phase = sys.argv[1]
    if phase == "setup":
        setup()
    elif phase == "isolation":
        isolation()
    elif phase == "notoken":
        notoken()
    elif phase == "ladder":
        ladder()
    elif phase == "calls":
        calls(sys.argv[2])
    elif phase == "device":
        device()
    elif phase == "loopback":
        loopback()
    else:
        raise SystemExit(f"unknown phase {phase}")
