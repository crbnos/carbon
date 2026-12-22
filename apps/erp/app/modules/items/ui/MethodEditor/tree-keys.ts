// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * PURE. What a key pressed on a row of the operations tree does beyond moving
 * through it: Delete or Backspace deletes, ⌘D or Ctrl+D copies. The same
 * actions as the row's Delete and Copy buttons; null for any other key.
 */
export type TreeRowKeyAction = "delete" | "duplicate";

export function treeRowKeyAction(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): TreeRowKeyAction | null {
  const mod = event.metaKey || event.ctrlKey;
  if (
    (event.key === "Delete" || event.key === "Backspace") &&
    !mod &&
    !event.altKey &&
    !event.shiftKey
  )
    return "delete";
  if (
    event.key.toLowerCase() === "d" &&
    mod &&
    !event.altKey &&
    !event.shiftKey
  )
    return "duplicate";
  return null;
}
