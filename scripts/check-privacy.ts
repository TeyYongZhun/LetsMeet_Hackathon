/**
 * npm run check:privacy [fixture]
 * Replays a transcript (plus sentinel messages) against a real SQLite file with debug logging,
 * then proves no message text reached the database, its WAL, or the logs.
 */
import pc from "picocolors";
import { loadFixture } from "../src/sim/fixture";
import { privacyCheck, withSentinels } from "../src/sim/privacy";

const path = process.argv[2] ?? "fixtures/chat1.json";
const fx = withSentinels(loadFixture(path));
const r = await privacyCheck(fx);

console.log(pc.bold("\n🔒 LetsMeet privacy check\n"));
console.log(`  transcript        ${path} (+3 sentinel messages)`);
console.log(`  message texts     ${r.texts.length}`);
console.log(`  seen by the LLM   ${r.llmSaw} message texts ${pc.dim("(positive control: text did flow through)")}`);
console.log(`  scanned           ${(r.bytesScanned / 1024).toFixed(0)} KB across ${r.files.map((f) => f.slice(f.lastIndexOf("."))).join(", ")}, checkpointed DB and ${r.logLines} log lines`);

if (r.llmSaw === 0) {
  console.log(pc.red("\n  ✗ The LLM never saw any text, so this check proves nothing. Is extraction running?\n"));
  process.exit(1);
}
if (r.leaks.length) {
  console.log(pc.red(`\n  ✗ ${r.leaks.length} leak(s):`));
  for (const l of r.leaks.slice(0, 20)) console.log(pc.red(`    "${l.needle}" (from "${l.text}") in ${l.where}`));
  process.exit(1);
}
console.log(pc.green("\n  ✓ 0 matches: no message text reached disk or logs.\n"));
