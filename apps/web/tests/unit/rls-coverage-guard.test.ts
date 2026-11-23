import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Multi-tenant safety net (additive, read-only): every `public` table created by a migration must have
 * Row Level Security. Core tables (migrations before the blanket-RLS migration) are enabled by the loop in
 * 20261015000006_rls.sql; every later table must enable RLS explicitly in its own migration.
 * A new table without RLS fails this test before it can ship.
 */
const MIGRATIONS = join(import.meta.dirname, "..", "..", "..", "..", "supabase", "migrations");
const BLANKET_RLS_MIGRATION = "20261015000006_rls.sql";

const strip = (sql: string) => sql.replace(/--[^\n]*/g, "");
const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();

const created = new Map<string, string>(); // table → migration that created it
const rlsEnabled = new Set<string>();
for (const f of files) {
  const sql = strip(readFileSync(join(MIGRATIONS, f), "utf8"));
  for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_0-9]+)"?/gi)) {
    if (!created.has(m[1]!)) created.set(m[1]!, f);
  }
  for (const m of sql.matchAll(/alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?"?([a-z_0-9]+)"?\s+enable\s+row\s+level\s+security/gi)) {
    rlsEnabled.add(m[1]!);
  }
}

describe("RLS coverage guard", () => {
  it("finds the blanket-RLS migration and a realistic number of tables", () => {
    expect(files).toContain(BLANKET_RLS_MIGRATION);
    expect(created.size).toBeGreaterThanOrEqual(140);
  });

  it("the blanket migration enables RLS on every table that exists at that point", () => {
    const sql = readFileSync(join(MIGRATIONS, BLANKET_RLS_MIGRATION), "utf8");
    expect(sql).toMatch(/from pg_tables where schemaname = 'public'/);
    expect(sql).toMatch(/enable row level security/);
  });

  it("every table created after the blanket migration enables RLS explicitly", () => {
    const uncovered = [...created.entries()]
      .filter(([, file]) => file > BLANKET_RLS_MIGRATION)
      .map(([table]) => table)
      .filter((table) => !rlsEnabled.has(table));
    expect(uncovered, `tables without RLS: ${uncovered.join(", ")}`).toEqual([]);
  });
});
