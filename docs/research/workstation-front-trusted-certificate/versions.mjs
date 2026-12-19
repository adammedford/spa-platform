// versions.mjs: what the container holds, for the finding's Method line. It reaches nothing.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium, firefox, webkit } from "playwright";
import { save } from "./lib.mjs";

const first = (file, args) => { try { return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n")[0].trim(); } catch (error) { return "not read"; } };
const pkg = (name) => JSON.parse(fs.readFileSync(`/rig/node_modules/${name}/package.json`, "utf8")).version;
const out = {
  os: first("sh", ["-c", ". /etc/os-release && echo \"$PRETTY_NAME\""]),
  kernel: first("uname", ["-sr"]),
  machine: first("uname", ["-m"]),
  node: process.version,
  dotnetSdk: first("dotnet", ["--version"]),
  openssl: first("openssl", ["version"]),
  playwright: pkg("playwright"),
  vite: pkg("vite"),
  engines: {},
  hostsFile: fs.readFileSync("/etc/hosts", "utf8").split("\n").filter((line) => /spa-poc|rig\.internal/.test(line)),
  cellLeaf: first("openssl", ["x509", "-in", "/certs/cell/cell.crt", "-noout", "-subject", "-issuer", "-ext", "subjectAltName"]) + " | " + first("sh", ["-c", "openssl x509 -in /certs/cell/cell.crt -noout -ext subjectAltName | tail -1"]),
  frontLeaf: first("openssl", ["x509", "-in", "/certs/ws/front-1.crt", "-noout", "-subject", "-issuer"]) + " | " + first("sh", ["-c", "openssl x509 -in /certs/ws/front-1.crt -noout -ext subjectAltName | tail -1"]),
  authorityKeysLeft: fs.readdirSync("/certs").filter((name) => /^ca-.*\.key$/.test(name)).length,
};
for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await type.launch({ headless: true, ...(name === "chromium" ? { channel: "chromium" } : {}) });
  out.engines[name] = browser.version();
  await browser.close();
}
save("versions.json", out);
console.log(JSON.stringify(out, null, 1));
