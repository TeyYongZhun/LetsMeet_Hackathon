import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/client";
import { Store } from "../src/store/store";
import { RollingBuffer } from "../src/core/buffer";

describe("database", () => {
  it("migrates and round-trips groups, members and constraints", () => {
    const h = openDb(":memory:");
    const store = new Store(h.db);
    const now = "2026-12-09T02:00:00.000Z";
    const g = store.ensureGroup("web:g1", "Asia/Singapore", "Crew", now);
    expect(g.enabled).toBe(false);
    expect(g.settings.priorNoData).toBe(0.7);
    store.upsertMember("web:g1", "web:ana", "Ana", "ana", now);
    const c = store.insertConstraint(
      {
        groupId: "web:g1",
        userId: "web:ana",
        kind: "busy",
        start: "2026-12-12T00:00:00.000Z",
        end: "2026-12-12T10:00:00.000Z",
        recurrence: null,
        confidence: 0.8,
        confirmed: false,
        sourceMessageId: "42",
        expiresAt: "2026-12-13T10:00:00.000Z",
      },
      now,
    );
    expect(store.listConstraints("web:g1")).toHaveLength(1);
    store.updateConstraint(c.id, { confirmed: true, confidence: 1 });
    expect(store.getConstraint(c.id)?.confirmed).toBe(true);
    store.forgetUser("web:ana");
    expect(store.listConstraints("web:g1")).toHaveLength(0);
    expect(store.listMembers("web:g1")).toHaveLength(0);
    h.close();
  });

  it("schema has no column that could hold raw message text", () => {
    const h = openDb(":memory:");
    const cols = h.sqlite
      .prepare(
        "select m.name as tbl, p.name as col from sqlite_master m join pragma_table_info(m.name) p where m.type='table'",
      )
      .all() as { tbl: string; col: string }[];
    const suspicious = cols.filter((c) => /text|message$|content|body|raw/i.test(c.col));
    expect(suspicious).toEqual([]);
    h.close();
  });
});

describe("rolling buffer", () => {
  it("keeps at most 200 messages and 72h", () => {
    const b = new RollingBuffer();
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i < 250; i++) {
      b.push(
        { groupId: "g", messageId: String(i), userId: "u", text: `m${i}`, at: new Date(t0 + i * 60_000).toISOString() },
        new Date(t0 + i * 60_000),
      );
    }
    expect(b.list("g")).toHaveLength(200);
    b.prune("g", new Date(t0 + 250 * 60_000 + 72 * 3_600_000 - 30 * 60_000));
    expect(b.list("g").length).toBeLessThan(40);
    b.purgeUser("u");
    expect(b.list("g")).toHaveLength(0);
  });
});
