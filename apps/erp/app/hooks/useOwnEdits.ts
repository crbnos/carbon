// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useEffect, useRef } from "react";

type Rows<Row> = Record<number, Row>;

/** True when `loaded` has every value of `edit`. */
function hasEdit(loaded: object | undefined, edit: object) {
  if (!loaded) return false;
  return Object.entries(edit).every(
    ([key, value]) =>
      JSON.stringify(Reflect.get(loaded, key)) === JSON.stringify(value)
  );
}

/**
 * The rows a page loaded, with the rows this grid edited over them. An edit
 * stays `pending` until the page's rows have it: a reload that began before
 * the edit was saved brings rows without it.
 */
export function withOwnEdits<Row extends object>(
  loaded: Rows<Row>,
  edits: Rows<Row>
) {
  const rows: Rows<Row> = { ...loaded };
  const pending: Rows<Row> = {};
  for (const [key, edit] of Object.entries(edits)) {
    if (hasEdit(loaded[Number(key)], edit)) continue;
    rows[Number(key)] = edit;
    pending[Number(key)] = edit;
  }
  return { rows, pending };
}

/**
 * For a grid that shows a row as typed before the page loads it again: the
 * page's rows replace the grid's whenever they load, and one loaded before an
 * edit was saved would take the edit off the screen, and with it the fact
 * that its row exists. `keep` an edit as it is made; `merge` the loaded rows.
 * `scope` is what the rows belong to (a line): its edits are no other's.
 */
export function useOwnEdits<Row extends object>(scope: string) {
  const edits = useRef<Rows<Row>>({});
  useEffect(() => {
    edits.current = {};
  }, [scope]);
  const keep = useCallback((key: number, row: Row | undefined) => {
    if (row) edits.current[key] = row;
    else delete edits.current[key];
  }, []);
  const merge = useCallback((loaded: Rows<Row>) => {
    const { rows, pending } = withOwnEdits(loaded, edits.current);
    edits.current = pending;
    return rows;
  }, []);
  return { keep, merge };
}
