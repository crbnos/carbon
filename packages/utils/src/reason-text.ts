// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type FailureReason, NOT_APPLIED_TEXT } from "./error-reason";
import { needsAccessText } from "./needs-access";

/** The database codes read as `databaseRefusal` always has. */
export function reasonText(reason: FailureReason): string {
  if (reason.code === "needsAccess") return needsAccessText(reason.values);
  const { code, values } = reason;
  switch (code) {
    case "duplicate":
      return values.columns
        ? `A record with this ${values.columns} already exists.`
        : "A record with these values already exists.";
    case "stillUsed":
      return `It is still used by a "${values.table}" record; remove that first.`;
    case "noMatch":
      if (values.columns && values.target) {
        return `${values.columns} does not match an existing "${values.target}".`;
      }
      return values.columns
        ? `${values.columns} does not match an existing record.`
        : "A referenced record does not exist.";
    case "required":
      return values.column
        ? `"${values.column}" is required.`
        : "A required field was missing.";
    case "breaksRule":
      return values.constraint
        ? `The values break the rule "${values.constraint}".`
        : "The values break a rule on this record.";
    case "badValue":
      return values.text ? `${values.text}.` : "A value is not valid.";
    case "forbidden":
      return "You do not have permission to do this";
    case "notFound":
      return "No matching record was found.";
    case "notApplied":
      return NOT_APPLIED_TEXT;
    case "consoleUnpinned":
      return "Pin in to continue.";
    case "consoleUnavailable":
      return "Console mode is unavailable: the server is missing a setting.";
    case "raw":
      return values.text ?? "";
    default: {
      const unknown: never = code;
      return unknown;
    }
  }
}
