import { readFileSync } from "node:fs";
import { z } from "zod";

const Duration = z.string().regex(/^\d+(ms|s|m|h|d)$/);

export const FixtureSchema = z.object({
  title: z.string().default("Test Group"),
  tz: z.string().default("UTC"),
  start: z.string(),
  admin: z.string(),
  members: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      username: z.string().optional(),
    }),
  ),
  script: z.array(
    z.object({
      after: Duration.optional(),
      from: z.string().optional(),
      text: z.string().optional(),
      tap: z.object({ by: z.string(), kind: z.string().optional(), label: z.string() }).optional(),
      /** Toggles the times that work for `by` ("A", "AB"…), or "none" for "None work". */
      vote: z.object({ by: z.string(), pick: z.string().regex(/^([A-Ea-e]+|none)$/) }).optional(),
      travel: Duration.optional(),
      travelTo: z.enum(["reminder", "deadline", "pre_event"]).optional(),
      flush: z.boolean().optional(),
    }),
  ),
  autoVote: z.boolean().default(false),
});
export type Fixture = z.infer<typeof FixtureSchema>;
export type FixtureStep = Fixture["script"][number];

export function parseDuration(s: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(s);
  if (!m) throw new Error(`bad duration ${s}`);
  const n = Number(m[1]);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "ms"];
  return n * unit;
}

export function loadFixture(path: string): Fixture {
  return FixtureSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
