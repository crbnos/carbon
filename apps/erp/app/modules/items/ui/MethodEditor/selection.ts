// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { RowKey } from "./state/model";

const PARAM = "node";

/**
 * The selected rows live in the URL (`?node=operation:lin_a,step:lin_b`), so a
 * refresh or a shared link opens the same row. The first key is the one the
 * editor shows.
 */
export function useSelection() {
  const [params, setParams] = useSearchParams();
  const raw = params.get(PARAM);
  const keys = useMemo(
    () => (raw ? (raw.split(",") as RowKey[]) : ([] as RowKey[])),
    [raw]
  );
  const selected = useMemo(() => new Set(keys), [keys]);
  const select = useCallback(
    (next: readonly RowKey[]) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next.length) out.set(PARAM, next.join(","));
          else out.delete(PARAM);
          return out;
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  );
  return { keys, primary: keys[0] ?? null, selected, select };
}

/** Plain click selects one row; ⌘/Ctrl or Shift click adds or removes it. */
export function nextSelection(
  keys: readonly RowKey[],
  key: RowKey,
  additive: boolean
): RowKey[] {
  if (!additive) return [key];
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
}

const VIEW_PARAM = "view";
const SHOP_FLOOR = "shop-floor";

/**
 * Whether the list pane shows the shop floor preview instead of the list. It
 * is in the URL beside the selection, so a reload or a shared link keeps it.
 */
export function useShopFloorView() {
  const [params, setParams] = useSearchParams();
  const on = params.get(VIEW_PARAM) === SHOP_FLOOR;
  const set = useCallback(
    (next: boolean) =>
      setParams(
        (current) => {
          const out = new URLSearchParams(current);
          if (next) out.set(VIEW_PARAM, SHOP_FLOOR);
          else out.delete(VIEW_PARAM);
          return out;
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  );
  return [on, set] as const;
}
