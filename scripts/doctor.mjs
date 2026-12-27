// Local, read-only diagnostics. Never loads env files or contacts a service.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
let failed = false;
function report(ok, message) {
  console.log(`${ok ? "OK" : "FAIL"} ${message}`);
  if (!ok) failed = true;
}
report(Number(process.versions.node.split(".")[0]) >= 22, `Node ${process.version} (requires 22+)`);
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
  try {
    let entry;
    try { entry = require.resolve(`${name}/package.json`); }
    catch { entry = require.resolve(name); }
    let directory = dirname(entry);
    let installed;
    while (directory !== dirname(directory)) {
      const path = join(directory, "package.json");
      if (existsSync(path)) {
        const candidate = JSON.parse(readFileSync(path, "utf8"));
        if (candidate.name === name) { installed = candidate.version; break; }
      }
      directory = dirname(directory);
    }
    const expected = lock.packages[`node_modules/${name}`]?.version;
    report(Boolean(installed && installed === expected), `${name}: installed ${installed ?? "missing"}, locked ${expected ?? "missing"}`);
  } catch {
    report(false, `${name}: not resolvable; restore dependencies using the lockfile`);
  }
}
try {
  const sharp = require("sharp");
  report(Boolean(sharp.versions.vips), `Sharp native runtime: libvips ${sharp.versions.vips}`);
} catch { report(false, "Sharp native runtime could not load"); }
try {
  const { chromium, webkit } = require("playwright");
  for (const browser of [chromium, webkit]) {
    console.log(existsSync(browser.executablePath())
      ? `OK Playwright ${browser.name()} executable is installed`
      : `WARN ${browser.name()} is missing; test:e2e needs \`npx --no-install playwright install chromium webkit\``);
  }
} catch { report(false, "Playwright could not load"); }
console.log("No environment files loaded, network requests, writes or service-health checks performed.");
process.exitCode = failed ? 1 : 0;
