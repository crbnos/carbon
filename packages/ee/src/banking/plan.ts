// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHash } from "node:crypto";
import {
  bankStatementRow,
  bankTransactionIdHash
} from "@carbon/database/banking/parse-statement";
import { canonicalJson } from "@carbon/database/production-record";
import { ConflictError, ValidationError } from "@carbon/errors";
import type { BankFeedChanges, BankFeedLine } from "./types";

type StoredLine = ReturnType<typeof bankStatementRow> & {
  id: string;
  excluded?: boolean;
  covered?: boolean;
};

export const removedTransaction = "The bank removed an imported transaction.";

type Review = {
  bankStatementLineId: string | null;
  externalLineHash: string;
  fingerprint: string;
  reason: string;
  observed: BankFeedLine | null;
};

/**
 * Collect one observation per stable ID across every page of a pull.
 * @throws If a provider reports ambiguous IDs or contradictory observations.
 */
export function collectBankChanges({
  posted,
  removed
}: Pick<BankFeedChanges, "posted" | "removed">) {
  const changes = new Map<string, BankFeedLine | null>();
  function add(externalId: string, line: BankFeedLine | null) {
    const hash = bankTransactionIdHash(externalId);
    if (!hash || externalId.trim().length > 512)
      throw new ValidationError({
        message: "A stable bank transaction ID is required."
      });
    if (
      changes.has(hash) &&
      canonicalJson(changes.get(hash)) !== canonicalJson(line)
    )
      throw new ConflictError({
        message: "The bank reported two versions of a transaction."
      });
    changes.set(hash, line);
  }
  for (const line of posted) {
    // Match the import schema's trimming before comparing a replay. Keep
    // provider-specific fields out of the review record.
    add(line.externalId, {
      externalId: line.externalId.trim(),
      transactionDate: line.transactionDate,
      valueDate: line.valueDate ?? null,
      amount: line.amount,
      currencyCode: line.currencyCode.trim().toUpperCase(),
      memo: line.memo?.trim() ?? null,
      reference: line.reference?.trim() ?? null,
      checkNumber: line.checkNumber?.trim() ?? null,
      counterpartyName: line.counterpartyName?.trim() ?? null
    });
  }
  for (const id of removed) add(id, null);
  return changes;
}

/** Keep exceptions out of the importer's all-or-nothing batch. */
export function planBankFeed(
  changes: ReturnType<typeof collectBankChanges>,
  stored: StoredLine[],
  startDate: string | null,
  through: string | null
) {
  const existing = new Map(
    stored.map(({ id, excluded, covered, ...row }) => [
      row.externalLineHash,
      { id, row, excluded, covered }
    ])
  );
  const reviews: Review[] = [];
  const lines: BankFeedLine[] = [];
  for (const [externalLineHash, observed] of changes) {
    const previous = existing.get(externalLineHash);
    let reason: string;
    if (!observed) {
      // An expired pending authorization never reached the register.
      if (!previous) continue;
      if (previous.excluded && !previous.covered) continue;
      reason = previous.covered
        ? "The bank removed a transaction included in the opening statement."
        : removedTransaction;
    } else if (previous?.excluded && !previous.covered) {
      reason = "The bank reported a previously withdrawn transaction again.";
    } else if (
      previous &&
      canonicalJson(previous.row) !== canonicalJson(bankStatementRow(observed))
    ) {
      reason = "The bank changed an imported transaction.";
    } else if (startDate && observed.transactionDate < startDate) {
      continue;
    } else if (!previous && through && observed.transactionDate <= through) {
      reason = "A statement already covers this transaction date.";
    } else {
      // Only the writer may confirm an exact replay of a file import.
      lines.push(observed);
      continue;
    }
    const bankStatementLineId = previous?.id ?? null;
    const fingerprint = createHash("sha256")
      .update(
        canonicalJson({ bankStatementLineId, externalLineHash, observed })
      )
      .digest("hex");
    reviews.push({
      bankStatementLineId,
      externalLineHash,
      fingerprint,
      reason,
      observed
    });
  }
  return { lines, reviews };
}
