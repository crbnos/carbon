// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { noCurrencyStringInJsx } from "./no-currency-string-in-jsx";

describe("no-currency-string-in-jsx", () => {
  const scan = (contents: string) => snippets(noCurrencyStringInJsx, contents);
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
    ).toEqual([
      "formatter.format(value)",
      "formatMoney(value, 'en', 'USD', 2)"
    ]);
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
