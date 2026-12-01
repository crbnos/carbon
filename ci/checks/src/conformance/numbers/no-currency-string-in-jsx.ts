// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineCheck } from "../../check";
import { loadPluginFindings } from "../../sources/oxlint";

/**
 * The rule itself is a rule of the `carbon` oxlint plugin,
 * `oxlint-plugins/carbon.mjs`, so the editor shows it; this reads what the
 * plugin reports.
 *
 * An amount on screen is <Money> (or <MoneyText> for a formatter a parent
 * passes down): a formatted string cannot dim its decimals, keep its digits
 * tabular or show the true minus sign. It fails a currency formatter's string
 * rendered as a JSX child or returned by a table `cell`, directly or through a
 * local helper. Strings remain where JSX cannot go (attributes, toasts, `t`
 * and <Trans> sentences, chart axes, CSV). The plugin resolves each formatter
 * through its binding; one renamed on its way in from another file is not
 * seen, nor a string held in a variable, returned by a callback, passed as a
 * prop or rendered by a column's `footer`. The root `oxlint.config.ts` enables it for the apps' and packages'
 * `.tsx`, leaving out tests.
 */
export const noCurrencyStringInJsx = defineCheck({
  id: "no-currency-string-in-jsx",
  description:
    "Render an on-screen amount with <Money>, not a currency formatter's string as a JSX child",
  provenance: {
    deprecates:
      "{formatter.format(amount)} and {formatMoney(…)} rendered as JSX children or table cells",
    replacedBy:
      "<Money value currency /> (~/components/Money), or <MoneyText formatter /> (@carbon/react)",
    since: "2026-11-30",
    guards: {
      rule: ".claude/rules/numeric-precision.md",
      reason:
        "a string amount renders without the dimmed decimals, tabular digits and true minus sign every other amount has"
    }
  },
  reads: {
    findings: (root) =>
      loadPluginFindings(root, [
        "apps/erp/app",
        "apps/mes/app",
        "apps/academy/app",
        "apps/starter/app",
        "packages"
      ])
  },
  rule() {
    return ({ findings }) =>
      findings
        .filter((finding) => finding.checkId === "no-currency-string-in-jsx")
        .map((finding) => finding.violation);
  }
});
