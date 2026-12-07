// Windows: a lower-case drive letter in the working directory (e.g. "c:\\" from some editors)
// makes Vite load two copies of vitest ("Cannot read properties of undefined (reading 'config')").
// Normalise the drive letter, then run vitest.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const cwd = process.cwd().replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`);
const bin = join(cwd, "node_modules", "vitest", "vitest.mjs");
const r = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: "inherit" });
process.exit(r.status ?? 1);
