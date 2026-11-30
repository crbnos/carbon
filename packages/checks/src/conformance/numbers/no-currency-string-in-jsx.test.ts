// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noCurrencyStringInJsx } from "./no-currency-string-in-jsx";

// A template placeholder in the fixture text, written so it stays text.
const placeholder = (expr: string) => `$${"{"}${expr}}`;

const scan = (src: string, file = "apps/erp/app/modules/x/ui/Total.tsx") =>
  noCurrencyStringInJsx.scan(file, src).map((v) => v.line);

describe("no-currency-string-in-jsx", () => {
  it("no-currency-string-in-jsx: flags a formatter's string rendered as a child, the way a summary shows a total", () => {
    const src = [
      "function Total({ total }) {",
      "  const formatter = useCurrencyFormatter({ currency: 'EUR' });",
      "  return <Td>{formatter.format(total)}</Td>;",
      "}"
    ].join("\n");
    expect(scan(src)).toEqual([3]);
  });

  it("flags the string behind a condition, and the same formatter passed down", () => {
    const src = [
      "function Row({ formatter, value }: { formatter: Intl.NumberFormat }) {",
      "  return <span>{value ? formatter.format(value) : '—'}</span>;",
      "}",
      "function Rows({ value }) {",
      "  const formatter = useCurrencyFormatter();",
      "  return <Row formatter={formatter} value={value} />;",
      "}"
    ].join("\n");
    expect(scan(src)).toEqual([2]);
  });

  it("flags a table cell that returns the string", () => {
    const src = [
      "const f = useCurrencyFormatter();",
      "const columns = [",
      "  { accessorKey: 'total', cell: (item) => f.format(item.getValue()) },",
      "  { accessorKey: 'tax', cell: ({ row }) => { return f.format(row.original.tax); } }",
      "];"
    ].join("\n");
    expect(scan(src)).toEqual([3, 4]);
  });

  it("flags formatMoney and a raw currency Intl.NumberFormat", () => {
    const src = [
      "const usd = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });",
      "const a = <p>{formatMoney(1, locale, 'USD', 2)}</p>;",
      "const b = <p>{usd.format(1)}</p>;"
    ].join("\n");
    expect(scan(src)).toEqual([2, 3]);
  });

  it("leaves strings where JSX cannot go", () => {
    const src = [
      "const f = useCurrencyFormatter();",
      "const a = <Button aria-label={f.format(total)} />;",
      "const b = <Trans>Pay {f.format(total)} now</Trans>;",
      "const c = <option>{f.format(total)}</option>;",
      "const d = <text>{f.format(total)}</text>;",
      `toast.success(t\`Paid ${placeholder("f.format(total)")}\`);`,
      `const h = <p>{t\`Paid ${placeholder("f.format(total)")}\`}</p>;`,
      "const g = <p>{f.format(total) && 'due'}</p>;",
      "const tick = (v) => f.format(v);"
    ].join("\n");
    expect(scan(src)).toEqual([]);
  });

  it("flags a string built around the amount", () => {
    const src = [
      "const f = useCurrencyFormatter();",
      "const a = <p>{f.format(total) + ' due'}</p>;",
      `const b = <p>{\`${placeholder("f.format(total)")} due\`}</p>;`
    ].join("\n");
    expect(scan(src)).toEqual([2, 3]);
  });

  it("flags a local helper that returns the string", () => {
    const src = [
      "const f = useCurrencyFormatter();",
      "const money = useCallback((n: number) => f.format(n), [f]);",
      "function fmt(v: number | null) {",
      "  return v === null ? '' : f.format(v);",
      "}",
      "const a = <Td>{money(total)}</Td>;",
      "const b = <Td>{fmt(total)}</Td>;",
      "const c = <Button aria-label={money(total)} />;"
    ].join("\n");
    expect(scan(src)).toEqual([6, 7]);
  });

  it("does not mistake another formatter for a currency one", () => {
    const src = [
      "const q = useQuantityFormatter();",
      "const p = usePercentFormatter();",
      "const a = <Td>{q.format(3)} at {p.format(0.5)}</Td>;"
    ].join("\n");
    expect(scan(src)).toEqual([]);
  });

  it("reads only .tsx", () => {
    const src =
      "const f = useCurrencyFormatter(); export const x = f.format(1);";
    expect(scan(src, "apps/erp/app/utils/x.ts")).toEqual([]);
  });
});
