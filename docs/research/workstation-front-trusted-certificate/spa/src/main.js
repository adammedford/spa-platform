// The rig's SPA: a module served by the dev server that uses the reference client, loaded as a
// plain script from the same origin. It never signs in by itself: the driver calls rig.login().
import { label } from "./label.js";

const state = document.getElementById("state");
const shown = document.getElementById("label");
shown.textContent = label;

// Page state a full reload loses and a hot update keeps.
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

window.rig = {
  boot: () => window.rigBoot,
  // What the session read answers: null with no session, or the member names only.
  session: async () => {
    const user = await window.BffClient.session();
    state.textContent = user ? "signed in" : "no session";
    return user ? { members: Object.keys(user).sort(), fragments: Object.keys(user.fragments) } : null;
  },
  get: async (path) => read(await window.BffClient.api(path)),
  send: async (path, method) => read(await window.BffClient.api(path, { method, headers: { "Content-Type": "application/json" }, body: "{}" })),
  // A fetch made without the reference client, to see the raw answer.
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

window.rig.session().then((user) => window.rigLog.push({ first: user === null ? "no session" : "session" }),
  (error) => window.rigLog.push({ first: "error " + error.message }));

if (import.meta.hot) {
  import.meta.hot.accept("./label.js", (next) => {
    shown.textContent = next.label;
    window.rigLog.push({ hot: next.label });
  });
}
