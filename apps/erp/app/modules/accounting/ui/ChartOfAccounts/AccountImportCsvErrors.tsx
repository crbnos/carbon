// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Alert, AlertDescription, AlertTitle } from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuTriangleAlert } from "react-icons/lu";
import type { AccountImportCsvError } from "~/modules/accounting/accounting.utils";

/** Why an uploaded chart or default accounts file could not be read. */
export default function AccountImportCsvErrors({
  errors
}: {
  errors: AccountImportCsvError[];
}) {
  return (
    <Alert variant="destructive">
      <LuTriangleAlert />
      <AlertTitle>
        <Trans>The file could not be read</Trans>
      </AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {errors.map((error, i) => (
            <li key={i}>
              <AccountImportCsvErrorMessage error={error} />
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** The chart, default accounts and trial balance imports share file errors. */
export function AccountImportCsvErrorMessage({
  error
}: {
  error: AccountImportCsvError;
}) {
  const { t } = useLingui();
  switch (error.code) {
    case "empty-file":
      return <Trans>The file has no rows.</Trans>;
    case "unreadable-file":
      return <Trans>Check the quotation marks in the CSV file.</Trans>;
    case "duplicate-column":
      return <Trans>Give each column a unique name.</Trans>;
    case "wrong-column-count":
      return (
        <Trans>
          Line {error.line} must have the same number of cells as the header.
        </Trans>
      );
    case "too-large":
      return <Trans>The file is too large to be a chart of accounts.</Trans>;
    case "missing-columns": {
      const columns = error.columns.join(", ");
      return t`${plural(error.columns.length, {
        one: `The file has no ${columns} column.`,
        other: `The file has no ${columns} columns.`
      })}`;
    }
    case "missing-number":
      return <Trans>Line {error.line} has no account number.</Trans>;
    case "missing-name":
      return <Trans>Line {error.line} has no account name.</Trans>;
    case "missing-group":
      return <Trans>Line {error.line} has no group.</Trans>;
    case "missing-key":
      return <Trans>Line {error.line} has no key.</Trans>;
    case "invalid-inactive":
      return (
        <Trans>
          Use True or False in the Inactive column on line {error.line}.
        </Trans>
      );
    case "invalid-cash-flow-category":
      return (
        <Trans>
          Line {error.line} has an unknown cash flow category "{error.value}".
          Use Operating, Investing, Financing or Cash.
        </Trans>
      );
    case "invalid-class": {
      const value = error.value;
      return (
        <Trans>
          Line {error.line}: "{value}" is not a class. Use Asset, Liability,
          Equity, Revenue or Expense.
        </Trans>
      );
    }
  }
}
