// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * The classes of a module dashboard's "Recently Created" and "Assigned to Me"
 * tables: three columns (document, status, customer or supplier) in a
 * half-width card.
 */

/**
 * On the `Table`. Each row stays on one line, the document column is as wide
 * as its number, and the cells are padded less than a full-width table's. A
 * Hyperlink's hover "Open" pill keeps its width while hidden, which the last
 * column needs here: the link underlines on hover instead.
 */
export const DASHBOARD_DOCUMENT_TABLE =
  "whitespace-nowrap [&_th]:px-2 [&_td]:px-2 [&_td:first-child]:w-px [&_a>[aria-hidden=true]]:hidden [&_a:hover]:underline";

/**
 * On the customer or supplier `Td`. The column takes the width the others
 * leave, and a long name is cut short instead of pushing the table past its
 * card. Give the avatar's name `truncate`.
 */
export const DASHBOARD_PARTY_CELL = "w-full max-w-0";
