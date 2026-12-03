// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { attachments } from "../event-system/attachments";
import { loadHelpers } from "./helpers";
import { manifest } from "./manifest";
import {
  GENERATED_HEADER,
  MIGRATIONS_DIR,
  renderMigration,
  unshipped
} from "./migration";
import { authenticated, type Manifest, policies, serviceOnly } from "./rules";

// A migrations directory holding only the given generated files.
const migrations = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), "authz-migrations-"));
  for (const [name, sql] of Object.entries(files))
    writeFileSync(path.join(dir, name), sql);
  return dir;
};

// Reads every migration in the repo; on CI all packages' tests share 4 CPUs.
const scansRepo = { timeout: 30_000 };

describe("unshipped: production gets every rule and helper through a migration", () => {
  test(
    "the repository ships everything the manifest and helpers say",
    scansRepo,
    async () => {
      expect(
        await unshipped(manifest, await loadHelpers(), undefined, attachments),
        "Production would not get these. Run: pnpm --filter @carbon/database authz migration <name>"
      ).toEqual({
        tables: [],
        helpers: [],
        attachments: [],
        problems: []
      });
    }
  );

  test("an edited rule, a new table and an edited helper are unshipped", async () => {
    const helpers = await loadHelpers();
    const edited = helpers.map((h) =>
      h.name === "get_companies_with_employee_role"
        ? { ...h, sql: h.sql.replace("STABLE", "VOLATILE") }
        : h
    );
    const result = await unshipped(
      {
        ...manifest,
        note: policies({ select: authenticated }),
        brandNewTable: policies({ select: authenticated })
      } as Manifest,
      edited,
      migrations({})
    );
    expect(result.tables).toEqual(
      expect.arrayContaining(["note", "brandNewTable"])
    );
    expect(result.helpers).toContain("get_companies_with_employee_role");
  });

  test(
    "an edited function outside public is unshipped under its schema",
    scansRepo,
    async () => {
      const helpers = (await loadHelpers()).map((h) =>
        h.schema === "util" && h.name === "wake_event_queue"
          ? { ...h, sql: h.sql.replace("SECURITY DEFINER", "SECURITY INVOKER") }
          : h
      );
      expect((await unshipped(manifest, helpers)).helpers).toEqual([
        "util.wake_event_queue"
      ]);
    }
  );

  test(
    "a generated migration ships its tables and helpers",
    scansRepo,
    async () => {
      const helpers = (await loadHelpers()).map((h) =>
        h.name === "get_companies_with_employee_role"
          ? { ...h, sql: h.sql.replace("STABLE", "VOLATILE") }
          : h
      );
      const edited = {
        ...manifest,
        note: policies({ select: authenticated }),
        tableView: serviceOnly()
      } as Manifest;
      const sql = await renderMigration(
        edited,
        helpers.filter((h) => h.name === "get_companies_with_employee_role"),
        ["note", "tableView"]
      );
      // Every real generated migration (20260927172338 ships tableView as a company rule
      // first), then the edit: the later file must win.
      const generated = Object.fromEntries(
        readdirSync(MIGRATIONS_DIR)
          .filter((f) => f.endsWith(".sql"))
          .map(
            (f) =>
              [f, readFileSync(path.join(MIGRATIONS_DIR, f), "utf8")] as const
          )
          .filter(([, sql]) => sql.startsWith(GENERATED_HEADER))
      );
      const dir = migrations({ ...generated, "20270101000001_ship.sql": sql });
      const result = await unshipped(edited, helpers, dir, attachments);
      expect(result).toEqual({
        tables: [],
        helpers: [],
        attachments: [],
        problems: []
      });
    }
  );

  test("the header cannot carry anything `authz migration` does not write", async () => {
    const note = await renderMigration(manifest, [], ["note"]);
    const dir = migrations({
      "20270101000001_spoof.sql": `${note}\nGRANT ALL ON public.note TO anon;\n`,
      "20270101000002_spoof.sql": `${GENERATED_HEADER}\n${note
        .split("\n")
        .slice(1)
        .join("\n")
        .replace(/USING \(/, "USING (true OR ")}`
    });
    const result = await unshipped(manifest, await loadHelpers(), dir);
    expect(result.problems.join("\n")).toContain("GRANT ALL");
    expect(result.tables).toContain("note");
  });

  test("a generated migration waits at most 5 s for each lock, from its first statement to its last", async () => {
    const sql = await renderMigration(manifest, await loadHelpers(), ["note"]);
    const statements = sql
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("--"));
    expect(statements[0]).toBe("SET lock_timeout = '5s';");
    expect(statements.at(-1)).toBe("RESET lock_timeout;");
  });

  test("a table outside public ships its policies without touching its RLS switch", async () => {
    const only = {
      "realtime.messages": manifest["realtime.messages"]
    } as Manifest;
    const sql = await renderMigration(only, [], ["realtime.messages"]);
    expect(sql).toContain(`ON "realtime"."messages"`);
    expect(sql).toContain("schemaname = 'realtime' AND tablename = 'messages'");
    expect(sql).not.toContain("ENABLE ROW LEVEL SECURITY");

    const shipped = migrations({ "20270101000001_realtime.sql": sql });
    expect(await unshipped(only, [], shipped)).toEqual({
      tables: [],
      helpers: [],
      attachments: [],
      problems: []
    });
    expect((await unshipped(only, [], migrations({}))).tables).toEqual([
      "realtime.messages"
    ]);
  });

  test(
    "an edited, a new and a removed attachment are unshipped",
    scansRepo,
    async () => {
      const { customer: _, ...rest } = attachments;
      const result = await unshipped(manifest, await loadHelpers(), undefined, {
        ...rest,
        item: { events: true },
        note: { events: true }
      });
      expect(result.attachments).toEqual(["customer", "item", "note"]);
    }
  );

  test("a retired helper is accepted only in the migration that last shipped it", async () => {
    const securityFixes = "20260927172338_authz-security-fixes.sql";
    const dir = migrations({
      [securityFixes]: readFileSync(
        path.join(MIGRATIONS_DIR, securityFixes),
        "utf8"
      ),
      "20270101000001_revive.sql": `${GENERATED_HEADER}\nCREATE OR REPLACE FUNCTION public.has_company_permission(p text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;\n`
    });
    const { problems } = await unshipped(manifest, await loadHelpers(), dir);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^20270101000001_revive\.sql: .*has_company_permission/
    );
  });
});
