// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { bankStatementRow } from "@carbon/database/banking/parse-statement";
import { describe, expect, it } from "vitest";
import { collectBankChanges, planBankFeed } from "./plan";
import type { BankFeedLine } from "./types";

const line: BankFeedLine = {
  externalId: "bank:42",
  amount: -25.42,
  transactionDate: "2026-01-01",
  currencyCode: "USD",
  memo: "Tools"
};
const stored = { id: "row", ...bankStatementRow(line) };

function plan(posted: BankFeedLine[], removed: string[] = []) {
  return planBankFeed(
    collectBankChanges({ posted, removed }),
    [stored],
    "2026-01-01",
    "2026-01-31"
  );
}

describe("bank feed changes", () => {
  it("passes exact replays to the importer even if a statement now covers the date", () => {
    const replay = {
      ...line,
      memo: " Tools ",
      currencyCode: "usd",
      reference: null
    };
    const { lines, reviews } = plan([replay, line]);
    expect(lines).toMatchObject([line]);
    expect(reviews).toEqual([]);
  });

  it.each([
    { memo: "Equipment" },
    { amount: -25.43 },
    { checkNumber: "12345" },
    { currencyCode: "CAD" },
    { transactionDate: "2025-12-31" },
    { valueDate: "2026-01-02" },
    { reference: "receipt" },
    { counterpartyName: "Shop" }
  ])(
    "keeps an amendment to %o out of the import, even across the start date",
    (change) => {
      const replacement = { ...line, ...change };
      const { lines, reviews } = plan([replacement]);
      expect(lines).toEqual([]);
      expect(reviews).toMatchObject([
        {
          bankStatementLineId: stored.id,
          externalLineHash: stored.externalLineHash,
          observed: replacement
        }
      ]);
    }
  );

  it("ignores an expired authorization and reviews the removal of an imported line", () => {
    const { lines, reviews } = plan(
      [],
      [line.externalId, "pending:12", line.externalId]
    );
    expect(lines).toEqual([]);
    expect(reviews).toMatchObject([
      { bankStatementLineId: stored.id, observed: null }
    ]);
  });

  it("reviews a later withdrawal of an opening item and a restored charge without importing either again", () => {
    const covered = planBankFeed(
      collectBankChanges({ posted: [], removed: [line.externalId] }),
      [{ ...stored, excluded: true, covered: true }],
      null,
      null
    );
    expect(covered.reviews[0]?.reason).toMatch(/opening statement/);
    const restored = planBankFeed(
      collectBankChanges({ posted: [line], removed: [] }),
      [{ ...stored, excluded: true, covered: false }],
      null,
      null
    );
    expect(restored.reviews[0]?.reason).toMatch(/withdrawn/);
    expect(restored.lines).toEqual([]);
  });

  it("separates initial history, a late charge, and two identical purchases with distinct IDs", () => {
    const early = { ...line, externalId: "old", transactionDate: "2025-12-31" };
    const late = { ...line, externalId: "late", transactionDate: "2026-01-31" };
    const first = { ...line, externalId: "a", transactionDate: "2026-02-01" };
    const second = { ...first, externalId: "b" };
    const { lines, reviews } = plan([early, late, first, second]);
    expect(lines).toMatchObject([first, second]);
    expect(reviews).toMatchObject([
      { bankStatementLineId: null, observed: late }
    ]);
  });

  it("deduplicates repeated observations without hiding a later change", () => {
    const first = plan([{ ...line, amount: -5 }]).reviews[0]!;
    const replay = plan([{ ...line, amount: -5, reference: null }]).reviews[0]!;
    const second = plan([{ ...line, amount: -6 }]).reviews[0]!;
    expect(first.fingerprint).toBe(replay.fingerprint);
    expect(first.fingerprint).not.toBe(second.fingerprint);
    expect(first.fingerprint).not.toBe(
      plan([], [line.externalId]).reviews[0]!.fingerprint
    );
  });

  it("refuses contradictory reports instead of depending on the page order", () => {
    expect(() => plan([line, { ...line, amount: -8 }])).toThrow();
    expect(() => plan([line], [line.externalId])).toThrow();
    expect(() => plan([], ["NONREF"])).toThrow();
  });
});
