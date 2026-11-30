// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { repoRoot } from "./migrations";
import { pluginFindings, runOxlint } from "./oxlint";

const diagnostic = (code: string) => ({
  code,
  message: "Move it.",
  severity: "warning",
  filename: "a.ts",
  labels: [{ span: { offset: 6, length: 28, line: 1, column: 7 } }]
});

describe("pluginFindings", () => {
  const source = 'await client\n  // why\n  .from("x").update({ a: 1 });';

  it("names the check from the rule and the snippet from the span", () => {
    expect(
      pluginFindings([diagnostic("carbon(route-action-shape)")], () => source)
    ).toEqual([
      {
        checkId: "route-action-shape",
        violation: {
          file: "a.ts",
          line: 1,
          snippet: 'client.from("x")',
          message: "Move it."
        }
      }
    ]);
  });

  it("leaves out the diagnostics of other rules", () => {
    expect(
      pluginFindings([diagnostic("eslint(no-unused-vars)")], () => source)
    ).toEqual([]);
  });
});

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A folder with `config` as its oxlint config and `contents` as an ERP route. */
function routeFolder(config: object, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "carbon-oxlint-plugin-"));
  dirs.push(dir);
  mkdirSync(join(dir, "routes"));
  writeFileSync(join(dir, "routes/route.tsx"), contents);
  writeFileSync(join(dir, ".oxlintrc.json"), JSON.stringify(config));
  return dir;
}

/** Runs one rule of the `carbon` plugin over `contents` as an ERP route. */
function scanWith(rule: string, contents: string): string[] {
  const root = repoRoot();
  const dir = routeFolder(
    {
      plugins: [],
      categories: { correctness: "off" },
      jsPlugins: [join(root, "packages/checks/oxlint-plugins/carbon.mjs")],
      rules: { [`carbon/${rule}`]: "warn" }
    },
    contents
  );
  return pluginFindings(runOxlint(root, ["routes"], dir), () => contents)
    .sort((a, b) => a.violation.line - b.violation.line)
    .map((f) => f.violation.snippet);
}

describe("runOxlint", () => {
  it("fails when the plugin does not load", () => {
    const dir = routeFolder(
      {
        jsPlugins: ["./missing.mjs"],
        rules: { "carbon/route-action-shape": "warn" }
      },
      "export {};"
    );
    expect(() => runOxlint(repoRoot(), ["routes"], dir)).toThrow(
      "oxlint printed no JSON report"
    );
  });
});

describe("route-action-shape", () => {
  const scan = (contents: string) => scanWith("route-action-shape", contents);

  it("flags a client write across lines", () => {
    expect(
      scan(
        `await client\n  .from("job")\n  .update({ status })\n  .eq("id", id);`
      )
    ).toEqual(['client.from("job").update']);
  });

  it("flags a client write with a comment inside the chain", () => {
    expect(
      scan(`await client\n  .from("job")\n  // why\n  .update({ status });`)
    ).toEqual(['client.from("job").update']);
  });

  it("flags Kysely writes and postings", () => {
    expect(
      scan(
        'await db.updateTable("job").set({}).execute();\nawait invokeCreate(ctx, { type: "receiptDefault" });\nawait invokePosting(ctx, "post-receipt", {}, postReceipt);'
      )
    ).toEqual(["db.updateTable", "invokeCreate", "invokePosting"]);
  });

  it("leaves reads and non-database deletes alone", () => {
    expect(
      scan(
        'await client.from("job").select("id");\nformData.delete("intent");\nurl.searchParams.delete("x");'
      )
    ).toEqual([]);
  });

  it("leaves a write named in a comment or a string alone", () => {
    expect(
      scan(
        '// await client.from("job").delete();\nconst text = \'client.from("job").delete()\';'
      )
    ).toEqual([]);
  });

  it("reads the span in bytes after non-ASCII text", () => {
    expect(
      scan('const label = "Größe";\nawait client.from("job").delete();')
    ).toEqual(['client.from("job").delete']);
  });
});

describe("the no-currency-string-in-jsx rule", () => {
  const scan = (contents: string) =>
    scanWith("no-currency-string-in-jsx", contents);
  // A template placeholder in the fixture text, written so it stays text.
  const placeholder = (expr: string) => `$${"{"}${expr}}`;

  it("flags a formatter's string rendered as a child, behind a condition, or built into a string", () => {
    expect(
      scan(
        [
          "function Total({ total, tax }) {",
          "  const formatter = useCurrencyFormatter({ currency: 'EUR' });",
          "  return (",
          "    <>",
          "      <Td>{formatter.format(total)}</Td>",
          "      <Td>{tax ? formatter?.format(tax) : '—'}</Td>",
          `      <Td>{\`${placeholder("formatter.format(total)")} due\`}</Td>`,
          "    </>",
          "  );",
          "}"
        ].join("\n")
      )
    ).toEqual([
      "formatter.format(total)",
      "formatter?.format(tax)",
      "formatter.format(total)"
    ]);
  });

  it("flags the same formatter passed down as a prop, and formatMoney", () => {
    expect(
      scan(
        [
          "function Row({ formatter, value }: { formatter: Intl.NumberFormat; value: number }) {",
          "  return <span>{formatter.format(value)}{formatMoney(value, 'en', 'USD', 2)}</span>;",
          "}",
          "function Rows({ value }) {",
          "  const formatter = useCurrencyFormatter();",
          "  return <Row formatter={formatter} value={value} />;",
          "}"
        ].join("\n")
      )
    ).toEqual(["formatter.format(value)", "formatMoney(value,'en','USD',2)"]);
  });

  it("flags a table cell and a helper that returns the string", () => {
    expect(
      scan(
        [
          "function Table() {",
          "  const f = useCurrencyFormatter();",
          "  const money = useCallback((n: number) => f.format(n), [f]);",
          "  const columns = [",
          "    { accessorKey: 'total', cell: (item) => f.format(item.getValue()) },",
          "    { accessorKey: 'tax', cell: ({ row }) => { return money(row.original.tax); } }",
          "  ];",
          "  return <Grid columns={columns} aria-label={money(1)} />;",
          "}"
        ].join("\n")
      )
    ).toEqual(["f.format(item.getValue())", "money(row.original.tax)"]);
  });

  it("does not take another formatter of the same name for a currency one", () => {
    expect(
      scan(
        [
          "function Money() {",
          "  const formatter = useCurrencyFormatter();",
          "  return <MoneyText value={1} formatter={formatter} />;",
          "}",
          "function Count({ n }) {",
          "  const formatter = useNumberFormatter();",
          "  return <Td>{formatter.format(n)}</Td>;",
          "}"
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("leaves strings where JSX cannot go", () => {
    expect(
      scan(
        [
          "function Page({ total }) {",
          "  const f = useCurrencyFormatter();",
          "  toast.success(t`Paid " + placeholder("f.format(total)") + "`);",
          "  return (",
          "    <>",
          "      <Button aria-label={f.format(total)} />",
          "      <Trans>Pay {f.format(total)} now</Trans>",
          "      <option>{f.format(total)}</option>",
          "      <p>{t`Paid " + placeholder("f.format(total)") + "`}</p>",
          "      <p>{f.format(total) && 'due'}</p>",
          "    </>",
          "  );",
          "}"
        ].join("\n")
      )
    ).toEqual([]);
  });
});
