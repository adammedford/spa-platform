// written.mjs (#1899, item 8): what the container wrote, by place, since the cell started, so that
// "anything else on the workstation side" is a list and not a guess; and, for every dev-server log
// any script left behind, how many lines name a callback, a query pair or a platform cookie.
// Run it last. It reads names and counts lines; it prints and saves no line of any log.
//
// The places are cut short on purpose: a cache names its entries by hash, so a cache is one place.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { RUN, save, tilde } from "./lib.mjs";

const since = `${RUN}/cell.pid`; // written by entry.sh as it starts the cell
const files = execFileSync("find", ["/", "-xdev", "(", "-path", "/proc", "-o", "-path", "/sys", "-o", "-path", "/dev", ")", "-prune", "-o", "-type", "f", "-newer", since, "-print"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);

function place(file) {
  if (file.startsWith("/rig/profiles/")) return "/rig/profiles/" + file.split("/")[3].replace(/-\d{13}-\d+$/, "-*") + "/*";
  if (file.startsWith(`${RUN}/results/`)) return `${RUN}/results/*`;
  // A dev server's log and the rig's record beside it, by the script that started it.
  if (file.startsWith(`${RUN}/`)) return `${RUN}/` + path.basename(file).replace(/^front-([a-z]+).*?(\.seen\.jsonl|\.log)$/, "front-$1*$2");
  if (file.startsWith("/tmp/")) return "/tmp/*";
  if (file.startsWith("/rig/spa/")) return "/rig/spa/* (the dev server's root: copied in by sync.sh, label.js rewritten for each hot update)";
  if (file.startsWith("/rig/front/") || /^\/rig\/[^/]+\.mjs$/.test(file)) return "/rig/*.mjs, /rig/front/* (the rig's own scripts, copied in by sync.sh)";
  const parts = tilde(file).split("/");
  const keep = parts[0] === "~" ? 3 : 4; // ~/.cache/<name>/*, /var/cache/<name>/*
  return parts.length > keep ? parts.slice(0, keep).join("/") + "/*" : parts.join("/");
}

const places = {};
for (const file of files) places[place(file)] = (places[place(file)] || 0) + 1;

// Which of those places the search at the end of a run of flow.mjs reads, for that run's values.
// The other scripts collect no values, so what they wrote was not searched: a profile directory of
// control.mjs or hsts.mjs, and a dev server's log under hsts.mjs, tlshop.mjs or notrust.mjs (for
// those logs, the counts below are what this script can say).
const searched = (name) => /^\/rig\/profiles\/flow/.test(name) || /^\/rig\/run\/(results\/\*|front-flow\*\.log|front-flow\*\.seen\.jsonl|cell\.log)$/.test(name) || name === "/tmp/*"
  || /^\/rig\/(node_modules\/\.vite|spa)\//.test(name) || (name.startsWith("~/") && !/^~\/\.(npm|nuget|dotnet|local)\//.test(name)) || name.startsWith("~/.npm/_logs");

const STRINGS = ["signin-oidc", "code=", "state=", "__Host-spa-", "cookie"];
const logs = {};
for (const name of fs.readdirSync(RUN).filter((entry) => /^front-.*\.log$/.test(entry)).sort()) {
  const lines = fs.readFileSync(path.join(RUN, name), "utf8").split("\n");
  logs[name] = { bytes: fs.statSync(path.join(RUN, name)).size, linesNaming: Object.fromEntries(STRINGS.map((text) => [text, lines.filter((line) => line.toLowerCase().includes(text.toLowerCase())).length])) };
}

const out = {
  since: "the cell's start (entry.sh), every file with a later modification time, on the container's own filesystem",
  files: files.length,
  places: Object.fromEntries(Object.entries(places).sort().map(([name, count]) => [name, { files: count, readByTheSearchOfAFlowRun: searched(name) }])),
  devServerLogs: logs,
};
save("written.json", out);
for (const [name, entry] of Object.entries(out.places)) console.log(`${String(entry.files).padStart(5)}  ${entry.readByTheSearchOfAFlowRun ? "searched    " : "not searched"}  ${name}`);
for (const [name, entry] of Object.entries(logs)) console.log(`log ${name}: ${entry.bytes} bytes; lines naming ${STRINGS.map((text) => `${text} ${entry.linesNaming[text]}`).join(", ")}`);
