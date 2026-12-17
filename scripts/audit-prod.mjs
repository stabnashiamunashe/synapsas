// `npm audit` for what is shipped. The Prisma command line and its configuration loader are exempt until Prisma 7:
// they only run at start-up, on our own schema file, and never see a visitor's input.
import { spawnSync } from "node:child_process";
const exempt = new Set(["prisma", "@prisma/config", "deepmerge-ts", "effect"]);
const r = spawnSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024 });
const { vulnerabilities, error } = JSON.parse(r.stdout);
if (!vulnerabilities) { console.error("npm audit failed", error); process.exit(1); }
const bad = Object.values(vulnerabilities).filter((v) => ["high", "critical"].includes(v.severity) && !exempt.has(v.name));
for (const v of bad) console.error(`${v.severity}: ${v.name} ${v.range}`);
console.log(bad.length ? `${bad.length} to fix` : "Nothing high or critical in what is shipped.");
process.exit(bad.length ? 1 : 0);
