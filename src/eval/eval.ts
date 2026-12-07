/**
 * Opt-in evaluation of extraction quality against the golden set.
 *   npm run eval                    # real model: Gemini if GEMINI_API_KEY is set, else Claude; costs tokens
 *   npm run eval -- --llm gemini    # Gemini (needs GEMINI_API_KEY)
 *   npm run eval -- --llm anthropic # Claude (needs `ant auth login` or ANTHROPIC_API_KEY)
 *   npm run eval -- --llm heuristic # the offline demo extractor
 *   npm run eval -- --llm gemini --model gemini-3.8-flash
 * Prints per-case results, precision/recall, and per-tag recall.
 */
import pc from "picocolors";
import { validateExtraction } from "../core/extraction";
import { loadConfig } from "../config";
import { AnthropicLLM } from "../llm/anthropic";
import { GeminiLLM } from "../llm/gemini";
import { HeuristicLLM } from "../llm/heuristic";
import type { LLMClient } from "../llm/types";
import { countMatches, goldenBatch, loadGolden, normaliseExpected, normaliseKept } from "./golden";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const cfg = loadConfig();
  const which = arg("llm") ?? (cfg.GEMINI_API_KEY ? "gemini" : "anthropic");
  let llm: LLMClient;
  if (which === "heuristic") llm = new HeuristicLLM();
  else if (which === "gemini") {
    if (!cfg.GEMINI_API_KEY) throw new Error("Set GEMINI_API_KEY in .env to evaluate Gemini.");
    llm = new GeminiLLM(arg("model") ?? cfg.GEMINI_MODEL, cfg.GEMINI_API_KEY);
  } else llm = new AnthropicLLM(arg("model") ?? cfg.LLM_MODEL);
  const only = arg("only");
  const cases = loadGolden().filter((c) => !only || c.id.includes(only));

  console.log(pc.bold(`\nLetsMeet extraction eval · ${llm.name} (${llm.model}) · ${cases.length} cases\n`));
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let adversarialLeaks = 0;
  const byTag = new Map<string, { tp: number; exp: number; cases: number; clean: number }>();

  for (const c of cases) {
    const { request, messages, now } = goldenBatch(c);
    const t0 = Date.now();
    let preds;
    try {
      const res = await llm.extract(request);
      preds = validateExtraction(res, messages, { groupId: "eval", tz: c.tz, now }).kept.map(normaliseKept);
    } catch (err) {
      console.log(`${pc.red("ERR ")} ${c.id}: ${(err as Error).constructor.name}`);
      continue;
    }
    const exps = c.expected.map((e) => normaliseExpected(e, c.tz));
    const m = countMatches(preds, exps);
    tp += m;
    fp += preds.length - m;
    fn += exps.length - m;
    const ok = m === exps.length && preds.length === exps.length;
    if (c.tags.includes("adversarial") && exps.length === 0 && preds.length > 0) adversarialLeaks++;
    for (const tag of c.tags) {
      const s = byTag.get(tag) ?? { tp: 0, exp: 0, cases: 0, clean: 0 };
      s.tp += m;
      s.exp += exps.length;
      s.cases++;
      if (ok) s.clean++;
      byTag.set(tag, s);
    }
    const mark = ok ? pc.green("PASS") : m > 0 ? pc.yellow("PART") : pc.red("MISS");
    console.log(
      `${mark} ${c.id.padEnd(26)} exp ${exps.length} got ${preds.length} matched ${m} ${pc.dim(`${Date.now() - t0}ms`)}`,
    );
  }

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  console.log(pc.bold("\nSummary"));
  console.log(`  precision ${(precision * 100).toFixed(1)}%   recall ${(recall * 100).toFixed(1)}%   F1 ${(f1 * 100).toFixed(1)}%`);
  console.log(`  true pos ${tp} · false pos ${fp} · false neg ${fn}`);
  console.log(`  adversarial cases that leaked a constraint: ${adversarialLeaks}`);
  console.log(pc.bold("\nBy tag") + pc.dim(" (clean cases / cases · recall)"));
  for (const [tag, s] of [...byTag].sort((a, b) => a[0].localeCompare(b[0]))) {
    const r = s.exp === 0 ? "  n/a" : `${((s.tp / s.exp) * 100).toFixed(0).padStart(4)}%`;
    console.log(`  ${tag.padEnd(14)} ${String(s.clean).padStart(2)}/${String(s.cases).padEnd(2)}  ${r}`);
  }
  console.log();
}

main().catch((err) => {
  console.error(pc.red(`eval failed: ${(err as Error).message}`));
  process.exit(1);
});
