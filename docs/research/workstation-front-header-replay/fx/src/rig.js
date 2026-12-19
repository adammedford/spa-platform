// The gateway side of the fixture, from the path-split rig's page: the reference client, loaded as a
// plain script from the same origin, behind a few functions the driver calls. The page never signs
// in by itself. Nothing here returns a token: a session read answers member names only.
window.rigBoot = window.rigBoot || Date.now() + ":" + Math.random().toString(16).slice(2, 8);
window.rigLog = window.rigLog || [];

async function read(response) {
  let code = null;
  try {
    const body = await response.clone().json();
    code = body && typeof body.code === "string" ? body.code : null;
  } catch (ignored) { /* not JSON */ }
  return { status: response.status, code, type: response.headers.get("content-type") };
}

const state = () => document.getElementById("state");

window.rig = {
  boot: () => window.rigBoot,
  session: async () => {
    try {
      const user = await window.BffClient.session();
      if (state()) state().textContent = user ? "signed in" : "no session";
      return user ? { members: Object.keys(user).sort() } : null;
    } catch (error) {
      if (state()) state().textContent = "session read failed";
      return { error: String(error && error.message) };
    }
  },
  get: async (path) => read(await window.BffClient.api(path)),
  send: async (path, method) => read(await window.BffClient.api(path, { method, headers: { "Content-Type": "application/json" }, body: "{}" })),
  raw: async (path, init) => {
    try {
      return await read(await fetch(path, init));
    } catch (error) {
      return { error: String(error && error.name) + ": " + String(error && error.message) };
    }
  },
  login: (returnUrl) => window.BffClient.login(returnUrl),
  logout: () => window.BffClient.logout(),
};

if (window.BffClient) {
  window.rig.session().then((user) => window.rigLog.push({ first: user === null ? "no session" : user.error ? "error: " + user.error : "session" }));
} else {
  window.rigLog.push({ first: "no reference client on the page" });
}
